//! use only TS types
import type * as vscode from "vscode";
import * as path from "path";

//
import vscodePromise from '../imports/api.ts';
import { resolveRealPath } from '../fs/realpath.ts';
import { readTempDir, tempEnv } from '../fs/ramdisk.ts';
import { withMachinePath } from '../fs/machine-path.ts';
import { getWebviewContent, getMinimalManagerFallbackHtml } from "./webview.ts";
import { getFilteredActions, getManagerUiConfig, resolveTheme } from "./managerActions.ts";
import { detectWordPress, projectHasFile, wordpressCommands, WORDPRESS_MARKER } from "./wordpress.ts";

/** vscode.FileType bitmask: Directory=2, File=1, SymbolicLink=64 */
const VSCODE_FILE = 1;
const VSCODE_DIRECTORY = 2;
const VSCODE_SYMLINK = 64;

function isDirectoryType(type: number, directoryBit = VSCODE_DIRECTORY): boolean {
    return ((type | 0) & directoryBit) === directoryBit;
}

function isFileType(type: number, fileBit = VSCODE_FILE): boolean {
    return ((type | 0) & fileBit) === fileBit;
}

function isSymbolicLinkType(type: number, symlinkBit = VSCODE_SYMLINK): boolean {
    return ((type | 0) & symlinkBit) === symlinkBit;
}

function tryRealpath(fsPath: string, realpathFn?: (p: string) => string): string | undefined {
    if (!fsPath) { return undefined; }
    // The volume answers first — and a RAM disk cannot answer, so the walk of Node.js
    // answers for it. The path that is not there is not there on any volume.
    return resolveRealPath(fsPath, realpathFn ? { native: realpathFn } : {});
}

function pickModuleRel(linkRel: string | null, realRel: string | null): string | null {
    return realRel ?? linkRel;
}

function pathBasename(p: string): string {
    return p.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || '';
}

/**
 * The path of a project that leaves the workspace is not a path the user can open.
 *
 * The house keeps its projects **beside** the workspace: `C:\Projects\submodules` holds
 * them, and the workspace links to it with `submodules -> ..\submodules`. The original
 * of such a project is outside of the workspace — and a path like `../submodules/x` in
 * the panel is a path the user cannot open and cannot make sense of: the panel is about
 * the projects of the workspace, and the link is part of the workspace.
 *
 * So the path inside the workspace wins: the link path is `./submodules/u2ai-server`,
 * and it is the way the user reaches the project from the panel.
 *
 * @param {string} linkRel the path inside the workspace
 * @param {string|null} realRel the path of the original, outside of it
 * @returns {string|null}
 */
function pickModuleRelForDisplay(linkRel: string | null, realRel: string | null): string | null {
    if (!linkRel) { return realRel; }
    if (!realRel) { return linkRel; }
    // The path of the original leaves the workspace: the path of the link is shown.
    if (realRel.startsWith('..')) { return linkRel; }
    return realRel;
}

function moduleDisplayLabel(rel: string, realFsPath: string | undefined, wsdFsPath?: string): string {
    if (realFsPath && wsdFsPath) {
        const realRel = relFromWorkspaceFs(wsdFsPath, realFsPath);
        // The original of a project behind a link is outside of the workspace, and the
        // path of it is not a path the user can open — so the path of the link is shown.
        if (realRel && !realRel.startsWith('..')) { return realRel; }
        return rel;
    }
    if (!realFsPath) { return rel; }
    const original = pathBasename(realFsPath);
    if (!original) { return rel; }
    if (pathBasename(rel).toLowerCase() === original.toLowerCase()) { return rel; }
    return original;
}

function resolveActionFsPath(linkFsPath: string, realpathFn?: (p: string) => string): string {
    return tryRealpath(linkFsPath, realpathFn) ?? path.resolve(linkFsPath);
}

function uriForFsPath(vscodeAPI: any, baseUri: vscode.Uri, fsPath: string): vscode.Uri {
    const fileUri = vscodeAPI.Uri.file(fsPath);
    if (!baseUri || baseUri.scheme === 'file') {
        return fileUri;
    }
    return fileUri.with({ scheme: baseUri.scheme, authority: baseUri.authority });
}

/** Node `fs` only makes sense for local files and remote workspaces whose extension host is remote. */
function tryRealpathForUri(uri: vscode.Uri | undefined): string | undefined {
    if (!uri) { return undefined; }
    if (uri.scheme !== 'file' && uri.scheme !== 'vscode-remote') { return undefined; }
    return tryRealpath(uri.fsPath);
}

type ModuleView = { path: string; label: string; kind?: string };

//
const inWatch = new Set<(force?: boolean) => void>();
let managerWatcherRefs = 0;
let managerWatchers: { dispose(): void }[] = [];
let workspaceFolderListener: { dispose(): void } | undefined;

const WATCH_PATTERNS = [
    '**/package.json',
    '**/pnpm-workspace.yaml',
    '**/Cargo.toml',
    '**/go.mod',
    '**/pyproject.toml',
];

function notifyManagerWatchers(force = true) {
    inWatch.forEach((cb) => cb?.(force));
}

function isManagerFileWatchEnabled(vscodeAPI: any): boolean {
    return Boolean(vscodeAPI.workspace.getConfiguration('vext').get('managerView.fileWatch', false));
}

function acquireManagerFileWatch(vscodeAPI: any) {
    managerWatcherRefs++;
    if (!isManagerFileWatchEnabled(vscodeAPI) || managerWatchers.length > 0) {
        return;
    }
    for (const pattern of WATCH_PATTERNS) {
        const w = vscodeAPI.workspace.createFileSystemWatcher(pattern);
        w.onDidCreate(() => notifyManagerWatchers(true));
        w.onDidDelete(() => notifyManagerWatchers(true));
        managerWatchers.push(w);
    }
    workspaceFolderListener = vscodeAPI.workspace.onDidChangeWorkspaceFolders(() => notifyManagerWatchers(true));
}

function releaseManagerFileWatch() {
    managerWatcherRefs = Math.max(0, managerWatcherRefs - 1);
    if (managerWatcherRefs > 0) { return; }
    for (const w of managerWatchers) {
        try { w.dispose(); } catch { /* ignore */ }
    }
    managerWatchers = [];
    workspaceFolderListener?.dispose();
    workspaceFolderListener = undefined;
}

// Initialize vscode API asynchronously
let vscodeAPI: any = null;

type ModulesCache = {
    modules: string[];
    lastScanMs: number;
    generation: number;
    inflight?: Promise<string[]>;
};
const ctxMap = new WeakMap<vscode.ExtensionContext, Map<string, ModulesCache>>();

function modulesCacheFor(extContext: vscode.ExtensionContext, wsdUri: vscode.Uri): ModulesCache {
    let byWorkspace = ctxMap.get(extContext);
    if (!byWorkspace) {
        byWorkspace = new Map();
        ctxMap.set(extContext, byWorkspace);
    }
    const key = workspaceCacheKey(wsdUri);
    let cache = byWorkspace.get(key);
    if (!cache) {
        cache = { modules: ['./'], lastScanMs: 0, generation: 0 };
        byWorkspace.set(key, cache);
    }
    return cache;
}

/**
 * `vscode.Uri.joinPath(base, segment)` treats each argument as a single path segment.
 * If we pass "foo/bar" as one segment, VS Code will encode the slash ("foo%2Fbar"),
 * which breaks paths (especially on Linux/SSH workspaces with nested modules).
 */
const normalizeModuleSegments = (modulePath: string): string[] => {
    if (!modulePath) { return []; }
    let m = String(modulePath).trim().replace(/\\/g, '/');
    if (m === '.' || m === './') { return []; }
    m = m.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!m) { return []; }
    return m.split('/').filter(Boolean);
};

const joinModuleUri = (vscodeAPI: any, wsdUri: vscode.Uri, modulePath: string): vscode.Uri => {
    const segs = normalizeModuleSegments(modulePath);
    return segs.length ? vscodeAPI.Uri.joinPath(wsdUri, ...segs) : wsdUri;
};

/** Normalize path: fix Windows drive prefix and convert backslashes to forward slashes */
const normalizePath = (vscode: any, uri: vscode.Uri): string => {
    let p = uri?.fsPath || uri?.path || '';
    // Fix Windows drive prefix (/C:/ -> C:/)
    if (/^\/[a-zA-Z]:\//.test(p)) { p = p.slice(1); }
    // Always normalize to forward slashes for consistency
    return p.replace(/\\/g, '/');
};

//
async function initVscodeAPI() {
    if (!vscodeAPI) {
        vscodeAPI = await vscodePromise;

        vscodeAPI?.window?.onDidCloseTerminal?.((closedTerminal) => {
            for (const [cwd, obj] of terminalMap.entries()) {
                if (obj.terminal === closedTerminal) { terminalMap.delete(cwd); break; }
            }
        });
    }
    return vscodeAPI;
}

//
const getWorkspaceFolder = async (workspace, res = "") => {
    const vscodeAPI = await initVscodeAPI();
    const editor = vscodeAPI?.window?.activeTextEditor;
    res = res || editor?.document?.uri || "";

    let folder: vscode.WorkspaceFolder | undefined;
    if (!workspace.workspaceFolders) {}
    else if (workspace.workspaceFolders.length === 1 || !res) { folder = workspace.workspaceFolders[0]; }
    else { folder = workspace.getWorkspaceFolder(res) || workspace.workspaceFolders[0]; }

    return folder?.uri || undefined;
};


const SCAN_DEADLINE_MS = 3000;
const SCAN_DEADLINE_REMOTE_MS = 30000;
const SCAN_HARD_TIMEOUT_MS = 4500;
const SCAN_HARD_TIMEOUT_REMOTE_MS = 35000;
const SCAN_CACHE_TTL_MS = 15000;
const SCAN_CACHE_TTL_REMOTE_MS = 120000;
const REFRESH_DEBOUNCE_MS = 1500;
const PERSIST_KEY = 'vext.managerModulesCacheV2';

const FIND_EXCLUDE = '**/{node_modules,dist,out,build,coverage,target,.git,.turbo,.next,.nuxt,.cache,vendor,__pycache__,.pnpm-store,.vscode-test,.yarn}/**';

const FIND_PACKAGE_JSON = '**/package.json';

/**
 * The markers of WordPress.
 *
 * A theme has no manifest of npm, a plugin has none either, and a block has a manifest of
 * npm but not the name of the house. The search of the editor finds them by their own
 * markers: the `style.css` of a theme and the `block.json` of a block.
 */
const FIND_WORDPRESS = '**/{style.css,block.json}';

/** Shallow readDirectory probes — monorepo roots only */
const QUICK_PROBE_ROOTS = ['modules/projects', 'modules', 'apps', 'packages', 'externals'];

const MAX_MODULE_DEPTH = 7;
const MAX_FIND_RESULTS_REMOTE = 64;
const MAX_FIND_RESULTS_LOCAL = 128;

type PersistedModulesCache = Record<string, { modules: string[]; savedAt: number }>;

/** Remote window detection also covers VSCodium builds where `env.remoteName` is empty. */
function isRemoteSession(vscodeAPI: any): boolean {
    if (vscodeAPI?.env?.remoteName) { return true; }
    const folders = vscodeAPI?.workspace?.workspaceFolders;
    return Array.isArray(folders) && folders.some((f: any) => f?.uri?.scheme && f.uri.scheme !== 'file');
}

function scanTiming(vscodeAPI: any, wsdUri?: vscode.Uri) {
    const remote = isRemoteSession(vscodeAPI) || Boolean(wsdUri && wsdUri.scheme !== 'file');
    return {
        remote,
        deadlineMs: Date.now() + (remote ? SCAN_DEADLINE_REMOTE_MS : SCAN_DEADLINE_MS),
        hardTimeoutMs: remote ? SCAN_HARD_TIMEOUT_REMOTE_MS : SCAN_HARD_TIMEOUT_MS,
        cacheTtlMs: remote ? SCAN_CACHE_TTL_REMOTE_MS : SCAN_CACHE_TTL_MS,
        findMaxResults: remote ? MAX_FIND_RESULTS_REMOTE : MAX_FIND_RESULTS_LOCAL,
    };
}

function workspaceCacheKey(wsdUri: vscode.Uri): string {
    return wsdUri.toString();
}

function getExtraModules(vscodeAPI: any): string[] {
    const raw = vscodeAPI.workspace.getConfiguration('vext').get('managerView.extraModules', []) as string[];
    return Array.isArray(raw) ? raw.map((m) => String(m || '').trim()).filter(Boolean) : [];
}

function normalizeUriPath(uri: vscode.Uri): string {
    let p = uri.path || '';
    if (p.endsWith('/') && p.length > 1) { p = p.slice(0, -1); }
    return p;
}

const EXCLUDE_DIRS = new Set([
    "node_modules", "dist", "out", "build", "coverage", "target",
    ".git", ".hg", ".svn", ".turbo", ".next", ".nuxt", ".cache",
    "vendor", "__pycache__", ".pnpm-store", ".vscode-test", ".yarn",
    ".pnpm", "bower_components",
]);

function relPathIsExcluded(rel: string): boolean {
    if (!rel || rel === './' || rel === '.') { return false; }
    const segs = normalizeModuleSegments(rel);
    for (const seg of segs) {
        if (EXCLUDE_DIRS.has(seg)) { return true; }
    }
    const lower = rel.replace(/\\/g, '/').toLowerCase();
    if (lower.includes('/node_modules/') || lower.startsWith('node_modules/')) { return true; }
    return segs.length > MAX_MODULE_DEPTH;
}

function isValidModulePath(modulePath: string): boolean {
    const s = String(modulePath || '').trim().replace(/\\/g, '/');
    if (s === './' || s === '.') { return true; }
    if (/^[a-zA-Z]:/.test(s)) { return false; }
    if (s.includes(':/')) { return false; }
    if (s.startsWith('/') && !s.startsWith('./')) { return false; }
    const segs = normalizeModuleSegments(s);
    if (segs.some((seg) => seg.startsWith('--'))) { return false; }
    let ups = 0;
    for (const part of segs) {
        if (part === '..') { ups++; }
        else { break; }
    }
    if (ups > 2) { return false; }
    return true;
}

function isMissingFsError(error: any): boolean {
    const code = String(error?.code || error?.name || '');
    return code === 'FileNotFound' || code === 'ENOENT' || code === 'EntryNotFound' || code === 'NotFound';
}

/** Upper bound for a single file-service call; a dead SSH connection can leave it pending. */
const FS_CHECK_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: Promise<T>, ms = FS_CHECK_TIMEOUT_MS): Promise<T | undefined> {
    return Promise.race([
        promise,
        new Promise<undefined>((resolve) => { setTimeout(() => resolve(undefined), ms); }),
    ]);
}

/**
 * true - directory exists, false - missing, undefined - the check failed for another
 * reason (permissions, disconnected remote, timeout). Callers keep modules on undefined.
 */
async function moduleUriIsDirectory(vscodeAPI: any, uri: vscode.Uri): Promise<boolean | undefined> {
    try {
        const stat = await withTimeout<vscode.FileStat>(vscodeAPI.workspace.fs.stat(uri));
        if (!stat) { return undefined; }
        if (isDirectoryType(stat.type, vscodeAPI.FileType.Directory)) { return true; }
        if (isSymbolicLinkType(stat.type, vscodeAPI.FileType.SymbolicLink)) {
            try {
                const entries = await withTimeout<[string, vscode.FileType][]>(
                    vscodeAPI.workspace.fs.readDirectory(uri)
                );
                return entries ? true : undefined;
            } catch (error) {
                return isMissingFsError(error) ? false : undefined;
            }
        }
        return false;
    } catch (error) {
        return isMissingFsError(error) ? false : undefined;
    }
}

/**
 * Drop CLI-flag ghosts and deleted/missing directories. Always keeps the workspace root.
 * Uses the workspace file service, so it works for local, remote (SSH) and virtual folders.
 */
async function filterLiveModules(
    vscodeAPI: any,
    wsdUri: vscode.Uri | undefined,
    ...lists: (string[] | undefined)[]
): Promise<string[]> {
    const list = mergeModuleLists(...lists);
    if (!wsdUri) { return list; }
    const checks = await Promise.all(list.map((m) => {
        if (m === './' || m === '.') { return Promise.resolve(true); }
        return moduleUriIsDirectory(vscodeAPI, joinModuleUri(vscodeAPI, wsdUri, m));
    }));
    return list.filter((_, i) => checks[i] !== false);
}

const MODULE_MARKERS = new Set([
    'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'yarn.lock',
    'Cargo.toml', 'go.mod', 'pyproject.toml', 'requirements.txt',
    'composer.json', 'deno.json', 'deno.jsonc', 'jsr.json',
]);

async function hasProjectMarker(vscodeAPI: any, dirUri: vscode.Uri): Promise<boolean> {
    try {
        const entries = await withTimeout<[string, vscode.FileType][]>(
            vscodeAPI.workspace.fs.readDirectory(dirUri)
        );
        // Unreadable (permissions/timeout) directories are kept rather than hidden.
        if (!entries) { return true; }
        if (entries.some(([name]) => name === '.git' || MODULE_MARKERS.has(name))) { return true; }
        // A project of WordPress has no manifest of npm: a theme, a plugin and a block are
        // projects too, and the panel has to show them.
        return (await detectWordPress(vscodeAPI, dirUri)) !== null;
    } catch (error) {
        return !isMissingFsError(error);
    }
}

async function isDirectoryEntry(vscodeAPI: any, uri: vscode.Uri, type: number): Promise<boolean> {
    if (isDirectoryType(type, vscodeAPI.FileType.Directory)) { return true; }
    if (!isSymbolicLinkType(type, vscodeAPI.FileType.SymbolicLink)) { return false; }
    return (await moduleUriIsDirectory(vscodeAPI, uri)) === true;
}

/** Workspace-relative path to a real directory. Null if too far or another drive. */
function relFromWorkspaceFs(wsdFs: string, targetFs: string): string | null {
    if (!wsdFs || !targetFs) { return null; }
    let rel = path.relative(path.resolve(wsdFs), path.resolve(targetFs)).replace(/\\/g, '/');
    if (!rel || rel === '.') { return './'; }
    if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) { return null; }
    if (!rel.startsWith('.') && !rel.startsWith('/')) { rel = './' + rel; }
    return isValidModulePath(rel) && !relPathIsExcluded(rel) ? rel : null;
}

/**
 * Path of dirUri relative to the selected workspace folder. URI-based so it behaves the
 * same for file, vscode-remote and vscode-vfs workspaces on Windows and Linux.
 *
 * The comparison of the paths is **case-insensitive on Windows**: the editor writes the
 * path of the workspace with the case of the drive it was opened with (`C:/…`), and the
 * search of the editor writes the file it found with the case of the disk (`c:/…`). The
 * relative path of two such paths is a way out of the workspace — and every module
 * behind a link was lost that way.
 */
function moduleRelFromUri(wsdUri: vscode.Uri, dirUri: vscode.Uri): string | null {
    if (!wsdUri || !dirUri) { return null; }
    if (wsdUri.scheme !== dirUri.scheme || wsdUri.authority !== dirUri.authority) { return null; }

    const from = normalizeUriPath(wsdUri);
    const to = normalizeUriPath(dirUri);
    // Windows does not know the case of the letters of a path; Linux does.
    const insensitive = process.platform === 'win32';
    let rel = path.posix.relative(
        insensitive ? from.toLowerCase() : from,
        insensitive ? to.toLowerCase() : to,
    ).replace(/\\/g, '/');
    if (!rel || rel === '.') { return './'; }
    if (path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) { return null; }

    if (!rel.startsWith('.')) { rel = './' + rel; }
    return isValidModulePath(rel) && !relPathIsExcluded(rel) ? rel : null;
}

class ModuleCollector {
    private display = new Map<string, string>();
    private identityMap = new Map<string, { rel: string; pathKey: string }>();
    private pathKeys = new Set<string>();
    private identityCache = new Map<string, string>();

    private vscodeAPI: any;
    private wsdUri: vscode.Uri;

    constructor(vscodeAPI: any, wsdUri: vscode.Uri) {
        this.vscodeAPI = vscodeAPI;
        this.wsdUri = wsdUri;
    }

    private relKey(rel: string): string {
        const key = rel.replace(/\\/g, '/').replace(/\/+$/, '');
        // Windows is case-insensitive; Linux (including SSH remotes) is not.
        return process.platform === 'win32' ? key.toLowerCase() : key;
    }

    addRoot(): void {
        this.display.set('./', './');
        this.pathKeys.add(uriPathKey(this.wsdUri));
    }

    async addRelative(rel: string): Promise<boolean> {
        if (rel === './' || rel === '.') {
            this.addRoot();
            return true;
        }
        if (relPathIsExcluded(rel) || !isValidModulePath(rel)) { return false; }
        return this.addDirUri(joinModuleUri(this.vscodeAPI, this.wsdUri, rel));
    }

    async addDirUri(dirUri: vscode.Uri): Promise<boolean> {
        const linkRel = moduleRelFromUri(this.wsdUri, dirUri);
        if (!linkRel) { return false; }

        const realFs = tryRealpathForUri(dirUri);
        const canonicalUri = realFs ? uriForFsPath(this.vscodeAPI, dirUri, realFs) : dirUri;
        const realRel = realFs ? moduleRelFromUri(this.wsdUri, canonicalUri) : null;
        // The path of the link wins when the original is outside of the workspace: the
        // panel is about the projects of the workspace, and the link is part of it.
        const rel = pickModuleRelForDisplay(linkRel, realRel);
        if (!rel || relPathIsExcluded(rel)) { return false; }

        const pathKey = uriPathKey(canonicalUri);
        if (this.pathKeys.has(pathKey)) { return false; }

        const identity = await this.dirIdentity(canonicalUri);
        const prev = this.identityMap.get(identity);
        if (prev) {
            if (rel.length >= prev.rel.length) { return false; }
            this.display.delete(this.relKey(prev.rel));
            this.pathKeys.delete(prev.pathKey);
        }

        this.pathKeys.add(pathKey);
        this.identityMap.set(identity, { rel, pathKey });
        this.display.set(this.relKey(rel), rel);
        return true;
    }

    private async dirIdentity(dirUri: vscode.Uri): Promise<string> {
        const key = uriPathKey(dirUri);
        const cached = this.identityCache.get(key);
        if (cached) { return cached; }

        let id = `path:${key}`;
        try {
            const bytes = await this.vscodeAPI.workspace.fs.readFile(
                this.vscodeAPI.Uri.joinPath(dirUri, 'package.json')
            );
            const json = JSON.parse(Buffer.from(bytes).toString('utf8'));
            if (json?.name) { id = `npm:${String(json.name)}`; }
        } catch { /* not a package dir */ }

        this.identityCache.set(key, id);
        return id;
    }

    toList(): string[] {
        const items = Array.from(this.display.values());
        if (!items.some((m) => m === './')) { items.unshift('./'); }
        return items.sort((a, b) => a.localeCompare(b));
    }
}

function mergeModuleLists(...lists: (string[] | undefined)[]): string[] {
    const out = new Set<string>();
    for (const list of lists) {
        for (const item of list || []) {
            const m = String(item || '').trim();
            if (!m) { continue; }
            const normalized = m === '.' ? './' : m;
            if (isValidModulePath(normalized) && !relPathIsExcluded(normalized)) {
                out.add(normalized);
            }
        }
    }
    out.add('./');
    return Array.from(out).sort((a, b) => a.localeCompare(b));
}

function uriPathKey(uri: vscode.Uri): string {
    const p = normalizeUriPath(uri);
    // Linux/macOS paths are case-sensitive; only Windows collapses case.
    return process.platform === 'win32' ? p.toLowerCase() : p;
}

function resolveActionUri(vscodeAPI: any, moduleUri: vscode.Uri): vscode.Uri {
    const realFs = tryRealpathForUri(moduleUri);
    if (!realFs) { return moduleUri; }
    const linkFs = path.resolve(moduleUri.fsPath);
    const same = process.platform === 'win32'
        ? linkFs.toLowerCase() === realFs.toLowerCase()
        : linkFs === realFs;
    return same ? moduleUri : uriForFsPath(vscodeAPI, moduleUri, realFs);
}

async function annotateModuleViews(
    vscodeAPI: any,
    wsdUri: vscode.Uri | undefined,
    rels: string[]
): Promise<ModuleView[]> {
    const list = await filterLiveModules(vscodeAPI, wsdUri, rels);
    if (!wsdUri) {
        return list.map((p) => ({ path: p, label: p }));
    }
    return await Promise.all(list.map(async (rel) => {
        if (rel === './' || rel === '.') {
            return { path: './', label: './' };
        }
        const uri = joinModuleUri(vscodeAPI, wsdUri, rel);
        const realFs = tryRealpathForUri(uri);
        const realRel = realFs ? moduleRelFromUri(wsdUri, uriForFsPath(vscodeAPI, uri, realFs)) : null;
        // The path of the link wins when the original is outside of the workspace: the
        // row of the panel must name a path the user can open.
        const modulePath = pickModuleRelForDisplay(rel, realRel) ?? rel;
        const label = moduleDisplayLabel(modulePath, realFs, wsdUri.fsPath);
        // The kind of the project: the actions of the row depend on it, and a project of
        // WordPress gets the actions of WordPress.
        const wordpress = (await detectWordPress(vscodeAPI, uri)) !== null;
        return { path: modulePath, label, kind: wordpress ? WORDPRESS_MARKER : undefined };
    }));
}

async function loadPersistedModules(extContext: vscode.ExtensionContext, wsdUri: vscode.Uri): Promise<string[] | undefined> {
    const store = (extContext.globalState.get(PERSIST_KEY, {}) as PersistedModulesCache) ?? {};
    const entry = store[workspaceCacheKey(wsdUri)];
    if (Array.isArray(entry?.modules) && entry.modules.length) { return entry.modules; }
    return undefined;
}

async function savePersistedModules(extContext: vscode.ExtensionContext, wsdUri: vscode.Uri, modules: string[]) {
    const store = (extContext.globalState.get(PERSIST_KEY, {}) as PersistedModulesCache) ?? {};
    store[workspaceCacheKey(wsdUri)] = { modules, savedAt: Date.now() };
    await extContext.globalState.update(PERSIST_KEY, store);
}

async function ensureCacheHydrated(extContext: vscode.ExtensionContext, wsdUri: vscode.Uri): Promise<ModulesCache> {
    const cache = modulesCacheFor(extContext, wsdUri);
    if (cache.lastScanMs === 0) {
        const persisted = await loadPersistedModules(extContext, wsdUri);
        if (persisted?.length) {
            const vscodeAPI = await initVscodeAPI();
            cache.modules = await filterLiveModules(vscodeAPI, wsdUri, persisted);
            cache.lastScanMs = Date.now() - 1;
            savePersistedModules(extContext, wsdUri, cache.modules).catch(console.warn);
        }
    }
    return cache;
}

function peekModules(
    extContext: vscode.ExtensionContext,
    wsdUri: vscode.Uri | undefined,
    extra: string[] = []
): string[] {
    const cache = wsdUri ? modulesCacheFor(extContext, wsdUri) : undefined;
    return mergeModuleLists(cache?.modules, extra);
}

async function moduleHasGit(vscodeAPI: any, moduleUri: vscode.Uri): Promise<boolean> {
    try {
        const gitUri = vscodeAPI.Uri.joinPath(moduleUri, '.git');
        const stat = await vscodeAPI.workspace.fs.stat(gitUri);
        if (isDirectoryType(stat.type, vscodeAPI.FileType.Directory)) {
            await vscodeAPI.workspace.fs.stat(vscodeAPI.Uri.joinPath(gitUri, 'HEAD'));
            return true;
        }
        if (isFileType(stat.type, vscodeAPI.FileType.File)) {
            const bytes = await vscodeAPI.workspace.fs.readFile(gitUri);
            const text = Buffer.from(bytes).toString('utf8').trim();
            return text.startsWith('gitdir:');
        }
    } catch {
        /* no local .git at this module root */
    }
    return false;
}

async function filterModulesWithGit(vscodeAPI: any, wsdUri: vscode.Uri, modules: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const m of mergeModuleLists(modules)) {
        if (m === './' || m === '.') {
            if (await moduleHasGit(vscodeAPI, wsdUri)) {
                out.push('./');
            }
            continue;
        }
        if (await moduleHasGit(vscodeAPI, resolveActionUri(vscodeAPI, joinModuleUri(vscodeAPI, wsdUri, m)))) {
            out.push(m);
        }
    }
    return out;
}

async function resolveBulkModules(
    vscodeAPI: any,
    wsdUri: vscode.Uri,
    command: string,
    modules: string[]
): Promise<string[] | null> {
    if (command !== 'bulk_push') {
        return mergeModuleLists(modules);
    }
    const withGit = await filterModulesWithGit(vscodeAPI, wsdUri, modules);
    if (!withGit.length) {
        vscodeAPI.window.showWarningMessage('Bulk push: no modules with .git found.');
        return null;
    }
    const skipped = mergeModuleLists(modules).filter((m) => !withGit.includes(m)).length;
    if (skipped > 0) {
        vscodeAPI.window.showInformationMessage(
            `Bulk push: ${withGit.length} repo(s), ${skipped} skipped (no local .git).`
        );
    }
    return withGit;
}

/** Shell family used for manager-launched git command lines. Mirrors gitPushGuardShellCmd's platform rule. */
function managerGitShellFamily(vscodeAPI: any): 'bash' | 'pwsh' {
    const remote = Boolean(vscodeAPI.env?.remoteName);
    const win = !remote && process.platform === 'win32';
    return win ? 'pwsh' : 'bash';
}

function gitPushGuardShellCmd(vscodeAPI: any): string {
    if (managerGitShellFamily(vscodeAPI) === 'pwsh') {
        return 'if (-not (Test-Path -LiteralPath .git)) { Write-Host "[vext] skip: no .git"; exit 0 }';
    }
    return 'test -e .git || test -f .git || { echo "[vext] skip: no .git"; exit 0; }';
}

/** Delay (seconds) before auto-closing a manager terminal after a successful git pull/push. */
const GIT_AUTO_CLOSE_DELAY_SEC = 2;

/**
 * Trailing command appended after git pull/push commands. Closes the terminal only when the
 * preceding command succeeded (exit 0); on failure the shell stays open so the user can read
 * the error. Bash uses `$?`, PowerShell uses `$LASTEXITCODE` (set by native `git` calls).
 */
function gitAutoCloseTrailerCmd(vscodeAPI: any, delaySec = GIT_AUTO_CLOSE_DELAY_SEC): string {
    if (managerGitShellFamily(vscodeAPI) === 'pwsh') {
        return `if ($LASTEXITCODE -eq 0) { Start-Sleep -Seconds ${delaySec}; exit 0 }`;
    }
    return `__vext_rc=$?; if [ "$__vext_rc" -eq 0 ]; then sleep ${delaySec}; exit 0; fi`;
}

function createThrottledCallback<T extends (...args: never[]) => void>(fn: T, ms: number): T {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latestArgs: Parameters<T> | undefined;
    const flush = () => {
        timer = undefined;
        if (latestArgs) { fn(...latestArgs); }
    };
    return ((...args: Parameters<T>) => {
        latestArgs = args;
        if (!timer) { timer = setTimeout(flush, ms); }
    }) as T;
}

async function expandWorkspaceGlobPath(
    collector: ModuleCollector,
    vscodeAPI: any,
    wsdUri: vscode.Uri,
    rawPath: string
): Promise<void> {
    let p = String(rawPath || '').trim().replace(/\\/g, '/');
    if (!p) { return; }
    if (p.endsWith('/*') || p.endsWith('/**') || p.includes('*')) {
        const base = p.replace(/^\.\//, '').replace(/\/?\*+.*$/, '');
        const segs = normalizeModuleSegments(base);
        const baseUri = segs.length ? vscodeAPI.Uri.joinPath(wsdUri, ...segs) : wsdUri;
        if (!moduleRelFromUri(wsdUri, baseUri)) { return; }
        let entries: [string, number][];
        try {
            entries = await vscodeAPI.workspace.fs.readDirectory(baseUri);
        } catch {
            return;
        }
        for (const [name, type] of entries) {
            if (name.startsWith('.') || EXCLUDE_DIRS.has(name)) { continue; }
            const childUri = vscodeAPI.Uri.joinPath(baseUri, name);
            if (!(await isDirectoryEntry(vscodeAPI, childUri, type))) { continue; }
            await collector.addDirUri(childUri);
        }
        return;
    }
    await collector.addRelative(p.startsWith('./') ? p : './' + p);
}

async function findModulesFromManifests(
    collector: ModuleCollector,
    vscodeAPI: any,
    wsdUri: vscode.Uri
): Promise<void> {
    try {
        const bytes = await vscodeAPI.workspace.fs.readFile(vscodeAPI.Uri.joinPath(wsdUri, 'pnpm-workspace.yaml'));
        const text = Buffer.from(bytes).toString('utf8');
        for (const match of text.matchAll(/^\s*-\s*['"]?([^'"\n#]+)['"]?\s*$/gm)) {
            await expandWorkspaceGlobPath(collector, vscodeAPI, wsdUri, match[1].trim());
        }
    } catch { /* no pnpm workspace */ }

    try {
        const bytes = await vscodeAPI.workspace.fs.readFile(vscodeAPI.Uri.joinPath(wsdUri, 'package.json'));
        const json = JSON.parse(Buffer.from(bytes).toString('utf8'));
        const workspaces = json?.workspaces;
        const list = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
        if (Array.isArray(list)) {
            for (const ws of list) {
                await expandWorkspaceGlobPath(collector, vscodeAPI, wsdUri, String(ws));
            }
        }
    } catch { /* no root package.json workspaces */ }

    try {
        const bytes = await vscodeAPI.workspace.fs.readFile(vscodeAPI.Uri.joinPath(wsdUri, '.gitmodules'));
        const text = Buffer.from(bytes).toString('utf8');
        for (const match of text.matchAll(/^\s*path\s*=\s*(.+)\s*$/gm)) {
            await collector.addRelative('./' + match[1].trim().replace(/\\/g, '/'));
        }
    } catch { /* no gitmodules */ }
}

async function findModulesByQuickProbe(
    collector: ModuleCollector,
    vscodeAPI: any,
    wsdUri: vscode.Uri
): Promise<void> {
    for (const rootSeg of QUICK_PROBE_ROOTS) {
        const rootUri = joinModuleUri(vscodeAPI, wsdUri, rootSeg);
        if (!moduleRelFromUri(wsdUri, rootUri)) { continue; }

        let entries: [string, number][];
        try {
            entries = await vscodeAPI.workspace.fs.readDirectory(rootUri);
        } catch {
            continue;
        }

        if (await hasProjectMarker(vscodeAPI, rootUri)) {
            await collector.addDirUri(rootUri);
        }

        for (const [name, type] of entries) {
            if (name.startsWith('.') || EXCLUDE_DIRS.has(name)) { continue; }
            const childUri = vscodeAPI.Uri.joinPath(rootUri, name);
            if (!(await isDirectoryEntry(vscodeAPI, childUri, type))) { continue; }
            if (await hasProjectMarker(vscodeAPI, childUri)) {
                await collector.addDirUri(childUri);
            }
        }
    }
}

async function findModulesByPackageJson(
    collector: ModuleCollector,
    vscodeAPI: any,
    wsdUri: vscode.Uri,
    deadlineMs: number,
    maxResults: number
): Promise<void> {
    if (Date.now() >= deadlineMs) { return; }
    const remaining = Math.max(400, deadlineMs - Date.now());
    const source = new vscodeAPI.CancellationTokenSource();
    const timer = setTimeout(() => source.cancel(), remaining);
    try {
        const files = await vscodeAPI.workspace.findFiles(
            new vscodeAPI.RelativePattern(wsdUri, FIND_PACKAGE_JSON),
            FIND_EXCLUDE,
            maxResults,
            source.token
        );
        for (const fileUri of files) {
            const moduleUri = vscodeAPI.Uri.joinPath(fileUri, '..');
            if (!moduleRelFromUri(wsdUri, moduleUri)) { continue; }
            await collector.addDirUri(moduleUri);
        }
    } catch {
        /* cancelled or remote overload */
    } finally {
        clearTimeout(timer);
        source.dispose();
    }
}

/**
 * The projects of WordPress.
 *
 * A theme, a plugin and a block are projects, and the panel has to show them: the house
 * keeps its projects beside the workspace and links to them, and a project of WordPress
 * has no manifest of npm — the search of the editor would never reach it.
 *
 * Two ways to find them: the folders of a site (`wp-content/themes` and
 * `wp-content/plugins`), and the markers of the projects themselves — the `style.css` of a
 * theme and the `block.json` of a block. The answer of the markers is checked: a
 * `style.css` without the header of a theme is a stylesheet of something else.
 *
 * @param {ModuleCollector} collector
 * @param {any} vscodeAPI
 * @param {vscode.Uri} wsdUri
 * @param {number} deadlineMs
 * @param {number} maxResults
 * @returns {Promise<void>}
 */
async function findModulesByWordPress(
    collector: ModuleCollector,
    vscodeAPI: any,
    wsdUri: vscode.Uri,
    deadlineMs: number,
    maxResults: number
): Promise<void> {
    // The folders of a site: every theme and every plugin of it is a project.
    for (const rel of ['wp-content/themes', 'wp-content/plugins']) {
        if (Date.now() >= deadlineMs) { return; }
        const dirUri = joinModuleUri(vscodeAPI, wsdUri, rel);
        if (!moduleRelFromUri(wsdUri, dirUri)) { continue; }
        let entries: [string, number][] = [];
        try {
            entries = await vscodeAPI.workspace.fs.readDirectory(dirUri);
        } catch {
            continue;
        }
        for (const [name, type] of entries) {
            if (name.startsWith('.') || EXCLUDE_DIRS.has(name)) { continue; }
            const childUri = vscodeAPI.Uri.joinPath(dirUri, name);
            if (!(await isDirectoryEntry(vscodeAPI, childUri, type))) { continue; }
            if (await detectWordPress(vscodeAPI, childUri)) {
                await collector.addDirUri(childUri);
            }
        }
    }

    if (Date.now() >= deadlineMs) { return; }
    const remaining = Math.max(400, deadlineMs - Date.now());
    const source = new vscodeAPI.CancellationTokenSource();
    const timer = setTimeout(() => source.cancel(), remaining);
    try {
        const files = await vscodeAPI.workspace.findFiles(
            new vscodeAPI.RelativePattern(wsdUri, FIND_WORDPRESS),
            FIND_EXCLUDE,
            maxResults,
            source.token
        );
        for (const fileUri of files) {
            const moduleUri = vscodeAPI.Uri.joinPath(fileUri, '..');
            if (!moduleRelFromUri(wsdUri, moduleUri)) { continue; }
            if (await detectWordPress(vscodeAPI, moduleUri)) {
                await collector.addDirUri(moduleUri);
            }
        }
    } catch {
        /* cancelled or remote overload */
    } finally {
        clearTimeout(timer);
        source.dispose();
    }
}

/**
 * The projects behind the links of the workspace.
 *
 * The search of the editor does **not** go into a folder that is a symbolic link: the
 * pattern `**\/package.json` from the root of the workspace never reaches the projects
 * behind `submodules -> ..\submodules`. The house keeps its projects beside the
 * workspace, so the panel of the workspace would show nothing.
 *
 * So the links of the root are read on their own: the entries of a link are readable
 * (the editor sees the folder behind it), and the search **with the link as the root**
 * finds the projects inside it.
 *
 * The depth of the links is small — the links of the root of the workspace — so the
 * step is quick.
 *
 * @param {ModuleCollector} collector
 * @param {any} vscodeAPI
 * @param {vscode.Uri} wsdUri
 * @param {number} deadlineMs
 * @param {number} maxResults
 * @returns {Promise<void>}
 */
async function findModulesBehindLinks(
    collector: ModuleCollector,
    vscodeAPI: any,
    wsdUri: vscode.Uri,
    deadlineMs: number,
    maxResults: number
): Promise<void> {
    if (Date.now() >= deadlineMs) { return; }

    // The links of the root of the workspace: the house puts its projects there.
    let entries: [string, number][] = [];
    try {
        entries = await vscodeAPI.workspace.fs.readDirectory(wsdUri);
    } catch {
        return;
    }

    for (const [name, type] of entries) {
        if (Date.now() >= deadlineMs) { return; }
        if (name.startsWith('.') || EXCLUDE_DIRS.has(name)) { continue; }
        if (!isSymbolicLinkType(type, vscodeAPI.FileType.SymbolicLink)) { continue; }

        const linkUri = vscodeAPI.Uri.joinPath(wsdUri, name);
        // The link must be a folder: a link to a file is not a place for the projects.
        if (!(await isDirectoryEntry(vscodeAPI, linkUri, type))) { continue; }

        // The link itself may be a project.
        if (await hasProjectMarker(vscodeAPI, linkUri)) {
            await collector.addDirUri(linkUri);
        }

        // The projects behind it: the search with the link as the root finds them.
        const source = new vscodeAPI.CancellationTokenSource();
        const timer = setTimeout(() => source.cancel(), Math.max(400, deadlineMs - Date.now()));
        try {
            const files = await vscodeAPI.workspace.findFiles(
                new vscodeAPI.RelativePattern(linkUri, FIND_PACKAGE_JSON),
                FIND_EXCLUDE,
                maxResults,
                source.token
            );
            for (const fileUri of files) {
                const moduleUri = vscodeAPI.Uri.joinPath(fileUri, '..');
                if (!moduleRelFromUri(wsdUri, moduleUri)) { continue; }
                await collector.addDirUri(moduleUri);
            }
        } catch {
            /* cancelled or remote overload */
        } finally {
            clearTimeout(timer);
            source.dispose();
        }
    }
}

async function runModuleScan(
    vscodeAPI: any,
    wsdUri: vscode.Uri,
    stale: string[],
    extra: string[],
    onPartial?: (modules: string[]) => void | Promise<void>,
    onFinal?: (modules: string[]) => void
): Promise<string[]> {
    const { deadlineMs, hardTimeoutMs, findMaxResults } = scanTiming(vscodeAPI, wsdUri);

    const scanWork = async (): Promise<string[]> => {
        const collector = new ModuleCollector(vscodeAPI, wsdUri);
        collector.addRoot();

        const collectLive = () => filterLiveModules(vscodeAPI, wsdUri, stale, collector.toList(), extra);
        const publish = async () => {
            await onPartial?.(await collectLive());
        };

        await findModulesFromManifests(collector, vscodeAPI, wsdUri);
        await findModulesByQuickProbe(collector, vscodeAPI, wsdUri);
        await publish();

        // The projects behind the links of the root: the search of the editor does not
        // go into a folder that is a symbolic link, so they are found on their own.
        await findModulesBehindLinks(collector, vscodeAPI, wsdUri, deadlineMs, findMaxResults);
        await publish();

        if (collector.toList().length <= 1 && Date.now() < deadlineMs) {
            await findModulesByPackageJson(collector, vscodeAPI, wsdUri, deadlineMs, findMaxResults);
            await publish();
        }

        // The projects of WordPress: they have no manifest of npm, and the search of the
        // editor would never reach them.
        if (Date.now() < deadlineMs) {
            await findModulesByWordPress(collector, vscodeAPI, wsdUri, deadlineMs, findMaxResults);
            await publish();
        }

        return collectLive();
    };

    const scanPromise = scanWork();
    let timedOut = false;
    // The wait of the hard timeout is a **timer**, never a microtask: a microtask fires
    // before the work of the scan even starts, so the scan would always answer with the
    // old list of the modules — and the panel would show nothing but the root.
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Do not discard a slow remote scan: publish its final result after the timeout.
    scanPromise.then((modules) => {
        if (timedOut) { onFinal?.(modules); }
    }).catch(() => { /* caller reports */ });

    const result = await Promise.race([
        scanPromise,
        new Promise<string[]>((resolve) => {
            timer = setTimeout(() => {
                timedOut = true;
                // Do not await fs checks here: a disconnected remote can hang them forever.
                resolve(mergeModuleLists(stale, extra));
            }, hardTimeoutMs);
        }),
    ]);
    if (timer) { clearTimeout(timer); }
    return result;
}

async function scanWorkspaceModules(
    extContext: vscode.ExtensionContext,
    force = false,
    onPartial?: (modules: string[]) => void,
    onFinal?: (modules: string[]) => void
): Promise<string[]> {
    const vscodeAPI = await initVscodeAPI();
    const wsdUri: vscode.Uri | undefined = await getWorkspaceFolder(vscodeAPI?.workspace);
    const extra = getExtraModules(vscodeAPI);
    if (!extContext || !wsdUri) { return mergeModuleLists(['./'], extra); }

    const cache = await ensureCacheHydrated(extContext, wsdUri);
    const { cacheTtlMs, hardTimeoutMs } = scanTiming(vscodeAPI, wsdUri);
    const now = Date.now();

    if (!force && cache.modules?.length && (now - cache.lastScanMs) < cacheTtlMs) {
        const live = await filterLiveModules(vscodeAPI, wsdUri, cache.modules, extra);
        const hasSubmodules = live.some((m) => m !== './');
        // An empty cached list may be the result of a failed scan — rescan instead of
        // trusting it for the whole TTL. Only a non-empty live list short-circuits.
        if (hasSubmodules) {
            return live;
        }
    }

    if (!force && cache.inflight) {
        try {
            // The wait of the running scan is a **timer**: a microtask fires before the
            // scan does any work, and the panel would answer with the old list.
            let timer: ReturnType<typeof setTimeout> | undefined;
            const mods = await Promise.race([
                cache.inflight,
                new Promise<string[]>((resolve) => {
                    timer = setTimeout(() => {
                        // Same reason as in runModuleScan: never block the refresh on hung fs calls.
                        resolve(mergeModuleLists(cache.modules, extra));
                    }, hardTimeoutMs);
                }),
            ]);
            if (timer) { clearTimeout(timer); }
            return await filterLiveModules(vscodeAPI, wsdUri, mods, extra);
        } catch {
            return await filterLiveModules(vscodeAPI, wsdUri, cache.modules || ['./'], extra);
        }
    }

    const stale = await filterLiveModules(
        vscodeAPI,
        wsdUri,
        cache.modules?.length ? cache.modules : ['./'],
        extra
    );
    const generation = ++cache.generation;

    const persist = (modules: string[]) => {
        const scanned = modules.filter((m) => !extra.includes(m));
        savePersistedModules(extContext, wsdUri, scanned).catch(console.warn);
    };

    const commitResult = async (modules: string[]): Promise<string[] | undefined> => {
        if (generation !== cache.generation) { return undefined; }
        const next = modules?.length ? modules : stale;
        const staleHasSubmodules = stale.some((m) => m !== './');
        const nextHasSubmodules = next.some((m) => m !== './');
        let keepStale = false;
        if (!nextHasSubmodules && staleHasSubmodules) {
            // An empty result is only trusted when the workspace root is readable. On a
            // dropped SSH session the scan "succeeds" with nothing, so keep the old list.
            keepStale = (await moduleUriIsDirectory(vscodeAPI, wsdUri)) !== true;
        }
        if (generation !== cache.generation) { return undefined; }
        cache.modules = keepStale ? stale : next;
        cache.lastScanMs = Date.now();
        persist(cache.modules);
        return cache.modules;
    };

    let lateCommit: Promise<string[] | undefined> | undefined;
    try {
        const scanPromise = runModuleScan(
            vscodeAPI,
            wsdUri,
            stale,
            extra,
            (partial) => {
                if (generation === cache.generation) {
                    onPartial?.(partial);
                }
            },
            (final) => {
                if (generation !== cache.generation) { return; }
                // The hard timeout may have returned stale data already; publish the real result.
                lateCommit = commitResult(final).then((committed) => {
                    if (committed && generation === cache.generation) {
                        onFinal?.(committed);
                    }
                    return committed;
                }).catch(() => undefined);
            }
        );
        cache.inflight = scanPromise;
        const modules = await scanPromise;
        if (generation !== cache.generation) {
            return await filterLiveModules(vscodeAPI, wsdUri, cache.modules, extra);
        }
        if (lateCommit) {
            // The timed-out scan finished before this continuation: never overwrite it.
            const committed = await lateCommit;
            return await filterLiveModules(vscodeAPI, wsdUri, committed ?? cache.modules, extra);
        }
        const committed = await commitResult(modules);
        return await filterLiveModules(vscodeAPI, wsdUri, committed ?? cache.modules, extra);
    } catch {
        if (generation === cache.generation) {
            cache.modules = stale;
        }
        return await filterLiveModules(vscodeAPI, wsdUri, cache.modules, extra);
    } finally {
        if (generation === cache.generation) {
            cache.inflight = undefined;
        }
    }
}

// getDirs (cached per ExtensionContext) — awaits full scan; UI should use peek + background scan
const getDirs = async (extContext: vscode.ExtensionContext, force = false) => {
    return scanWorkspaceModules(extContext, force);
};

// Git commands for push operations
const getGitPushCommands = (commitMsg: string, vscodeAPI?: any, requireLocalDotGit = false) => {
    const cmds = [
        'git rm -r --cached .',
        'git add .', 'git add *',
        `git commit -m "${commitMsg}"`,
        'git pull --rebase --ff',
        'git push --all'
    ];
    if (requireLocalDotGit && vscodeAPI) {
        cmds.unshift(gitPushGuardShellCmd(vscodeAPI));
    }
    return cmds;
};

// Install commands
const getInstallCommands = () => [
    'git pull --rebase --ff',
    'git submodule update --init --recursive --remote --merge',
    'npm install -D',
    'npm audit fix'
];

const escapeDoubleQuoted = (input: string): string => String(input || "").replace(/["`$\\]/g, "\\$&").replace(/\r?\n/g, " ");

const getActiveEditorPath = async (): Promise<string | undefined> => {
    const vscodeAPI = await initVscodeAPI();
    return vscodeAPI.window.activeTextEditor?.document?.uri?.fsPath;
};

const readActiveFileText = async (): Promise<string | undefined> => {
    const vscodeAPI = await initVscodeAPI();
    const editorUri = vscodeAPI.window.activeTextEditor?.document?.uri;
    if (!editorUri) { return undefined; }
    const bytes = await vscodeAPI.workspace.fs.readFile(editorUri);
    return Buffer.from(bytes).toString("utf8");
};

const readActiveFileBase64 = async (): Promise<string | undefined> => {
    const vscodeAPI = await initVscodeAPI();
    const editorUri = vscodeAPI.window.activeTextEditor?.document?.uri;
    if (!editorUri) { return undefined; }
    const bytes = await vscodeAPI.workspace.fs.readFile(editorUri);
    return Buffer.from(bytes).toString("base64");
};

const confirmDangerousAction = async (title: string): Promise<boolean> => {
    const vscodeAPI = await initVscodeAPI();
    const answer = await vscodeAPI.window.showWarningMessage(
        `${title}: this is a power-user operation and may be destructive.`,
        { modal: true },
        "Run"
    );
    return answer === "Run";
};

const resolvePlaceholders = (cmd: string, ctx: Record<string, string>): string => {
    let result = cmd;
    for (const [key, value] of Object.entries(ctx)) {
        // use regex to replace all occurrences
        result = result.replace(new RegExp(`\\$\\{${key}\\}`, 'g'), value);
    }
    return result;
};

/** Unified message handler for webview messages */
async function handleWebviewMessage(
    message: any,
    extContext: vscode.ExtensionContext,
    refreshModules: (force?: boolean) => Promise<void>
) {
    const vscodeAPI = await initVscodeAPI();

    // Handle webview errors
    if (message?.type === 'webviewError') {
        console.warn('[vext:webviewError]', message);
        const msg = message?.message ? String(message.message) : 'Webview error';
        vscodeAPI?.window?.showWarningMessage?.(`Manager webview error: ${msg}`);
        return;
    }

    // Handle ready handshake
    if (message?.command === 'ready') {
        return refreshModules(false);
    }

    if (message?.command === 'refresh-modules') {
        return refreshModules(true);
    }

    if (message?.command === 'open-wide-manager') {
        return vscodeAPI.commands.executeCommand('vext.openManagerPanel');
    }

    const uiConfig = getManagerUiConfig(vscodeAPI);
    const actionCatalog = getFilteredActions(uiConfig);
    const actionIds = new Set(actionCatalog.map((a) => a.id));

    if (!actionIds.has(message?.command)) {
        return;
    }

    // Get workspace folder
    const wsdUri = await getWorkspaceFolder(vscodeAPI?.workspace);
    if (!wsdUri) {
        vscodeAPI?.window?.showWarningMessage?.('No workspace folder found. Open a folder/workspace first.');
        return;
    }

    //
    const moduleUri = resolveActionUri(vscodeAPI, joinModuleUri(vscodeAPI, wsdUri, message.module));
    const modules = await getDirs(extContext, false);
    const modulePath = normalizePath(vscodeAPI, moduleUri);

    // The kind of the project decides the commands of the row: a theme is PHP and composer,
    // a block is JavaScript and `@wordpress/scripts`, and a package of npm is neither.
    const wordpressKind = await detectWordPress(vscodeAPI, moduleUri);
    const wpCommands = wordpressKind
        ? wordpressCommands(
            wordpressKind,
            await projectHasFile(vscodeAPI, moduleUri, "package.json"),
            await projectHasFile(vscodeAPI, moduleUri, "composer.json")
        )
        : null;

    // Check for custom command overrides (extended branching)
    const customCommands = uiConfig.commands || {};
    let isOverridden = false;
    let overrideCmds: string[] = [];

    // Global override
    if (customCommands[message.command]) {
        isOverridden = true;
        const override = customCommands[message.command];
        overrideCmds = Array.isArray(override) ? override : [String(override)];
    }
    // Per-module override (higher priority)
    if (message.module && customCommands[message.module] && customCommands[message.module][message.command]) {
        isOverridden = true;
        const override = customCommands[message.module][message.command];
        overrideCmds = Array.isArray(override) ? override : [String(override)];
    }

    if (isOverridden) {
        const ctxVars = {
            module: String(message.module || ''),
            command: String(message.command || ''),
            workspaceFolder: normalizePath(vscodeAPI, wsdUri),
            modulePath
        };

        if (message.command?.startsWith?.('bulk_')) {
            const bulkModules = await resolveBulkModules(vscodeAPI, wsdUri, message.command, modules);
            if (!bulkModules) { return; }
            for (const m of bulkModules) {
                const mUri = resolveActionUri(vscodeAPI, joinModuleUri(vscodeAPI, wsdUri, m));
                if (message.command === 'bulk_push' && !(await moduleHasGit(vscodeAPI, mUri))) {
                    continue;
                }
                const mPath = normalizePath(vscodeAPI, mUri);
                const mCtx = { ...ctxVars, module: m, modulePath: mPath };
                let resolvedCmds = overrideCmds.map(c => resolvePlaceholders(c, mCtx));
                if (message.command === 'bulk_push') {
                    resolvedCmds = [gitPushGuardShellCmd(vscodeAPI), ...resolvedCmds];
                }
                runInTerminal(resolvedCmds, mPath, false, message.command === 'bulk_push');
            }
        } else {
            const resolvedCmds = overrideCmds.map(c => resolvePlaceholders(c, ctxVars));
            const openInNew = ['terminal', 'watch', 'dev', 'test', 'restart', 'stop', 'diff'];
            runInTerminal(resolvedCmds, modulePath, openInNew?.indexOf?.(message.command) >= 0, message.command === 'push');
        }
        return;
    }

    // Handle bulk operations - ask for input BEFORE the loop
    if (message.command?.startsWith?.('bulk_')) {
        let commitMsg: string | undefined;
        if (message.command === 'bulk_push') {
            commitMsg = await vscodeAPI?.window?.showInputBox?.({
                prompt: 'Commit Message for all?',
                value: '',
                default: 'No Description'
            });
            if (!commitMsg) { return; }
        }

        const commandMap = {
            'bulk_push': getGitPushCommands(escapeDoubleQuoted(commitMsg!), vscodeAPI, true),
            'bulk_install': ['git pull --rebase --ff', 'npm install -D', 'npm audit fix'],
            'bulk_build': ['npm run build']
        };

        const bulkModules = await resolveBulkModules(vscodeAPI, wsdUri, message.command, modules);
        if (!bulkModules) { return; }

        for (const m of bulkModules) {
            const mUri = resolveActionUri(vscodeAPI, joinModuleUri(vscodeAPI, wsdUri, m));
            if (message.command === 'bulk_push' && !(await moduleHasGit(vscodeAPI, mUri))) {
                continue;
            }
            const mPath = normalizePath(vscodeAPI, mUri);
            runInTerminal(commandMap?.[message.command] || [], mPath, false, message.command === 'bulk_push');
        }

        return;
    }

    //
    const commandMap = {
        'terminal': [''],
        'build': ['npm run build'],
        'watch': ['npm run watch'],
        'dev': ['npm run dev'],
        'test': ['npm run test'],
        'restart': ['npm run restart'],
        'stop': ['npm run stop'],
        'diff': ['git diff'],
        'publish': ['npm run build && npm run publish'],
        'install': getInstallCommands(),
        'audit-fix': ['npm audit fix'],
        'install-fix': ['npm install -D', 'npm audit fix'],
        // The commands of the project of WordPress win: the build of a block is not the
        // build of a package of npm, and the dev of a theme is not `npm run dev`.
        ...(wpCommands ?? {})
    };

    //
    const openInNew = ['terminal', 'watch', 'dev', 'test', 'restart', 'stop', 'diff'];

    // Handle single module operations
    switch (message.command) {
        case 'open-dir':
            vscodeAPI?.commands?.executeCommand?.('vscode.openFolder', moduleUri);
            break;
        case 'push': {
            if (!(await moduleHasGit(vscodeAPI, moduleUri))) {
                vscodeAPI.window.showWarningMessage('Git push: this module has no .git directory.');
                return;
            }
            const commitMsg = await vscodeAPI?.window?.showInputBox?.({
                prompt: 'Commit Message?',
                value: '',
                default: 'No Description'
            });
            if (!commitMsg) { return; }
            runInTerminal(getGitPushCommands(escapeDoubleQuoted(commitMsg), vscodeAPI, true), modulePath, false, true);
        } break;
        case 'copy-file-content': {
            const text = await readActiveFileText();
            if (!text) { vscodeAPI.window.showWarningMessage("No active file content to copy."); return; }
            await vscodeAPI.env.clipboard.writeText(text);
            vscodeAPI.window.showInformationMessage("Active file content copied.");
        } break;
        case 'copy-file-base64': {
            const b64 = await readActiveFileBase64();
            if (!b64) { vscodeAPI.window.showWarningMessage("No active file content to encode."); return; }
            await vscodeAPI.env.clipboard.writeText(b64);
            vscodeAPI.window.showInformationMessage("Active file base64 copied.");
        } break;
        case 'git-revert-file': {
            const activePath = await getActiveEditorPath();
            if (!activePath) { vscodeAPI.window.showWarningMessage("No active file for git revert."); return; }
            if (!(await confirmDangerousAction("Git revert active file"))) { return; }
            const rel = normalizePath(vscodeAPI, vscodeAPI.Uri.file(activePath)).replace(normalizePath(vscodeAPI, wsdUri) + "/", "");
            runInTerminal([`git restore -- "${escapeDoubleQuoted(rel)}"`], normalizePath(vscodeAPI, wsdUri));
        } break;
        case 'git-reset-file': {
            const activePath = await getActiveEditorPath();
            if (!activePath) { vscodeAPI.window.showWarningMessage("No active file for git reset."); return; }
            if (!(await confirmDangerousAction("Git reset active file"))) { return; }
            const rel = normalizePath(vscodeAPI, vscodeAPI.Uri.file(activePath)).replace(normalizePath(vscodeAPI, wsdUri) + "/", "");
            runInTerminal([`git reset HEAD -- "${escapeDoubleQuoted(rel)}"`], normalizePath(vscodeAPI, wsdUri));
        } break;
        case 'git-revert-dir': {
            if (!(await confirmDangerousAction("Git revert directory"))) { return; }
            runInTerminal([`git restore --source=HEAD -- .`], modulePath);
        } break;
        case 'git-reset-dir': {
            if (!(await confirmDangerousAction("Git reset directory"))) { return; }
            runInTerminal([`git reset --hard HEAD`], modulePath);
        } break;
        case 'wp-env': {
            runInTerminal(['wp-env start'], modulePath, false);
        } break;
        case 'wp-lint': {
            const hasComposer = await projectHasFile(vscodeAPI, moduleUri, "composer.json");
            runInTerminal(
                hasComposer ? ['composer run lint'] : ['phpcs --standard=WordPress .'],
                modulePath,
                false
            );
        } break;
        case 'wp-cli': {
            const command = await vscodeAPI?.window?.showInputBox?.({
                prompt: 'WP-CLI command?',
                value: 'plugin list',
                placeHolder: 'plugin list'
            });
            if (!command) { return; }
            // The site of `wp-env` lives in the container, and the CLI of the machine knows
            // nothing about it.
            const hasEnv = await projectHasFile(vscodeAPI, moduleUri, ".wp-env.json");
            runInTerminal(
                [hasEnv ? `wp-env run cli wp ${command}` : `wp ${command}`],
                modulePath,
                false
            );
        } break;
        default:
            runInTerminal(commandMap?.[message.command] || [], modulePath, openInNew?.indexOf?.(message.command) >= 0);
    }
}

function buildRefreshModules(
    extContext: vscode.ExtensionContext,
    publish: (modules: string[], scanning?: boolean) => Promise<void>
) {
    let scanGen = 0;
    const throttledPublish = createThrottledCallback(
        (mods: string[], scanning?: boolean) => { publish(mods, scanning).catch(console.warn); },
        400
    );

    return async (force = false) => {
        const gen = ++scanGen;
        const vscodeAPI = await initVscodeAPI();
        const wsdUri = await getWorkspaceFolder(vscodeAPI?.workspace);
        const extra = getExtraModules(vscodeAPI);
        if (wsdUri) { await ensureCacheHydrated(extContext, wsdUri); }
        const instant = peekModules(extContext, wsdUri, extra);
        await publish(instant, true);

        try {
            const mods = await scanWorkspaceModules(extContext, force, (partial) => {
                if (gen !== scanGen) { return; }
                throttledPublish(partial, true);
            }, (final) => {
                if (gen !== scanGen) { return; }
                publish(final, false).catch(console.warn);
            });
            if (gen !== scanGen) { return; }
            await publish(mods, false);
        } catch (e) {
            console.warn('[vext:manager] module scan failed', e);
            if (gen === scanGen) {
                await publish(instant, false);
            }
        }
    };
}

//
export class ManagerViewProvider {
    _extensionUri: any;
    _viewType: string;
    _extContext: vscode.ExtensionContext;

    static viewType = "vext.managerView";

    constructor(extContext: vscode.ExtensionContext, extensionUri, viewType: string) {
        this._extContext = extContext;
        this._extensionUri = extensionUri;
        this._viewType = viewType;
    }

    async updateView(webviewView, context, modules?, scanning = false) {
        const vscodeAPI = await initVscodeAPI();
        const uiConfig = getManagerUiConfig(vscodeAPI);
        const wsdUri = await getWorkspaceFolder(vscodeAPI?.workspace);
        const list = modules ?? peekModules(this._extContext, wsdUri, getExtraModules(vscodeAPI));
        const views = await annotateModuleViews(vscodeAPI, wsdUri, list);
        webviewView?.webview?.postMessage?.({
            type: 'modules',
            modules: views,
            scanning: Boolean(scanning),
            theme: resolveTheme(vscodeAPI, uiConfig.theme),
            actionCatalog: getFilteredActions(uiConfig),
            uiFlags: {
                layout: uiConfig.layout,
                primaryActions: uiConfig.primaryActions,
                secondaryActions: uiConfig.secondaryActions,
                bulkActions: uiConfig.bulkActions
            }
        });
    }

    async resolveWebviewView(webviewView, _resolveContext) {
        const vscodeAPI = await initVscodeAPI();
        webviewView.webview.options = { enableScripts: true, localResourceRoots: [this._extensionUri] };

        const extVersion = String(this._extContext?.extension?.packageJSON?.version ?? "0.0.0");
        const instanceId = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).toString();
        const uiConfig = getManagerUiConfig(vscodeAPI);
        const theme = resolveTheme(vscodeAPI, uiConfig.theme);
        const actionCatalog = getFilteredActions(uiConfig);
        const wsdUri = await getWorkspaceFolder(vscodeAPI?.workspace);
        const initialModules = peekModules(this._extContext, wsdUri, getExtraModules(vscodeAPI));

        let html = "";
        try {
            html = await getWebviewContent(webviewView.webview, this._extensionUri, {
                instanceId,
                viewType: this._viewType,
                version: extVersion,
                theme,
                actionCatalog,
                initialModules,
                uiFlags: {
                    layout: uiConfig.layout,
                    primaryActions: uiConfig.primaryActions,
                    secondaryActions: uiConfig.secondaryActions,
                    bulkActions: uiConfig.bulkActions
                }
            });
        } catch (e) {
            console.warn('[vext:manager] webview html failed', e);
        }
        webviewView.webview.html = html || getMinimalManagerFallbackHtml(theme, initialModules);

        const refreshModules = buildRefreshModules(this._extContext, (mods, scanning) =>
            this.updateView(webviewView, _resolveContext, mods, scanning)
        );
        let refreshTimer: ReturnType<typeof setTimeout> | undefined;
        let pendingForce = false;
        const scheduleRefresh = (force = false) => {
            pendingForce = pendingForce || force;
            if (refreshTimer) {
                clearTimeout(refreshTimer);
            }
            refreshTimer = setTimeout(() => {
                const shouldForce = pendingForce;
                pendingForce = false;
                refreshModules(shouldForce).catch(console.warn);
            }, REFRESH_DEBOUNCE_MS);
        };

        const startBackgroundWork = () => {
            getWorkspaceFolder(vscodeAPI?.workspace).then((wsdUri) => {
                if (!wsdUri) {
                    refreshModules(false).catch(console.warn);
                    return;
                }
                ensureCacheHydrated(this._extContext, wsdUri)
                    .then(() => refreshModules(false))
                    .catch((e) => {
                        console.warn('[vext:manager] hydrate failed', e);
                        refreshModules(false).catch(console.warn);
                    });
            }).catch(console.warn);
        };

        acquireManagerFileWatch(vscodeAPI); // @ts-ignore
        queueMicrotask?.(startBackgroundWork);

        const watchCb = (force = false) => scheduleRefresh(force);
        inWatch?.add?.(watchCb);
        const disposables: { dispose(): void }[] = [];
        webviewView?.onDidDispose?.(() => {
            inWatch?.delete?.(watchCb);
            releaseManagerFileWatch();
            if (refreshTimer) { clearTimeout(refreshTimer); }
            for (const d of disposables) {
                try { d.dispose(); } catch { /* ignore */ }
            }
        });
        webviewView?.onDidChangeVisibility?.(() => {
            if (webviewView?.visible) { scheduleRefresh(false); }
        });
        disposables.push(
            vscodeAPI.workspace.onDidChangeConfiguration((event: vscode.ConfigurationChangeEvent) => {
                if (event.affectsConfiguration("vext.managerView")) {
                    this.updateView(webviewView, _resolveContext).catch(console.warn);
                }
            }),
            vscodeAPI.window.onDidChangeActiveColorTheme(() => {
                if (getManagerUiConfig(vscodeAPI).theme === "auto") {
                    this.updateView(webviewView, _resolveContext).catch(console.warn);
                }
            })
        );

        try {
            webviewView?.webview?.onDidReceiveMessage?.(async message => {
                await handleWebviewMessage(message, this._extContext, refreshModules);
            });
        } catch (e) { console.warn(e); }
    }
}

//
export async function manager(context: vscode.ExtensionContext) {
    const vscodeAPI = await initVscodeAPI();
    const providerSidebar = new ManagerViewProvider(context, context?.extensionUri, ManagerViewProvider.viewType);

    const webviewOptions = { retainContextWhenHidden: true };
    const prov1 = vscodeAPI?.window?.registerWebviewViewProvider?.(
        ManagerViewProvider.viewType, providerSidebar, { webviewOptions }
    );
    if (prov1) { context?.subscriptions?.push?.(prov1); }

    // Multi-instance support: open Manager as a standalone WebviewPanel
    const openPanelCmd = vscodeAPI?.commands?.registerCommand?.("vext.openManagerPanel", async () => {
        const extVersion = String(context?.extension?.packageJSON?.version ?? "0.0.0");
        const instanceId = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).toString();
        const uiConfig = getManagerUiConfig(vscodeAPI);
        const theme = resolveTheme(vscodeAPI, uiConfig.theme);
        const actionCatalog = getFilteredActions(uiConfig);
        const wsdUri = await getWorkspaceFolder(vscodeAPI?.workspace);
        const extra = getExtraModules(vscodeAPI);
        if (wsdUri) {
            try { await ensureCacheHydrated(context, wsdUri); } catch (e) { console.warn('[vext:manager] hydrate failed', e); }
        }
        const initialModules = peekModules(context, wsdUri, extra);
        const panel = vscodeAPI.window.createWebviewPanel(
            "vext.managerPanel",
            `Manager (${extVersion})`,
            vscodeAPI.ViewColumn.One,
            { enableScripts: true, localResourceRoots: [context.extensionUri], retainContextWhenHidden: true }
        );

        let panelHtml = "";
        try {
            panelHtml = await getWebviewContent(panel.webview, context.extensionUri, {
                instanceId,
                viewType: "vext.managerPanel",
                version: extVersion,
                theme,
                actionCatalog,
                initialModules,
                uiFlags: {
                    layout: uiConfig.layout,
                    primaryActions: uiConfig.primaryActions,
                    secondaryActions: uiConfig.secondaryActions,
                    bulkActions: uiConfig.bulkActions
                }
            });
        } catch (e) {
            console.warn('[vext:manager] panel html failed', e);
        }
        panel.webview.html = panelHtml || getMinimalManagerFallbackHtml(theme, initialModules);

        const publishPanelModules = async (mods: string[], scanning = false) => {
            const liveConfig = getManagerUiConfig(vscodeAPI);
            const wsdUri = await getWorkspaceFolder(vscodeAPI?.workspace);
            const views = await annotateModuleViews(vscodeAPI, wsdUri, mods);
            panel?.webview?.postMessage?.({
                type: "modules",
                modules: views,
                scanning: Boolean(scanning),
                theme: resolveTheme(vscodeAPI, liveConfig.theme),
                actionCatalog: getFilteredActions(liveConfig),
                uiFlags: {
                    layout: liveConfig.layout,
                    primaryActions: liveConfig.primaryActions
                }
            });
        };

        const refreshModules = buildRefreshModules(context, publishPanelModules);
        let refreshTimer: ReturnType<typeof setTimeout> | undefined;
        let pendingForce = false;
        const scheduleRefresh = (force = false) => {
            pendingForce = pendingForce || force;
            if (refreshTimer) {
                clearTimeout(refreshTimer);
            }
            refreshTimer = setTimeout(() => {
                const shouldForce = pendingForce;
                pendingForce = false;
                refreshModules(shouldForce).catch(console.warn);
            }, REFRESH_DEBOUNCE_MS);
        };

        const watchCb = (force = false) => scheduleRefresh(force);
        acquireManagerFileWatch(vscodeAPI);
        inWatch.add(watchCb);
        panel.onDidDispose(() => {
            inWatch.delete(watchCb);
            releaseManagerFileWatch();
            if (refreshTimer) { clearTimeout(refreshTimer); }
        }); // @ts-ignore
        queueMicrotask?.(() => {
            return getWorkspaceFolder(vscodeAPI?.workspace).then((wsdUri) => {
                if (!wsdUri) {
                    refreshModules(false).catch(console.warn);
                    return;
                }
                ensureCacheHydrated(context, wsdUri)
                    .then(() => refreshModules(false))
                    .catch(() => refreshModules(false).catch(console.warn));
            }).catch(console.warn);
        });
        context.subscriptions.push(
            vscodeAPI.workspace.onDidChangeConfiguration((event: vscode.ConfigurationChangeEvent) => {
                if (event.affectsConfiguration("vext.managerView")) {
                    refreshModules(false).catch(console.warn);
                }
            }),
            vscodeAPI.window.onDidChangeActiveColorTheme(() => {
                if (getManagerUiConfig(vscodeAPI).theme === "auto") {
                    refreshModules(false).catch(console.warn);
                }
            })
        );

        panel.webview.onDidReceiveMessage(async (message) => {
            await handleWebviewMessage(message, context, refreshModules);
        });
    });
    if (openPanelCmd) { context?.subscriptions?.push?.(openPanelCmd); }
}

//
type TerminalStatus = 'free' | 'busy';
type TerminalEntry = { terminal: vscode.Terminal, status: TerminalStatus, preambleSent?: boolean };
const terminalMap = new Map<string, TerminalEntry>();

type TerminalHistoryMode = 'suppress' | 'persist';

function getManagerTerminalHistoryMode(vscodeAPI: any): TerminalHistoryMode {
    const v = String(vscodeAPI?.workspace?.getConfiguration?.('vext')?.get?.('managerView.terminal.history', 'suppress') || 'suppress');
    return v === 'persist' ? 'persist' : 'suppress';
}

/**
 * The temp of the house for the terminal of the manager.
 *
 * The commands of the manager are the work of the user, and their temporary files belong
 * to the RAM disk of the machine — not to the SSD of it.
 */
async function managerTempEnv(vscodeAPI: any): Promise<{ TEMP?: string; TMP?: string; PATH?: string; Path?: string }> {
    const get = (key: string) => vscodeAPI?.workspace?.getConfiguration?.()?.get?.(key);
    // The PATH of the machine as it is now: the panel starts the commands of the user, and
    // a program installed after the editor started has to be found.
    return { ...(await withMachinePath()), ...tempEnv(readTempDir(get)) };
}

/** Best-effort shell family detection for history-suppression preamble. */
function detectManagerShellFamily(vscodeAPI: any): 'bash' | 'pwsh' {
    if (Boolean(vscodeAPI?.env?.remoteName)) { return 'bash'; }
    if (process.platform !== 'win32') { return 'bash'; }
    const def = String(
        vscodeAPI?.workspace?.getConfiguration?.('terminal.integrated')?.get?.('defaultProfile.windows', 'PowerShell')
        || 'PowerShell'
    );
    const s = def.toLowerCase();
    if (s.includes('bash') || s.includes('wsl') || s.includes('zsh') || s.includes('fish')) { return 'bash'; }
    return 'pwsh';
}

/**
 * One-time preamble enabling leading-space history suppression for the detected shell.
 * Bash/zsh honor `HISTCONTROL=ignorespace` / `HIST_IGNORE_SPACE`; PowerShell uses a
 * PSReadLine `AddToHistoryHandler` that rejects lines starting with whitespace.
 */
function shellHistoryPreamble(family: 'bash' | 'pwsh'): string {
    if (family === 'pwsh') {
        return ` Set-PSReadLineOption -AddToHistoryHandler { param($line) -not ($line -match '^\\s') } # vext`;
    }
    return ` export HISTCONTROL=ignorespace:erasedups 2>/dev/null; setopt HIST_IGNORE_SPACE 2>/dev/null # vext`;
}

async function runInTerminal(cmds: string[], cwd: string, longRunning = false, autoCloseOnSuccess = false) {
    const vscodeAPI = await initVscodeAPI();
    const suppress = getManagerTerminalHistoryMode(vscodeAPI) === 'suppress';

    let entry = !longRunning ? Array.from(terminalMap.entries()).find(([dir, obj]) => dir === cwd && obj.status === 'free') : null;
    let termObj = entry?.[1];

    if (!termObj) {
        const terminal = vscodeAPI?.window.createTerminal({
            cwd,
            isTransient: suppress,
            // The temp of the house: the commands of the manager write their temporary
            // files into the RAM disk of the machine.
            env: await managerTempEnv(vscodeAPI),
        });
        termObj = { terminal, status: longRunning ? 'busy' : 'free', preambleSent: false };
        if (!longRunning) { terminalMap.set(cwd, termObj); }
    } else if (longRunning) {
        termObj.status = 'busy';
    }

    termObj?.terminal?.show();

    if (suppress && termObj && !termObj.preambleSent) {
        termObj.preambleSent = true;
        termObj.terminal?.sendText?.(shellHistoryPreamble(detectManagerShellFamily(vscodeAPI)));
    }

    const prefix = suppress ? ' ' : '';
    const lines = cmds.slice();
    if (autoCloseOnSuccess) {
        lines.push(gitAutoCloseTrailerCmd(vscodeAPI));
    }
    lines.forEach(cmd => termObj?.terminal?.sendText?.(`${prefix}${cmd}`));
}

export const __managerTest = {
    isDirectoryType,
    isFileType,
    pickModuleRel,
    pickModuleRelForDisplay,
    moduleDisplayLabel,
    relFromWorkspaceFs,
    moduleRelFromUri,
    resolveActionFsPath,
    isValidModulePath,
    filterLiveModules,
    annotateModuleViews,
    runModuleScan,
};
