import { PROCESSABLE, TOOL_ALIASES } from './protocol.mjs';
import { fragmentOf, stateBlock } from './file-state.mjs';
import { buildPatch } from './diff.mjs';
import { checkCode, problemsText } from './code-check.mjs';
import { withMachinePath } from '../fs/machine-path.ts';
import { resolveRealPathOrSelf } from '../fs/realpath.ts';

/**
 * The limit of one answer of the reading of a file.
 *
 * The answer of a tool is the context of the next turn of the model. A file of 256
 * kilobytes is a quarter of the context of a turn — and the model, which sees the file
 * whole, reads the same file again and again, and the run goes in circles.
 *
 * So the answer is cut: the model is told that the file is longer, and it reads the
 * part it needs with `start_line` and `end_line`.
 */
const READ_ANSWER_LIMIT = 48 * 1024;
const WRITE_LIMIT = 4 * 1024 * 1024;
/** The ceiling of one file the search reads: bigger files are not scanned. */
const SEARCH_FILE_HARD_LIMIT = 8 * 1024 * 1024;
const LIST_LIMIT = 400;
const SEARCH_LIMIT = 60;
const OUTPUT_LIMIT = 64 * 1024;
/**
 * The budget of the memory of the run: the code of the project goes into it before the
 * run, and the rest of the project stays on the disk.
 */
const PRELOAD_LIMIT = 64 * 1024 * 1024;
/** The number of the files the preload may take. */
const PRELOAD_FILES = 20_000;
/** The depth of the walk of the preload. */
const PRELOAD_DEPTH = 10;
/**
 * The folders that are not the code of the project: the build of it, the dependencies
 * of it, the cache of it. The preload walks past them.
 */
const PRELOAD_SKIP = /^(?:\.git|\.hg|\.svn|node_modules|dist|build|coverage|out|\.next|\.nuxt|\.cache|\.turbo|\.venv|venv|__pycache__|target|\.ai-agent|\.ai-serve|\.backup|vendor)$/i;
/**
 * The state of the house inside the project: the shots of the runs and the state of them.
 *
 * The folder `.ai` is the home of the house in the project — the contract of the project,
 * the manifest and the state of the runs. The shots are the pictures the agent took, and
 * the state of the runs is the state of the machine. Neither is the code of the project,
 * and the shots are heavy: a few PNGs of a screen are hundreds of kilobytes of bytes that
 * nobody reads as text.
 */
const PRELOAD_SKIP_PATH = /^\.ai[\\/](?:shots|tmp)(?:[\\/]|$)/i;
const COMMAND_TIMEOUT = 180_000;
/** How long the shell of the terminal may take to become ready. */
const SHELL_WAIT = 15_000;
const FILE = 1;
const DIRECTORY = 2;
const SYMLINK = 64;

const PROTECTED_FILES = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;
const FORBIDDEN_DIRS = /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker)$/i;
const NOISY_DIRS = /^(?:\.git|node_modules|\.hg|\.svn|dist|build|coverage|\.next|\.nuxt|\.cache|\.venv|venv|__pycache__|target|\.ai-agent|\.backup)$/i;
const READ_ONLY_DIRS = /^(?:\.git|node_modules)$/i;
const SEARCH_SKIP = /^\.env|\.(pem|key|p12|pfx)$/i;
/** The folders the search walks past by default: the state of the house is not the code. */
const SEARCH_NOISY_DIRS = /^(?:\.ai|\.agents?|\.claude|\.codex|\.cursor|cache|logs)$/i;
const SHELLS = ['powershell', 'pwsh', 'cmd', 'bash', 'sh', 'zsh'];
const encoder = new TextEncoder();
const utf8 = new TextDecoder('utf-8', { fatal: true });
const terminals = new Map();
/** The terminals that got the preamble of the history already. */
const preambles = new Set();

function abortError() {
    const error = new Error('Отменено.');
    error.name = 'AbortError';
    return error;
}

function ensure(signal) {
    if (signal?.aborted) {
        throw abortError();
    }
}

function byteLength(text) {
    return encoder.encode(text).length;
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) {
        return '—';
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KiB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function windowsPath(value) {
    return value.includes('\\') || /^[A-Za-z]:/.test(value);
}

function splitNative(value) {
    return String(value).replace(/\\/g, '/').replace(/\/+$/, '').split('/');
}

function canonical(value) {
    const text = splitNative(value).join('/');
    return windowsPath(String(value)) ? text.toLowerCase() : text;
}

function nativeJoin(parts, windows) {
    const joined = parts.join(windows ? '\\' : '/');
    if (windows && /^[A-Za-z]:$/.test(joined)) {
        return `${joined}\\`;
    }
    return joined;
}

function resolvePath(root, relative) {
    const rel = String(relative).replace(/\\/g, '/');
    const absolute = rel.startsWith('/') || /^[A-Za-z]:/.test(rel);
    const windows = windowsPath(root) || windowsPath(rel);
    const parts = absolute ? [] : splitNative(root);
    for (const segment of rel.split('/')) {
        if (segment === '' || segment === '.') {
            continue;
        }
        if (segment === '..') {
            if (parts.length > 1) {
                parts.pop();
            }
            continue;
        }
        parts.push(segment);
    }
    return nativeJoin(parts, windows);
}

function relativePosix(root, abs) {
    const from = splitNative(root);
    const to = splitNative(abs);
    const windows = windowsPath(root);
    const same = (left, right) => (windows ? left.toLowerCase() === right.toLowerCase() : left === right);
    let index = 0;
    while (index < from.length && index < to.length && same(from[index], to[index])) {
        index += 1;
    }
    if (index !== from.length) {
        return to.join('/');
    }
    return to.slice(from.length).join('/') || '.';
}

function isInside(root, candidate) {
    const from = canonical(root);
    const to = canonical(candidate);
    return to === from || to.startsWith(`${from}/`);
}

function dirname(value) {
    const parts = splitNative(value);
    if (parts.length <= 1) {
        return value;
    }
    parts.pop();
    return nativeJoin(parts, windowsPath(value));
}

function basename(value) {
    const parts = splitNative(value);
    return parts[parts.length - 1] || value;
}

function extname(value) {
    const name = basename(value);
    const index = name.lastIndexOf('.');
    if (index <= 0) {
        return '';
    }
    return name.slice(index).toLowerCase();
}

function joinPath(parent, name) {
    const windows = windowsPath(parent);
    const sep = windows ? '\\' : '/';
    return `${parent.replace(/[\\/]+$/, '')}${sep}${name}`;
}

function samePath(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string') {
        return false;
    }
    return canonical(left) === canonical(right);
}

/**
 * The matcher of a pattern of the names of the files.
 *
 * A pattern is a glob: `*` is any text except the slash, `**` is any text, `?` is one
 * character; `{a,b}` is a list of alternatives, and a leading `!` excludes the matching
 * files. A pattern is a list of comma-separated parts as well: `*.scss, *.svelte` is two
 * patterns.
 *
 * The pattern is matched against **the whole relative path** and against the name of the
 * file — so `*.tsx` finds `menu.tsx`, and the pattern with the double star finds
 * `src/components/menu/menu.tsx`. A leading `./` is ignored, the backslashes are read as
 * slashes: the model writes the path as the system shows it.
 *
 * @param {string} pattern
 * @returns {{ include: RegExp[]|null, exclude: RegExp[]|null }}
 */
function globMatcher(pattern) {
    const text = String(pattern ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!text) {
        return { include: null, exclude: null };
    }
    const positives = [];
    const negatives = [];
    for (const piece of splitGlobList(text)) {
        const part = piece.trim();
        if (!part) {continue;}
        const negated = part.startsWith('!');
        const body = negated ? part.slice(1) : part;
        for (const variant of expandBraces(body)) {
            const compiled = oneGlobRegex(variant);
            if (!compiled) {continue;}
            (negated ? negatives : positives).push(compiled);
        }
    }
    return {
        include: positives.length ? positives : null,
        exclude: negatives.length ? negatives : null,
    };
}

/**
 * Split a list of glob patterns on the commas that are not inside a `{a,b}` group.
 * @param {string} text
 * @returns {string[]}
 * @ai.hint pure
 */
function splitGlobList(text) {
    const out = [];
    let depth = 0;
    let current = '';
    for (const character of text) {
        if (character === '{') {depth += 1;}
        else if (character === '}') {depth = Math.max(0, depth - 1);}
        if (character === ',' && depth === 0) {
            out.push(current);
            current = '';
            continue;
        }
        current += character;
    }
    out.push(current);
    return out;
}

/**
 * The body of a glob pattern: the braces `{a,b}` are expanded and every part is compiled.
 * @param {string} raw
 * @returns {RegExp|null}
 * @ai.hint pure
 */
function oneGlobRegex(raw) {
    const part = raw.trim().replace(/^\.\//, '');
    if (!part) {return null;}
    const body = part
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '\u0000')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]')
        .replace(/\u0000/g, '.*');
    const head = body.startsWith('.*') ? `^${body}` : `^(?:.*/)?${body}`;
    return new RegExp(`${head}(?:/.*)?$`, 'i');
}

/**
 * Fix the same blind spots of `globMatcher` in the tool of the server:
 * `{a,b}` alternatives, comma-separated lists, `!` exclusions, backslashes and `./`.
 *
 * Kept beside the matcher of `u2ai-server` so the server and the extension answer the
 * same set of files.
 *
 * @param {string} pattern
 * @returns {{ include: RegExp[]|null, exclude: RegExp[]|null }}
 * @ai.hint pure
 */

/**
 * Expand the groups of alternatives of a glob: `*.{ts,svelte}` → `*.ts` and `*.svelte`.
 * @param {string} pattern
 * @returns {string[]}
 * @ai.hint pure
 */
function expandBraces(pattern) {
    const text = String(pattern ?? '');
    const open = text.indexOf('{');
    if (open < 0) {return [text];}
    let depth = 0;
    let close = -1;
    for (let index = open; index < text.length; index += 1) {
        if (text[index] === '{') {depth += 1;}
        else if (text[index] === '}') {
            depth -= 1;
            if (depth === 0) { close = index; break; }
        }
    }
    if (close < 0) {return [text];}
    const head = text.slice(0, open);
    const tail = text.slice(close + 1);
    const options = [];
    let current = '';
    depth = 0;
    for (const character of text.slice(open + 1, close)) {
        if (character === '{') {depth += 1;}
        if (character === '}') {depth -= 1;}
        if (character === ',' && depth === 0) { options.push(current); current = ''; continue; }
        current += character;
    }
    options.push(current);
    const out = [];
    for (const option of options) {
        for (const rest of expandBraces(`${head}${option}${tail}`)) {out.push(rest);}
    }
    return out;
}

/**
 * Whether a relative path of a file matches the pattern of the search.
 * @param {{ include: RegExp[]|null, exclude: RegExp[]|null }} names
 * @param {string} relative
 * @param {string} name
 * @returns {boolean}
 * @ai.hint pure
 */
function matchesGlob(names, relative, name) {
    if (!names || (!names.include && !names.exclude)) {return true;}
    if (names.exclude?.some((pattern) => pattern.test(name) || pattern.test(relative))) {return false;}
    if (names.include && !names.include.some((pattern) => pattern.test(name) || pattern.test(relative))) {return false;}
    return true;
}

/**
 * Whether the path of a file matches the query of the search.
 *
 * The search of the paths matches the whole path and every part of it: a query of `src`
 * finds `src/app.js` as well as `app/src/x.js`.
 *
 * @param {string} query
 * @param {boolean} regex
 * @param {RegExp|null} matcher
 * @param {string} relative
 * @returns {boolean}
 */
function matchPath(query, regex, matcher, relative) {
    if (regex) {
        return matcher ? matcher.test(relative) : false;
    }
    const needle = query.toLowerCase();
    if (relative.toLowerCase().includes(needle)) {
        return true;
    }
    return relative.toLowerCase().split('/').some((part) => part.includes(needle));
}

/**
 * The real roots of the run: the root itself and the folders it links to.
 *
 * The house keeps its projects **beside** the workspace and links to them: the root of the
 * run holds a link to every project of the house (`submodules -> ..\submodules`). A link of
 * the root is therefore **part of the project**, and a path through it does not leave the
 * working directory.
 *
 * A link deeper than the root is not: a link inside a project may lead anywhere, and the
 * guard of the secrets still holds there.
 *
 * @param {object} io the file system of the run
 * @returns {Promise<string[]>} the real paths of the roots
 */
async function realRootsOf(io) {
    const roots = [];
    try {
        roots.push(await io.realpath(io.root));
    } catch {
        roots.push(io.root);
    }
    let entries = [];
    try {
        entries = await io.readdir(io.root);
    } catch {
        return roots;
    }
    for (const entry of entries) {
        if (!entry?.isSymbolicLink) { continue; }
        try {
            roots.push(await io.realpath(resolvePath(io.root, entry.name)));
        } catch { /* the link is broken */ }
    }
    return roots;
}

async function resolveInside(io, relative, { forWrite = false, allowRoot = true } = {}) {
    if (typeof relative !== 'string') {
        throw new Error('Путь должен быть строкой.');
    }
    if (relative.includes('\0')) {
        throw new Error('Путь содержит NUL.');
    }
    const cleaned = relative.trim() === '' || relative.trim() === '.' ? '.' : relative.trim();
    const abs = resolvePath(io.root, cleaned);
    if (!isInside(io.root, abs)) {
        throw new Error(`Путь вне рабочего каталога: ${relative}`);
    }
    const rel = relativePosix(io.root, abs);
    if (rel === '.' && !allowRoot) {
        throw new Error('Нужен путь к файлу, а не к корню.');
    }
    const segments = rel === '.' ? [] : rel.split('/');
    for (const [index, segment] of segments.entries()) {
        if (FORBIDDEN_DIRS.test(segment)) {
            throw new Error(`Доступ запрещён: ${rel}`);
        }
        if (index === segments.length - 1 && PROTECTED_FILES.test(segment)) {
            throw new Error(`Файл с секретами недоступен: ${rel}`);
        }
        if (forWrite && READ_ONLY_DIRS.test(segment)) {
            throw new Error(`Запись в ${segment} запрещена: ${rel}`);
        }
    }
    if (forWrite && (rel === '.backup' || rel.startsWith('.backup/'))) {
        throw new Error(`Запись в .backup запрещена: ${rel}`);
    }
    let probe = abs;
    for (;;) {
        const stat = await io.stat(probe);
        if (stat?.isSymbolicLink) {
            // **The links of the root are the projects of the house.** The house keeps its
            // projects beside the workspace and links to them, and a path through such a
            // link is inside the working directory — the check is made against the real
            // paths of the root **and** of the folders it links to.
            const realRoots = await realRootsOf(io);
            let real = '';
            try {
                real = await io.realpath(probe);
            } catch {
                real = '';
            }
            const inside = real && realRoots.some((realRoot) => isInside(realRoot, real));
            if (!inside) {
                throw new Error(`Путь через символическую ссылку выходит за рабочий каталог: ${rel}`);
            }
            break;
        }
        if (stat) {
            break;
        }
        const parent = dirname(probe);
        if (parent === probe) {
            break;
        }
        probe = parent;
    }
    return { abs, rel };
}

function findDocument(vscode, abs) {
    const docs = vscode?.workspace?.textDocuments;
    if (!Array.isArray(docs)) {
        return null;
    }
    for (const doc of docs) {
        if (!doc?.uri || (doc.uri.scheme !== 'file' && doc.uri.scheme !== 'vscode-remote' && doc.uri.scheme !== 'vscode-vfs')) {
            continue;
        }
        if (samePath(doc.uri.fsPath, abs)) {
            return doc;
        }
    }
    return null;
}

function folderUri(vscode, root) {
    const folders = vscode.workspace?.workspaceFolders;
    if (!Array.isArray(folders)) {
        return null;
    }
    for (const folder of folders) {
        if (samePath(folder?.uri?.fsPath, root)) {
            return folder.uri;
        }
    }
    return null;
}

function locate(vscode, root, abs) {
    const base = folderUri(vscode, root) ?? vscode.Uri.file(root);
    if (base.scheme === 'file' || typeof vscode.Uri.joinPath !== 'function') {
        return vscode.Uri.file(abs);
    }
    const rel = relativePosix(root, abs);
    if (rel === '.') {
        return base;
    }
    return vscode.Uri.joinPath(base, ...rel.split('/'));
}

function missingFile(error) {
    return error?.code === 'FileNotFound'
        || error?.code === 'EntryNotFound'
        || error?.code === 'ENOENT'
        || error?.name === 'EntryNotFound';
}

function describeType(type) {
    const symlink = (type & SYMLINK) === SYMLINK;
    return {
        isFile: (type & FILE) === FILE && !symlink,
        isDirectory: (type & DIRECTORY) === DIRECTORY && !symlink,
        isSymbolicLink: symlink,
    };
}

/**
 * The state of a path **with the link followed**.
 *
 * `vscode.workspace.fs.stat` reports a link as a link and says nothing about what is
 * behind it, while `readFile` follows it and returns the bytes of the target. So the
 * question «what is it — a file, a folder? — and how big is it?» has to be asked of the
 * **target**, and the answer is the one the reading will really meet.
 *
 * @param {object} io the file system of the run
 * @param {string} abs the absolute path
 * @returns {Promise<{ isFile: boolean, isDirectory: boolean, isSymbolicLink: boolean, size: number }|null>}
 */
async function statFollowed(io, abs) {
    const info = await io.stat(abs);
    if (!info?.isSymbolicLink) {
        return info;
    }
    // **A link is not a reason to refuse.** A link that stays inside the project is a part
    // of the project: a link to a file beside its copy, a link to a folder of the same
    // workspace. `resolveInside` has already checked where the link leads — it is read
    // here, with the bytes, and the kind is the kind of the target.
    try {
        const real = await io.realpath(abs);
        const target = await io.stat(real);
        if (target) {
            return { ...target, isSymbolicLink: false };
        }
    } catch { /* the link is broken: it stays a link, and the caller refuses it */ }
    return info;
}

function chosenShell(value) {
    if (value === null || value === undefined || value === '') {
        return null;
    }
    if (!SHELLS.includes(value)) {
        throw new Error(`shell: ${SHELLS.join(' | ')}`);
    }
    return value;
}

function commandTimeout(args) {
    const seconds = Number.isInteger(args?.timeout_seconds) ? args.timeout_seconds : Math.round(COMMAND_TIMEOUT / 1000);
    return Math.min(900, Math.max(1, seconds)) * 1000;
}

function quotePwsh(value) {
    return `'${String(value).replaceAll("'", "''")}'`;
}

function quoteCmd(value) {
    return `"${String(value).replaceAll('"', '""')}"`;
}

function quoteSh(value) {
    return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/**
 * The shell of the command, when the model does not name one.
 *
 * The model writes the commands of the shell it knows — and it knows the shell of the
 * machine of the developer, not the machine of the user. So the command went to the
 * terminal as it was written, and the shell of the user answered it with an error: the
 * model saw "ls: not found" (or the PowerShell complaint about the parameters), and it
 * read another file, and then another — the run went in circles until the budget of the
 * turns was gone.
 *
 * So the shell is named: the default of the machine of the user, and the model is told
 * what it is.
 *
 * @param {any} vscode
 * @returns {string} the name of the shell
 */
export function defaultShell(vscode) {
    if (process.platform !== 'win32') {
        return 'bash';
    }
    const def = String(
        vscode?.workspace?.getConfiguration?.('terminal.integrated')?.get?.('defaultProfile.windows', 'PowerShell')
        || 'PowerShell',
    ).toLowerCase();
    if (def.includes('bash') || def.includes('wsl')) {
        return 'bash';
    }
    // "Command Prompt" is the name of the profile of cmd.
    if (def.includes('cmd') || def.includes('command prompt')) {
        return 'cmd';
    }
    if (def.includes('git') || def.includes('nu')) {
        return 'bash';
    }
    return 'powershell';
}

/**
 * The line of the command.
 *
 * The shell is always named: the command of the model is the command of the shell it
 * was written for, and the terminal of the editor has its own default.
 *
 * @param {string} command
 * @param {string} shell
 * @returns {string}
 */
function commandLine(command, shell) {
    switch (shell) {
        case 'powershell':
        case 'pwsh':
            return `${shell} -NoProfile -NonInteractive -Command ${quotePwsh(command)}`;
        case 'cmd':
            return `cmd /d /s /c ${quoteCmd(command)}`;
        case 'bash':
        case 'sh':
        case 'zsh':
            return `${shell} -lc ${quoteSh(command)}`;
        default:
            return command;
    }
}

function scriptLine(absPath, shell, args) {
    const ext = extname(absPath);
    const chosen = shell || (ext === '.ps1' ? 'powershell' : ext === '.cmd' || ext === '.bat' ? 'cmd' : ext === '.sh' || ext === '.bash' ? 'bash' : null);
    if (!SHELLS.includes(chosen)) {
        throw new Error('Укажите shell: powershell, pwsh, cmd, bash, sh или zsh.');
    }
    const extra = args.map((item) => String(item));
    if (chosen === 'powershell' || chosen === 'pwsh') {
        return `${chosen} -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${quotePwsh(absPath)}${extra.length ? ` ${extra.map(quotePwsh).join(' ')}` : ''}`;
    }
    if (chosen === 'cmd') {
        return `cmd /d /c ${[quoteCmd(absPath), ...extra.map(quoteCmd)].join(' ')}`;
    }
    return [chosen, quoteSh(absPath), ...extra.map(quoteSh)].join(' ');
}

/** The places a command of the editor may run. */
const TARGETS = ['auto', 'host', 'server', 'remote'];

/**
 * The destination of SSH out of what the user or the model wrote.
 *
 * It takes what a user writes when he thinks of a machine: `192.168.0.110`,
 * `U2RE@192.168.0.110`, `host:2222`, `[::1]:2222`, an alias of `~/.ssh/config`, or a
 * whole `ws://…` address of the setting of the server.
 *
 * @param {string} text
 * @returns {{ destination: string, port: string }|null}
 */
function sshDestination(text) {
    let value = String(text ?? '').trim();
    if (!value) {
        return null;
    }
    value = value.replace(/^(wss?|https?):\/\//i, '').replace(/\/.*$/, '');
    const at = value.lastIndexOf('@');
    const user = at >= 0 ? value.slice(0, at) : '';
    let host = at >= 0 ? value.slice(at + 1) : value;
    let port = '';
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(host);
    if (bracketed) {
        host = bracketed[1];
        port = bracketed[2] ?? '';
    } else {
        const colon = host.lastIndexOf(':');
        if (colon > 0 && /^\d+$/.test(host.slice(colon + 1))) {
            port = host.slice(colon + 1);
            host = host.slice(0, colon);
        }
    }
    if (!host || /\s/.test(host)) {
        return null;
    }
    return { destination: `${user ? `${user}@` : ''}${host}`, port };
}

/** Whether the machine of the server is the machine of the window (or is not named). */
function isLocalMachine(host) {
    const name = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return !name || name === 'localhost' || name === '127.0.0.1' || name === '::1' || name === '0.0.0.0';
}

/**
 * The line of the terminal that runs a command on another machine.
 *
 * The command goes to `ssh` as **one** argument, quoted for the shell of the terminal;
 * the remote side runs it in the shell of the login of that machine.
 *
 * @param {{ destination: string, port: string, remote: string, shell: string }} options
 * @returns {string}
 */
function sshLine({ destination, port, remote, shell }) {
    const quoted = shell === 'cmd' ? quoteCmd(remote) : shell === 'bash' || shell === 'sh' || shell === 'zsh' ? quoteSh(remote) : quotePwsh(remote);
    return `ssh -o BatchMode=yes${port ? ` -p ${port}` : ''} ${destination} -- ${quoted}`;
}

/** The command line of the remote side: the command, in the directory it was asked for. */
function remoteCommandLine(command, cwd) {
    const text = String(command ?? '');
    const dir = String(cwd ?? '').trim();
    return dir ? `cd ${quoteSh(dir)} && ${text}` : text;
}

function commandReport(result, timeoutMs) {
    const status = result.cancelled
        ? 'отменена'
        : result.timedOut
            ? `таймаут ${timeoutMs / 1000} с`
            : result.error
                ? `ошибка запуска: ${result.error}`
                : `exit code ${result.exitCode}`;
    const body = [`status: ${status}`, `duration_ms: ${result.durationMs}`];
    if (result.stdout) {
        body.push(`--- stdout ---\n${result.stdout}`);
    }
    if (result.stderr) {
        body.push(`--- stderr ---\n${result.stderr}`);
    }
    if (result.truncated) {
        body.push('(вывод усечён)');
    }
    return { output: body.join('\n'), summary: status };
}

function cleanOutput(text) {
    return text
        .replaceAll(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
        .replaceAll(/\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
}

/**
 * Wait for the integration of the shell of the terminal.
 *
 * The integration comes when the shell of the terminal is ready — it is not there the
 * moment the terminal is made. So the wait is a **timer**, and the event of the editor
 * ends it earlier.
 *
 * @param {object} vscode
 * @param {object} terminal
 * @param {AbortSignal} [signal]
 * @returns {Promise<object>} the integration of the shell
 */
function waitForShell(vscode, terminal, signal) {
    if (terminal.shellIntegration) {
        return Promise.resolve(terminal.shellIntegration);
    }
    return new Promise((resolve, reject) => {
        let subscription = { dispose() {} };
        let settled = false;
        const timer = setTimeout(() => {
            finish(new Error('Интеграция терминала не включилась.'));
        }, SHELL_WAIT);
        const finish = (error, integration) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            subscription.dispose();
            signal?.removeEventListener('abort', onAbort);
            if (error) {
                reject(error);
                return;
            }
            resolve(integration);
        };
        const onAbort = () => finish(abortError());
        signal?.addEventListener('abort', onAbort, { once: true });
        if (typeof vscode.window?.onDidChangeTerminalShellIntegration !== 'function') {
            finish(new Error('Интеграция терминала недоступна.'));
            return;
        }
        subscription = vscode.window.onDidChangeTerminalShellIntegration((event) => {
            if (event?.terminal !== terminal || !event.shellIntegration) {
                return;
            }
            finish(null, event.shellIntegration);
        });
        if (signal?.aborted) {
            onAbort();
        }
    });
}

/**
 * Wait for the end of the execution of a command.
 *
 * The wait ends in three ways: the command is over, the signal is aborted, or the time
 * is up. The timer is a **timer**: a microtask would fire before the command has even
 * started, and every command would look like it had timed out.
 *
 * @param {object} vscode
 * @param {object} execution the execution of the shell
 * @param {number} timeoutMs
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ exitCode: number|null, timedOut: boolean, cancelled: boolean }>}
 */
function waitForExit(vscode, execution, timeoutMs, signal) {
    return new Promise((resolve) => {
        let subscription = { dispose() {} };
        let settled = false;
        let timer = null;
        const finish = (result) => {
            if (settled) {
                return;
            }
            settled = true;
            if (timer) {
                clearTimeout(timer);
            }
            subscription.dispose();
            signal?.removeEventListener('abort', onAbort);
            resolve(result);
        };
        const onAbort = () => finish({ exitCode: null, timedOut: false, cancelled: true });
        signal?.addEventListener('abort', onAbort, { once: true });
        if (typeof vscode.window?.onDidEndTerminalShellExecution === 'function') {
            subscription = vscode.window.onDidEndTerminalShellExecution((event) => {
                if (event?.execution !== execution) {
                    return;
                }
                finish({ exitCode: event.exitCode ?? null, timedOut: false, cancelled: false });
            });
        }
        // The time of the command is up: the run goes on without it.
        timer = setTimeout(() => finish({ exitCode: null, timedOut: true, cancelled: false }), timeoutMs);
        if (signal?.aborted) {
            onAbort();
        }
    });
}

async function collectOutput(stream, sink = { stdout: '', truncated: false }) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
        return sink;
    }
    try {
        for await (const chunk of stream) {
            const text = cleanOutput(String(chunk ?? ''));
            if (!text) {
                continue;
            }
            if (sink.stdout.length >= OUTPUT_LIMIT) {
                sink.truncated = true;
                continue;
            }
            const room = OUTPUT_LIMIT - sink.stdout.length;
            sink.stdout += text.slice(0, room);
            if (text.length > room) {
                sink.truncated = true;
            }
        }
    } catch {
        // The terminal was closed under the read: the output collected so far stays.
    }
    return sink;
}

/**
 * The family of the shell of the terminal.
 *
 * The way of the suppression of the history depends on the shell: bash and zsh keep the
 * line that starts with a space out of the history when `HISTCONTROL` says so, and
 * PowerShell keeps it out when PSReadLine is told to.
 *
 * @param {object} vscode
 * @returns {'bash'|'pwsh'}
 */
export function detectShellFamily(vscode) {
    if (vscode?.env?.remoteName) {
        return 'bash';
    }
    if (process.platform !== 'win32') {
        return 'bash';
    }
    const def = String(
        vscode?.workspace?.getConfiguration?.('terminal.integrated')?.get?.('defaultProfile.windows', 'PowerShell')
        || 'PowerShell',
    );
    const name = def.toLowerCase();
    if (name.includes('bash') || name.includes('wsl') || name.includes('zsh') || name.includes('fish')) {
        return 'bash';
    }
    return 'pwsh';
}

/**
 * The preamble that teaches the shell to keep the commands of the agent out of the
 * history.
 *
 * Bash and zsh honour `HISTCONTROL=ignorespace` and `HIST_IGNORE_SPACE`; PowerShell uses
 * a PSReadLine `AddToHistoryHandler` that refuses the lines that start with a space.
 *
 * @param {'bash'|'pwsh'} family
 * @returns {string}
 */
export function historyPreamble(family) {
    if (family === 'pwsh') {
        return ` Set-PSReadLineOption -AddToHistoryHandler { param($line) -not ($line -match '^\\s') } # vext`;
    }
    return ` export HISTCONTROL=ignorespace:erasedups 2>/dev/null; setopt HIST_IGNORE_SPACE 2>/dev/null # vext`;
}

/**
 * The line of the command, with the mark of the history.
 *
 * A line that starts with a space is the one the shells keep out of the history — when
 * the preamble above has taught them to. So the command of the agent goes into the
 * terminal with that space in front of it, and the user never sees it in the history.
 *
 * @param {string} command
 * @param {boolean} suppress
 * @returns {string}
 */
export function historyLine(command, suppress) {
    const text = String(command ?? '');
    return suppress ? ` ${text}` : text;
}

async function runInTerminal(vscode, commandText, { cwd, timeoutMs, signal, suppressHistory = true, visibility = 'show', tempEnv = {} }) {
    const started = Date.now();
    const empty = { exitCode: null, timedOut: false, cancelled: false, durationMs: 0, truncated: false, stdout: '', stderr: '', error: null };
    if (signal?.aborted) {
        return { ...empty, cancelled: true };
    }
    if (typeof vscode.window?.createTerminal !== 'function') {
        return { ...empty, durationMs: Date.now() - started, error: 'Терминал редактора недоступен.' };
    }
    const key = canonical(cwd);
    let terminal = terminals.get(key);
    if (terminal?.exitStatus) {
        terminals.delete(key);
        terminal = null;
    }
    if (!terminal) {
        // The terminal is **transient** when the history is suppressed: the shell of the
        // agent is not a session of the user, and the terminal must not come back with
        // the next start of the editor.
        terminal = vscode.window.createTerminal({
            name: 'U2RE Agent',
            cwd: locate(vscode, cwd, cwd),
            isTransient: suppressHistory,
            // The temp of the house: the shell of the agent writes its temporary files
            // into the RAM disk of the machine, and the SSD is not worn out by a run.
            // The PATH of the machine is the one of **now**: a program installed after the
            // editor started has to be found by the shell of the agent.
            env: { ...(await withMachinePath()), ...tempEnv ?? {} },
        });
        terminals.set(key, terminal);
    }
    // The terminal is **shown** by default: the commands of the agent are the work of
    // the user, and a terminal that runs in the background without appearing in the
    // panel looks like a terminal that does nothing at all.
    //
    // The user may have it another way: `hide` keeps it in the background, and `close`
    // shows it for the time of the command and closes it after — so the panel of the
    // terminal stays clean.
    const shown = visibility !== 'hide';
    if (shown) {
        try {
            terminal.show?.(true);
        } catch {
            /* the window is closed */
        }
    }
    let integration;
    try {
        integration = await waitForShell(vscode, terminal, signal);
    } catch (error) {
        if (error?.name === 'AbortError') {
            throw error;
        }
        terminal.dispose?.();
        terminals.delete(key);
        return { ...empty, durationMs: Date.now() - started, error: error?.message || String(error) };
    }
    // The preamble is sent once per terminal: it teaches the shell to keep the commands
    // of the agent out of the history of the system.
    if (suppressHistory && !preambles.has(key)) {
        preambles.add(key);
        integration.executeCommand(historyPreamble(detectShellFamily(vscode)));
    }
    const execution = integration.executeCommand(historyLine(commandText, suppressHistory));
    const ending = waitForExit(vscode, execution, timeoutMs, signal);
    // The reading of the output is a stream that ends only with the command. A command
    // that outlives its timeout (or is cancelled) would leave this read pending forever:
    // the tool would never answer and the run would hang in the terminal. So the wait of
    // the exit and the read of the output are awaited together, and the terminal is closed
    // when the wait ends by time or by cancel.
    const sink = { stdout: '', truncated: false };
    const collecting = collectOutput(execution.read(), sink);
    const end = await ending;
    if (end.timedOut || end.cancelled) {
        terminal.dispose?.();
        terminals.delete(key);
        preambles.delete(key);
    } else if (visibility === 'close') {
        // The terminal is closed after the command: the user wanted it out of the way,
        // and the next command will make a new one.
        terminal.dispose?.();
        terminals.delete(key);
        preambles.delete(key);
    }
    if (end.timedOut || end.cancelled) {
        // Give the closed terminal a moment to flush what was already printed; the read
        // may never settle if the shell did not die with the terminal.
        await Promise.race([
            collecting,
            new Promise((resolve) => {
                const timer = setTimeout(resolve, 300);
                timer.unref?.();
            }),
        ]);
    } else {
        await collecting;
    }
    return {
        exitCode: end.exitCode,
        timedOut: end.timedOut,
        cancelled: end.cancelled,
        durationMs: Date.now() - started,
        truncated: sink.truncated,
        stdout: sink.stdout,
        stderr: '',
        error: null,
    };
}

export function createWorkspaceIo(vscode, root) {
    return {
        root,
        /** The terminal of the agent keeps its commands out of the history of the system. */
        suppressHistory: true,
        /** The shell of the commands of the agent: the default of the machine of the user. */
        shell: defaultShell(vscode),
        /**
         * The machine of the server of the agent, when it is not this one
         * (`vext.agent.host`). A command with `target: 'server'` runs there.
         */
        get serverHost() {
            return String(vscode?.workspace?.getConfiguration?.()?.get?.('vext.agent.host') ?? '').trim();
        },
        /**
         * The visibility of the terminal of the agent: `show`, `hide` or `close`.
         *
         * `close` shows the terminal for the time of the command and closes it after —
         * so the panel of the terminal stays clean.
         */
        terminalVisibility: 'show',
        /**
         * The temp of the house: the names of the environment that the shell of the agent
         * gets. The RAM disk of the machine, when it has one.
         */
        tempEnv: {},
        /**
         * The memory of the files that were read.
         *
         * The model reads the same file again and again — the context of the run grows,
         * and the model loses the thread of what it has seen. So the editor remembers
         * the files, and the second reading of one is answered from the memory.
         *
         * The memory is the **flat file system** of the house: the memory first, the
         * disk after. The files of the project are read into it before the run, and
         * every path carries a note — 'ram' or 'disk' — so the user sees where the code
         * of the project lies.
         */
        readMemory: new Map(),
        /**
         * The signature of the places already read in this conversation: key `rel|from|to`
         * → `size:mtimeMs` of the file at the moment of the read. The second read of the
         * same place of an unchanged file is answered with a short note, not the text.
         */
        readSeen: new Map(),
        /**
         * The note of a path: 'ram' or 'disk'.
         *
         * @param {string} rel
         * @returns {'ram'|'disk'}
         */
        note(rel) {
            return this.readMemory.has(rel) ? 'ram' : 'disk';
        },
        /**
         * Read the project into the memory.
         *
         * The preload puts the code of the project in the memory before the run: the
         * manifests of it, the source of it and the docs go first, and the noisy folders
         * — the build, the dependencies — are walked past. The files that do not fit
         * stay on the disk, and the note of them says so.
         *
         * @param {{ maxBytes?: number, maxFiles?: number, maxDepth?: number }} [options]
         * @returns {Promise<{ files: number, bytes: number, spilled: number }>}
         */
        async preload(options = {}) {
            const maxBytes = Math.max(0, Math.min(PRELOAD_LIMIT, Number(options.maxBytes ?? PRELOAD_LIMIT)));
            const maxFiles = Math.max(0, Math.min(PRELOAD_FILES, Number(options.maxFiles ?? PRELOAD_FILES)));
            const maxDepth = Math.max(1, Math.min(PRELOAD_DEPTH, Number(options.maxDepth ?? PRELOAD_DEPTH)));
            let files = 0;
            let bytes = 0;
            let spilled = 0;

            /**
             * The weight of a file: the important ones go into the memory first.
             *
             * @param {string} name
             * @returns {number} the bigger, the sooner
             */
            const weightOf = (name) => {
                if (/^(package\.json|readme\.md|tsconfig.*\.json|.*\.config\.[jt]s)$/i.test(name)) {
                    return 0;
                }
                if (/\.(md|mdx|txt)$/i.test(name)) {
                    return 1;
                }
                if (/\.(ts|tsx|js|jsx|mjs|cjs|json|scss|css|html|py|rs|go)$/i.test(name)) {
                    return 2;
                }
                return 4;
            };

            /**
             * The walk of the tree.
             *
             * @param {string} dir
             * @param {string} prefix
             * @param {number} depth
             * @returns {Promise<void>}
             */
            const walk = async (dir, prefix, depth) => {
                if (depth > maxDepth) {
                    return;
                }
                let entries = [];
                try {
                    entries = await this.readdir(dir);
                } catch {
                    return;
                }
                entries.sort((a, b) => (weightOf(a.name) - weightOf(b.name))
                    || a.name.localeCompare(b.name));
                for (const entry of entries) {
                    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
                    const abs = joinPath(dir, entry.name);
                    if (entry.isSymbolicLink) {
                        // **The links of the root are the projects of the house.** The house
                        // keeps its projects beside the workspace and links to them, and the
                        // preload has to go into them — otherwise the memory of the run
                        // holds nothing of the projects of the house. The link is followed
                        // when it is directly under the root of the walk.
                        if (!prefix) {
                            await walk(abs, relative, depth + 1);
                            continue;
                        }
                        // **A link to a file is a file.** The guard of the paths has already
                        // checked where the link leads, so a link inside the project goes
                        // into the memory of the run like the file it names — and the model
                        // reads it from the memory, without touching the disk.
                        const linked = await statFollowed(this, abs);
                        if (!linked?.isFile) {
                            continue;
                        }
                    } else if (entry.isDirectory) {
                        // The noisy folders are not the code of the project.
                        if (PRELOAD_SKIP.test(entry.name)) {
                            continue;
                        }
                        // The state of the house in the project: the shots and the runs.
                        if (PRELOAD_SKIP_PATH.test(relative)) {
                            continue;
                        }
                        await walk(abs, relative, depth + 1);
                        continue;
                    } else if (!entry.isFile) {
                        continue;
                    }
                    // The memory is full: the file stays on the disk, and it is marked.
                    if (bytes >= maxBytes || files >= maxFiles) {
                        spilled += 1;
                        continue;
                    }
                    let content = null;
                    try {
                        content = await this.readFile(abs);
                    } catch {
                        continue;
                    }
                    if (!content) {
                        continue;
                    }
                    const size = byteLength(content);
                    if (bytes + size > maxBytes) {
                        spilled += 1;
                        continue;
                    }
                    this.readMemory.set(relative, {
                        size,
                        mtimeMs: (await this.stat(abs).catch(() => null))?.mtimeMs ?? 0,
                        lines: 0,
                        content,
                    });
                    files += 1;
                    bytes += size;
                }
            };

            await walk(root, '', 1);
            return { files, bytes, spilled };
        },
        async readFile(abs) {
            const doc = findDocument(vscode, abs);
            if (doc) {
                return encoder.encode(doc.getText());
            }
            try {
                return await vscode.workspace.fs.readFile(locate(vscode, root, abs));
            } catch (error) {
                if (missingFile(error)) {
                    return null;
                }
                throw error;
            }
        },
        /**
         * The real path of a file or a folder: the name it has on the disk, with every
         * link resolved.
         *
         * The native realpath asks the driver of the volume, and a RAM disk cannot answer
         * it — so the walk of Node.js answers for it.
         */
        realpath(abs) {
            return resolveRealPathOrSelf(abs);
        },
        async writeFile(abs, text) {            const doc = findDocument(vscode, abs);
            if (doc) {
                const edit = new vscode.WorkspaceEdit();
                const end = doc.positionAt(doc.getText().length);
                edit.replace(doc.uri, new vscode.Range(new vscode.Position(0, 0), end), text);
                const applied = await vscode.workspace.applyEdit(edit);
                if (!applied) {
                    throw new Error(`Не удалось применить правку: ${basename(abs)}`);
                }
                const saved = await doc.save();
                if (saved === false) {
                    throw new Error(`Не удалось сохранить ${basename(abs)}.`);
                }
                return;
            }
            const uri = locate(vscode, root, abs);
            await vscode.workspace.fs.createDirectory(locate(vscode, root, dirname(abs)));
            await vscode.workspace.fs.writeFile(uri, encoder.encode(text));
        },
        async deleteFile(abs) {
            await vscode.workspace.fs.delete(locate(vscode, root, abs));
        },
        async stat(abs) {
            // **The open editor buffer is the truth, not the disk.** A dirty document
            // differs from its file; a stat that answers the disk would say the remembered
            // buffer is fresh while the user has already changed it.
            const open = findDocument(vscode, abs);
            if (open) {
                const text = open.getText();
                return {
                    isFile: true,
                    isDirectory: false,
                    isSymbolicLink: false,
                    size: byteLength(text),
                    // The version of the document grows with every edit of the user.
                    mtimeMs: typeof open.version === 'number' ? open.version : -byteLength(text),
                };
            }
            try {
                const info = await vscode.workspace.fs.stat(locate(vscode, root, abs));
                return {
                    ...describeType(info.type),
                    size: info.size,
                    mtimeMs: typeof info.mtime === 'number' ? info.mtime : 0,
                };
            } catch (error) {
                if (!missingFile(error)) {
                    throw error;
                }
                return null;
            }
        },
        async readdir(abs) {
            const entries = await vscode.workspace.fs.readDirectory(locate(vscode, root, abs));
            return entries.map(([name, type]) => ({ name, ...describeType(type) }));
        },
        async copy(from, to, { isDirectory = false } = {}) {
            if (!isDirectory) {
                const source = findDocument(vscode, from);
                if (source) {
                    const target = locate(vscode, root, to);
                    await vscode.workspace.fs.createDirectory(locate(vscode, root, dirname(to)));
                    await vscode.workspace.fs.writeFile(target, encoder.encode(source.getText()));
                    return;
                }
                await vscode.workspace.fs.copy(locate(vscode, root, from), locate(vscode, root, to), { overwrite: false });
                return;
            }
            // A tree: the file system of the editor has no copy of a folder, so the tree
            // is walked and every file is copied one by one.
            const walk = async (current, prefix) => {
                const entries = await vscode.workspace.fs.readDirectory(locate(vscode, root, current));
                for (const [name, type] of entries) {
                    const source = joinPath(current, name);
                    const relative = prefix ? `${prefix}/${name}` : name;
                    const info = describeType(type);
                    if (info.isDirectory) {
                        await walk(source, relative);
                        continue;
                    }
                    if (!info.isFile) {
                        continue;
                    }
                    const target = joinPath(to, relative);
                    await vscode.workspace.fs.createDirectory(locate(vscode, root, dirname(target)));
                    const buffer = await vscode.workspace.fs.readFile(locate(vscode, root, source));
                    await vscode.workspace.fs.writeFile(locate(vscode, root, target), buffer);
                }
            };
            await vscode.workspace.fs.createDirectory(locate(vscode, root, to));
            await walk(from, '');
        },
        spawn(spec, options = {}) {
            return runInTerminal(vscode, spec.commandLine, {
                suppressHistory: this.suppressHistory !== false,
                visibility: this.terminalVisibility ?? 'show',
                tempEnv: this.tempEnv ?? {},
                ...options,
            });
        },
    };
}

async function loadText(io, abs, rel, fileArg, maxBytes) {
    // **The link is followed, not refused.** A link inside the project is a part of the
    // project — the guard of the paths has already checked where it leads.
    const info = await statFollowed(io, abs);
    if (!info) {
        throw new Error(`Файл не найден: ${fileArg}`);
    }
    if (info.isSymbolicLink) {
        throw new Error(`Символическая ссылка не читается: ${rel}`);
    }
    if (!info.isFile) {
        throw new Error(`Не файл: ${fileArg}`);
    }
    if (info.size > maxBytes) {
        throw new Error(`Файл больше лимита ${formatBytes(maxBytes)}.`);
    }
    const buffer = await io.readFile(abs);
    if (!buffer) {
        throw new Error(`Файл не найден: ${fileArg}`);
    }
    if (buffer.subarray(0, 8192).includes(0)) {
        throw new Error(`Бинарный файл (${formatBytes(info.size)}); для изображений используйте view_image.`);
    }
    try {
        return utf8.decode(buffer);
    } catch {
        throw new Error(`Файл ${rel} не в UTF-8.`);
    }
}

async function listFiles(args, io, signal) {
    const dir = typeof args.path === 'string' && args.path.trim() ? args.path : '.';
    const depth = Math.min(6, Math.max(1, Number.isInteger(args.depth) ? args.depth : 2));
    const includeHidden = Boolean(args.include_hidden);
    const { abs, rel } = await resolveInside(io, dir);
    const info = await io.stat(abs);
    if (!info) {
        throw new Error(`Каталог не найден: ${dir}`);
    }
    if (!info.isDirectory) {
        throw new Error(`Не каталог: ${dir}`);
    }
    const lines = [];
    let truncated = false;
    const walk = async (current, prefix, level) => {
        if (truncated) {
            return;
        }
        ensure(signal);
        let entries;
        try {
            entries = await io.readdir(current);
        } catch {
            return;
        }
        entries.sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));
        for (const entry of entries) {
            if (!includeHidden && entry.name.startsWith('.') && entry.name !== '.github') {
                continue;
            }
            const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (lines.length >= LIST_LIMIT) {
                truncated = true;
                return;
            }
            if (entry.isDirectory) {
                const skip = NOISY_DIRS.test(entry.name);
                lines.push(`${relative}/${skip ? '  (пропущено)' : ''}`);
                if (!skip && level < depth) {
                    await walk(joinPath(current, entry.name), relative, level + 1);
                }
            } else if (entry.isFile) {
                const fileInfo = await io.stat(joinPath(current, entry.name));
                lines.push(`${relative}  (${formatBytes(fileInfo?.size ?? 0)})`);
            } else if (entry.isSymbolicLink) {
                // **The links of the root are the projects of the house.** The house keeps
                // its projects beside the workspace and links to them, and the listing has
                // to go into them — otherwise the panel shows a link and nothing else.
                //
                // The link is followed when it is directly under the root of the walk: a
                // link deeper may lead anywhere.
                if (!prefix) {
                    lines.push(`${relative}/`);
                    if (level < depth) {
                        await walk(joinPath(current, entry.name), relative, level + 1);
                    }
                    continue;
                }
                // **A link to a file is a file.** The guard of the paths has already checked
                // where the link leads, so a link inside the project is shown with the size
                // of its target — and the model reads it like any other file.
                const linked = await statFollowed(io, joinPath(current, entry.name));
                if (linked?.isFile) {
                    lines.push(`${relative}  (${formatBytes(linked.size)})`);
                    continue;
                }
                lines.push(`${relative}  (symlink)`);
            }
        }
    };
    await walk(abs, rel === '.' ? '' : rel, 1);
    const text = `${lines.join('\n') || '(пусто)'}${truncated ? `\n…список усечён (${LIST_LIMIT} записей)` : ''}`;
    return { output: text, summary: `${lines.length} записей` };
}

/**
 * The answer of the reading of a file, with the memory of it.
 *
 * The model reads the same file again and again: the context of the run grows, and the
 * model loses the thread of what it has already seen. So the editor keeps the memory of
 * the files it has read, and the second reading of a file is answered from the memory —
 * with the note that the file has not changed.
 *
 * The memory is the memory of the **run**: a new run reads the files again.
 *
 * @param {object} args
 * @param {object} io
 * @returns {Promise<{ output: string, summary: string }>}
 */
async function readFileTool(args, io) {
    const file = args.path;
    const { abs, rel } = await resolveInside(io, file, { allowRoot: false });
    // The memory of the file comes **first**: the file is in it — the preload put it
    // there — and the answer comes from the memory, without touching the disk.
    const remembered = io.readMemory?.get(rel);
    // **The live file comes first.** The remembered copy is used only while the file on
    // the disk (or the open editor buffer) is the same: a file edited by the user, by a
    // command or by another tool after the memory was filled must be read again.
    // **The link is followed, not refused.** A link inside the project is a part of the
    // project — the guard of the paths has already checked where it leads.
    const live = await statFollowed(io, abs).catch(() => null);
    const rememberedStamp = remembered?.content
        ? `${remembered.size}:${remembered.mtimeMs ?? 0}`
        : '';
    const liveStamp = live ? `${live.size}:${live.mtimeMs ?? 0}` : '';
    // The memory answers when the file is unchanged; a file that is gone from the disk
    // still answers from the preloaded copy (the memory of the run is the first source).
    const fresh = Boolean(remembered?.content) && (!live || rememberedStamp === liveStamp);
    const info = fresh
        ? { size: remembered.size, mtimeMs: remembered.mtimeMs ?? 0, isFile: true, isDirectory: false, isSymbolicLink: false }
        : live;
    if (!info) {
        throw new Error(`Файл не найден: ${file}`);
    }
    if (info.isSymbolicLink) {
        throw new Error(`Символическая ссылка не читается: ${rel}`);
    }
    if (!info.isFile) {
        throw new Error(`Не файл: ${file}`);
    }
    if (info.size > WRITE_LIMIT) {
        throw new Error(`Файл больше лимита ${formatBytes(WRITE_LIMIT)}.`);
    }
    // **The read memory of the run.** A second read of the same place of an unchanged
    // file is answered with a short note instead of repeating the text: it is already in
    // the history of the conversation. A write clears the memory, so the changed file is
    // read again. The copy is the remembered one while the file is unchanged, otherwise
    // the file is read from the disk.
    const stamp = `${info.size}:${info.mtimeMs ?? 0}`;
    const from = Math.max(1, Number.isInteger(args.start_line) ? args.start_line : 1);
    const hasRange = Number.isInteger(args.end_line);
    let buffer = null;
    if (fresh && remembered && remembered.size === info.size && remembered.content) {
        buffer = remembered.content;
    } else {
        buffer = await io.readFile(abs);
        if (!buffer) {
            throw new Error(`Файл не найден: ${file}`);
        }
    }
    if (buffer.subarray(0, 8192).includes(0)) {
        throw new Error(`Бинарный файл (${formatBytes(info.size)}); для изображений используйте view_image.`);
    }
    let text;
    try {
        text = utf8.decode(buffer);
    } catch {
        throw new Error(`Файл ${rel} не в UTF-8.`);
    }
    const lines = text.split(/\r?\n/);
    const total = lines.length;
    let to = Math.min(total, hasRange ? args.end_line : total);
    if (from > total) {
        throw new Error(`start_line ${from} больше числа строк (${total}).`);
    }
    // The key of the read carries the actual last line of the answer (a read without
    // `end_line` is cut by the size limit): two reads of the same place of the file are
    // the same read only when they cover the same lines.
    let selected = lines.slice(from - 1, to);
    let bytes = byteLength(selected.join('\n'));
    let truncated = false;
    while (bytes > READ_ANSWER_LIMIT && selected.length > 1) {
        selected = selected.slice(0, Math.max(1, Math.floor(selected.length * (READ_ANSWER_LIMIT / bytes) * 0.9)));
        bytes = byteLength(selected.join('\n'));
        truncated = true;
        to = from + selected.length - 1;
    }
    const readKey = `${rel}|${from}|${to}`;
    if (fresh && io.readSeen?.get(readKey) === stamp && remembered?.content) {
        return {
            output: `Файл ${rel} уже прочитан в этом разговоре и с тех пор не менялся. Его содержимое — выше в истории; читать его второй раз не нужно.`,
            summary: `уже прочитан ${rel}`,
        };
    }
    // The file goes into the memory — with its **content**, so the next reading of it is
    // answered from here, without the disk.
    io.readMemory?.set(rel, { size: info.size, mtimeMs: info.mtimeMs ?? 0, lines: total, content: buffer });
    const width = String(to).length;
    const numbered = selected.map((line, index) => `${String(from + index).padStart(width)}| ${line}`).join('\n');
    const header = `# ${rel} — строки ${from}-${to} из ${total}${truncated ? ' (усечено по размеру; запросите диапазон start_line/end_line)' : ''}`;
    io.readSeen?.set(readKey, stamp);
    return { output: `${header}\n${numbered}`, summary: `${file}: строки ${from}-${to}/${total}` };
}

/** A boolean argument of a tool: the model may send `"false"` as a string. */
function truthyArg(value, fallback = false) {
    if (value === undefined || value === null) {return fallback;}
    if (typeof value === 'boolean') {return value;}
    if (typeof value === 'number') {return value !== 0;}
    if (typeof value === 'string') {return !['', 'false', '0', 'no', 'off'].includes(value.trim().toLowerCase());}
    return Boolean(value);
}

async function searchFiles(args, io, signal) {
    const query = typeof args.query === 'string'
        ? args.query
        : (typeof args.pattern === 'string' ? args.pattern : (typeof args.q === 'string' ? args.q : ''));
    if (!query) {
        throw new Error('Пустой запрос поиска.');
    }
    const dir = typeof args.path === 'string' && args.path.trim() ? args.path : '.';
    const regex = truthyArg(args.regex);
    // `inContent: false` matches the paths of the files instead of their text — the
    // contract of the catalog of the 0.3.0.
    const inContent = !(args.inContent === false || args.inContent === 'false' || args.inContent === 0);
    const glob = typeof args.glob === 'string' ? args.glob.trim() : '';
    let matcher = null;
    if (regex) {
        try {
            matcher = new RegExp(query, 'i');
        } catch (error) {
            throw new Error(`Некорректное регулярное выражение: ${error.message}`);
        }
    }
    const needle = query.toLowerCase();
    const names = globMatcher(glob);
    const { abs, rel } = await resolveInside(io, dir);
    const results = [];
    let scanned = 0;
    let truncated = false;
    // Search inside one file when the path names a file, not a directory.
    const targetInfo = await statFollowed(io, abs).catch(() => null);
    const oneFile = Boolean(targetInfo && (targetInfo.isFile || targetInfo.isSymbolicLink));
    /**
     * Check one file: its name against the glob, then its text (or its path) against the query.
     * @param {string} full
     * @param {string} relative
     * @param {string} name
     * @returns {Promise<void>}
     */
    const lookAt = async (full, relative, name) => {
        if (truncated) {return;}
        if (!matchesGlob(names, relative, name)) {return;}
        scanned += 1;
        if (!inContent) {
            if (matchPath(query, regex, matcher, relative)) {
                results.push(relative);
                if (results.length >= SEARCH_LIMIT) {truncated = true;}
            }
            return;
        }
        let info = await statFollowed(io, full);
        if (!info && oneFile) {info = targetInfo;}
        if (!info?.isFile) {return;}
        // Bigger files are still read: a lockfile or a generated stylesheet is where the
        // answer often is. Only the truly huge ones are skipped.
        if (info.size > SEARCH_FILE_HARD_LIMIT) {return;}
        const buffer = await io.readFile(full);
        if (!buffer || buffer.subarray(0, 8192).includes(0)) {return;}
        let text;
        try {
            text = utf8.decode(buffer);
        } catch {
            return;
        }
        const lines = text.split(/\r?\n/);
        const multi = query.includes('\n');
        if (multi && !regex) {
            // A multiline query: the lines around the match are reported.
            const hay = text.toLowerCase();
            let at = hay.indexOf(needle);
            while (at !== -1 && results.length < SEARCH_LIMIT) {
                const line = text.slice(0, at).split(/\r?\n/).length;
                const snippet = query.split(/\r?\n/).join(' ⏎ ').slice(0, 240);
                results.push(`${relative}:${line}: ${snippet}`);
                at = hay.indexOf(needle, at + needle.length);
            }
            if (results.length >= SEARCH_LIMIT) {truncated = true;}
            return;
        }
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const hit = regex ? matcher.test(line) : line.toLowerCase().includes(needle);
            if (!hit) {
                continue;
            }
            results.push(`${relative}:${i + 1}: ${line.trim().slice(0, 240)}`);
            if (results.length >= SEARCH_LIMIT) {
                truncated = true;
                break;
            }
        }
    };
    if (oneFile) {
        await lookAt(abs, rel, basename(abs));
    } else {
        const rootPath = rel === '.' ? '' : rel;
        // The hidden folders of the tools are searched when the path itself names one of
        // them (the model asks for `.cursor` explicitly) — and skipped otherwise.
        const insideHidden = /(?:^|\/)(?:\.ai|\.agents?|\.claude|\.codex|\.cursor)(?:\/|$)/i.test(rootPath);
        const walk = async (current, prefix) => {
            if (truncated) {
                return;
            }
            ensure(signal);
            let entries;
            try {
                entries = await io.readdir(current);
            } catch {
                return;
            }
            for (const entry of entries) {
                if (truncated) {
                    return;
                }
                const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
                if (entry.isDirectory) {
                    if (NOISY_DIRS.test(entry.name) || FORBIDDEN_DIRS.test(entry.name)) {
                        continue;
                    }
                    if (SEARCH_NOISY_DIRS.test(entry.name) && !insideHidden) {
                        continue;
                    }
                    await walk(joinPath(current, entry.name), relative);
                    continue;
                }
                if (entry.isSymbolicLink && !prefix) {
                    // **The links of the root are the projects of the house.** The house keeps
                    // its projects beside the workspace and links to them, and the search has to
                    // reach them — otherwise the agent cannot find anything in the projects of
                    // the house. The link is followed only when it is directly under the root of
                    // the walk: a link deeper may lead anywhere. A link to a file is not
                    // followed: the listing of it fails and the walk goes on.
                    await walk(joinPath(current, entry.name), relative);
                    continue;
                }
                // **A link to a file is a file.** The guard of the paths has already checked
                // where the link leads, so a link inside the project is read like the file it
                // names — and a search that skipped it would say that the project is empty.
                if (entry.isSymbolicLink) {
                    const linked = await statFollowed(io, joinPath(current, entry.name));
                    if (!linked?.isFile || SEARCH_SKIP.test(entry.name)) {
                        continue;
                    }
                } else if (!entry.isFile || SEARCH_SKIP.test(entry.name)) {
                    continue;
                }
                await lookAt(joinPath(current, entry.name), relative, entry.name);
            }
        };
        await walk(abs, rootPath);
    }
    if (!results.length && !oneFile && !(scanned > 0)) {
        // The path of the search is not a directory: the model asked for a file that is not there.
        const info = await io.stat(abs).catch(() => null);
        if (!info) {
            throw new Error(`Путь поиска не найден: ${dir}`);
        }
    }
    const body = results.length
        ? `${results.join('\n')}${truncated ? `\n…результаты усечены (${SEARCH_LIMIT})` : ''}`
        : `Совпадений не найдено (просмотрено файлов: ${scanned}${scanned === 0 && glob ? `, фильтр ${glob} не подошёл ни одному файлу` : ''}).`;
    return { output: body, summary: `${results.length} совпадений` };
}

/**
 * The text of a file, if it is there and it is text.
 *
 * The write needs it: **провал записи должен сказать модели, что в файле**. Файл, который
 * не читается, — это пустой ответ: модели приходится читать файл снова, чтобы повторить
 * правку.
 *
 * @param {object} io the file system of the run
 * @param {string} abs the absolute path of the file
 * @returns {Promise<string>} the text of the file, or an empty string
 * @ai.hint io
 */
async function readQuiet(io, abs) {
    try {
        const buffer = await io.readFile(abs);
        if (!buffer || buffer.subarray(0, 8192).includes(0)) {
            return '';
        }
        return utf8.decode(buffer);
    } catch {
        // The file is not there, or it is not a text: an empty answer, not a failure.
        return '';
    }
}

/**
 * The state of the file for the context of the model.
 *
 * @param {string} rel the path of the file, in the project
 * @param {string} text the text of the file
 * @param {string} title the wording of the header
 * @param {{ anchor?: string }} [options] where the piece is cut
 * @returns {string}
 * @ai.hint pure
 */
function stateOf(rel, text, title, options = {}) {
    return stateBlock({
        path: rel,
        text,
        fragment: fragmentOf(text, options),
        title,
    });
}

/**
 * The first meaningful line of a fragment: the line the piece of a file is centred on.
 *
 * @param {string} value
 * @returns {string}
 */
function firstNeedleLine(value) {
    return String(value ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
}

/**
 * The state of a file around the place a fragment is meant for.
 *
 * When a replacement fails because the exact fragment is not in the file, the model needs
 * to see the lines **there** — the file may have changed, or the indentation may differ.
 * The head of the file is not that place, and the model would read the file again.
 *
 * @param {string} rel
 * @param {string} text
 * @param {string} needle the fragment the model wanted
 * @param {string} title
 * @param {number} [around]
 * @returns {string}
 */
function stateNear(rel, text, needle, title, around = 6) {
    const lines = String(text ?? '').split(/\r?\n/);
    const near = nearLineOf(text, needle);
    if (!near) {
        return stateOf(rel, text, title);
    }
    const at = near.line - 1;
    const count = Math.max(1, String(needle ?? '').split(/\r?\n/).length);
    return stateOf(rel, text, title, {
        from: Math.max(1, at + 1 - around),
        to: Math.min(lines.length, at + 1 + count + around),
    });
}

/**
 * The fragment of the file that is closest to a search text the model wanted to replace.
 *
 * The exact fragment may differ in one character or one line (a value, a quote, a comment
 * changed by an earlier edit). The model needs to see that place with the numbers of its
 * lines to repeat the edit with the exact text; the head of the file is not that place.
 *
 * @param {string} text the whole text of the file
 * @param {string} needle the search text of the model
 * @param {{ around?: number }} [options]
 * @returns {{ from: number, to: number, total: number, lines: string[], whole: boolean, cut: boolean }|null}
 */
function closestFragment(text, needle, { around = 4 } = {}) {
    const wanted = String(needle ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!wanted.length) {
        return null;
    }
    const lines = String(text ?? '').split(/\r?\n/);
    // The score of a line: the length of the longest common prefix and suffix of the line
    // and the wanted one (the middle may differ), and the count of the words they share.
    const scoreOf = (line, wantedLine) => {
        const a = line.trim();
        const b = wantedLine;
        if (!a || !b) {
            return 0;
        }
        if (a === b) {
            return 1000;
        }
        let prefix = 0;
        while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {prefix += 1;}
        let suffix = 0;
        while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {suffix += 1;}
        const wordsA = new Set(a.split(/\W+/).filter((word) => word.length > 1));
        const wordsB = new Set(b.split(/\W+/).filter((word) => word.length > 1));
        let shared = 0;
        for (const word of wordsA) {
            if (wordsB.has(word)) {
                shared += 1;
            }
        }
        return prefix + suffix + shared * 2;
    };
    let best = { start: 0, score: 0 };
    for (let start = 0; start + wanted.length <= lines.length; start += 1) {
        let total = 0;
        for (let offset = 0; offset < wanted.length; offset += 1) {
            total += scoreOf(lines[start + offset], wanted[offset]);
        }
        if (total > best.score) {
            best = { start, score: total };
        }
    }
    // A single line search: the best line, if it shares a meaningful part of the text.
    if (wanted.length === 1) {
        let lineBest = { start: 0, score: 0 };
        for (const [index, line] of lines.entries()) {
            const score = scoreOf(line, wanted[0]);
            if (score > lineBest.score) {
                lineBest = { start: index, score };
            }
        }
        if (lineBest.score > best.score) {
            best = lineBest;
        }
    }
    const needed = Math.max(3, wanted.join('').length * 0.35);
    if (best.score < needed) {
        return null;
    }
    const from = Math.max(1, best.start + 1 - around);
    const to = Math.min(lines.length, best.start + wanted.length + around);
    return {
        from,
        to,
        total: lines.length,
        lines: lines.slice(from - 1, to),
        whole: from === 1 && to === lines.length,
        cut: false,
    };
}

/**
 * How many times a fragment occurs in a text.
 *
 * @param {string} text
 * @param {string} needle
 * @returns {number}
 */
function countOf(text, needle) {
    let count = 0;
    for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + needle.length)) {
        count += 1;
    }
    return count;
}

/**
 * The line numbers (1-based) where a fragment starts.
 *
 * @param {string} text
 * @param {string} needle
 * @returns {number[]}
 */
function linesOfOccurrences(text, needle) {
    const lines = [];
    for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + needle.length)) {
        lines.push(text.slice(0, index).split(/\r?\n/).length);
    }
    return lines;
}

/**
 * A close line of the file for a fragment that was not found: the model sees what is there
 * instead of guessing why the search text does not match.
 *
 * @param {string} text
 * @param {string} needle
 * @returns {{ line: number, text: string }|null}
 */
function nearLineOf(text, needle) {
    const first = firstNeedleLine(needle);
    if (!first) {
        return null;
    }
    const lines = String(text ?? '').split(/\r?\n/);
    const exact = lines.findIndex((line) => line.trim() === first);
    if (exact >= 0) {
        return { line: exact + 1, text: lines[exact] };
    }
    const loose = lines.findIndex((line) => line.includes(first));
    if (loose >= 0) {
        return { line: loose + 1, text: lines[loose] };
    }
    // The closest line by the shared beginning: `const target = 2;` and `const target = 1;`
    // differ only in the value. A line that shares at least half of the text (and a few
    // characters) is the place the model meant.
    let best = -1;
    let bestShared = 0;
    for (const [index, line] of lines.entries()) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        let shared = 0;
        while (shared < first.length && shared < trimmed.length && first[shared] === trimmed[shared]) {
            shared += 1;
        }
        const enough = shared >= Math.max(6, Math.ceil(Math.min(first.length, trimmed.length) * 0.5));
        if (enough && shared > bestShared) {
            best = index;
            bestShared = shared;
        }
    }
    return best >= 0 ? { line: best + 1, text: lines[best] } : null;
}

async function writeFileTool(args, io) {
    if (typeof args.content !== 'string') {
        throw new Error('content должен быть строкой.');
    }
    if (byteLength(args.content) > WRITE_LIMIT) {
        throw new Error(`Содержимое больше лимита ${formatBytes(WRITE_LIMIT)}.`);
    }
    const { abs, rel } = await resolveInside(io, args.path, { forWrite: true, allowRoot: false });
    const existing = await io.stat(abs);
    if (existing?.isDirectory) {
        throw new Error(`По этому пути находится каталог: ${rel}`);
    }
    // **The check at the door.** A file that does not parse — a broken JSON, an unclosed
    // bracket, a string without an end, an `@use` of an ordinary CSS file — must not reach
    // the disk: the build fails on it later, and a turn of the agent is spent on it.
    if (args.force !== true) {
        const checked = checkCode(rel, args.content);
        if (checked.problems.length) {
            return {
                error: `Файл ${rel} не записан: в тексте ${checked.problems.length} проблем(ы) (${checked.kind}).\n${problemsText(checked.problems)}\nИсправь текст и запиши снова — или запиши с force=true, когда текст не должен разбираться.`,
                output: stateOf(rel, args.content, 'Текст, который не прошёл проверку'),
                summary: `! ${rel}`,
            };
        }
    }
    // **Что там.** Провал записи должен сказать модели, что в файле: иначе она читает
    // файл снова — а чтение она уже платила.
    const before = existing ? await readQuiet(io, abs) : '';
    if (existing && args.overwrite === false) {
        return {
            error: `Файл уже существует: ${rel} (overwrite=false).`,
            output: stateOf(rel, before, 'Файл как он есть'),
            summary: `! ${rel}`,
        };
    }
    try {
        await io.writeFile(abs, args.content);
    } catch (error) {
        return {
            error: `Файл не записан: ${error?.message ?? error}`,
            output: stateOf(rel, before, 'Файл как он есть'),
            summary: `! ${rel}`,
        };
    }
    const created = !existing;
    // The file changed: the memory of it is stale.
    io.readMemory?.delete(rel);
    forgetSeen(io, rel);
    // **Что стало.** Модель знает теперь, что в файле, — и правит дальше без чтения.
    return {
        output: `${created ? 'Создан' : 'Перезаписан'} ${rel} (${formatBytes(byteLength(args.content))}).\n\n`
            + stateOf(rel, args.content, 'Файл как он есть теперь'),
        summary: `${created ? '+' : '~'} ${rel}`,
        changes: [{ op: created ? 'create' : 'overwrite', path: rel }],
        // **The difference of the file.** It is for the panel, not for the model: the
        // answer of the tool goes to the model as `output`, and the frame of the result
        // takes only the output, the summary and the changes — so the difference costs the
        // model nothing.
        diff: buildPatch({ path: rel, op: created ? 'create' : 'overwrite', before, after: args.content }),
    };
}

async function replaceInFile(args, io) {
    if (typeof args.search !== 'string' || !args.search) {
        throw new Error('search должен быть непустой строкой.');
    }
    if (typeof args.replacement !== 'string') {
        throw new Error('replacement должен быть строкой.');
    }
    const { abs, rel } = await resolveInside(io, args.path, { forWrite: true, allowRoot: false });
    const text = await loadText(io, abs, rel, args.path, WRITE_LIMIT);
    let search = args.search;
    let replacement = args.replacement;
    let count = countOf(text, search);
    if (count === 0) {
        // **The line endings and the indentation are the most common reasons of a miss.**
        // The editor reads the text as it is on the disk; the model may write the search
        // with other line endings, or with the wrong leading whitespace of the copied
        // lines. The exact text stays the first choice; the match that differs only in
        // those details is used when it is unambiguous, and the file keeps its endings.
        const eol = text.includes('\r\n') ? '\r\n' : '\n';
        const normalized = text.replaceAll('\r\n', '\n');
        const asked = search.replaceAll('\r\n', '\n');
        const notFound = () => {
            const normalizedCount = countOf(normalized, asked);
            const near = nearLineOf(text, asked);
            const hint = near ? ` Близкая строка ${near.line}: ${near.text.trim().slice(0, 200)}` : '';
            // The place closest to the wanted text: the model sees the actual lines with
            // their numbers and repeats the edit with the exact text.
            const piece = closestFragment(text, asked);
            return {
                error: normalizedCount > 0
                    ? `Фрагмент не найден из-за различий переводов строк (CRLF/LF); прочитайте файл заново и используйте точный текст.${hint}`
                    : `Фрагмент search не найден в файле; прочитайте файл и укажите точный уникальный текст.${hint}`,
                output: piece
                    ? stateBlock({ path: rel, text, fragment: piece, title: 'Файл как он есть' })
                    : stateNear(rel, text, asked, 'Файл как он есть'),
                summary: `! ${rel}`,
            };
        };
        const candidates = [];
        const tried = new Set([search]);
        const add = (needle, next) => {
            if (!needle || tried.has(needle)) {
                return;
            }
            tried.add(needle);
            const found = countOf(text, needle);
            if (found > 0) {
                candidates.push({ needle, next, found });
            }
        };
        // The same text with the line endings of the file.
        if (eol === '\r\n' && !asked.includes('\r\n') && asked.includes('\n')) {
            add(asked.replaceAll('\n', '\r\n'), replacement.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'));
        }
        if (eol === '\n' && asked.includes('\r\n')) {
            add(asked, replacement.replaceAll('\r\n', '\n'));
        }
        // The lines with the indentation lost or changed: the search is compared line by
        // line with the lines of the file without their leading whitespace. The found
        // lines of the file are used as they are, and the replacement is aligned to the
        // indentation of the first found line.
        const searchLines = asked.split('\n').map((line) => line.trim());
        const fileLines = text.split(/\r?\n/);
        const hits = [];
        if (searchLines.some(Boolean)) {
            for (let start = 0; start + searchLines.length <= fileLines.length; start += 1) {
                let fits = true;
                for (let offset = 0; offset < searchLines.length; offset += 1) {
                    if (fileLines[start + offset].trim() !== searchLines[offset]) {
                        fits = false;
                        break;
                    }
                }
                if (fits) {
                    hits.push(start);
                }
            }
        }
        if (hits.length) {
            const firstHit = hits[0];
            const actual = fileLines.slice(firstHit, firstHit + searchLines.length).join(eol);
            const fileIndent = /^[ \t]*/.exec(fileLines[firstHit])?.[0] ?? '';
            const baseIndent = /^[ \t]*/.exec(asked.split('\n')[0] ?? '')?.[0] ?? '';
            const aligned = replacement.split(/\r?\n/).map((line) => {
                if (!line.trim()) {
                    return '';
                }
                if (baseIndent && line.startsWith(baseIndent)) {
                    return `${fileIndent}${line.slice(baseIndent.length)}`;
                }
                return `${fileIndent}${line.replace(/^[ \t]*/, '')}`;
            }).join(eol);
            add(actual, aligned);
        }
        if (!candidates.length) {
            return notFound();
        }
        // A single meaning of the text: the exact text was not found, and one of the
        // equivalent forms is. Ambiguous equivalents are not guessed.
        const first = candidates[0];
        if (!candidates.every((item) => item.needle === first.needle && item.found === first.found)) {
            return notFound();
        }
        search = first.needle;
        replacement = first.next;
        count = first.found;
    }
    if (count > 1 && !args.all) {
        const places = linesOfOccurrences(text, search).slice(0, 8);
        const where = places.length ? ` (строки ${places.join(', ')})` : '';
        // The piece around the first occurrence: the model sees the context to narrow it.
        const around = Math.max(2, search.split(/\r?\n/).length);
        const firstLine = Math.max(1, (places[0] ?? 1) - around);
        const lastLine = Math.min(text.split(/\r?\n/).length, (places[0] ?? 1) + search.split(/\r?\n/).length + around);
        return {
            error: `Фрагмент встречается ${count} раз(а)${where}; уточните контекст или укажите all=true.`,
            output: stateOf(rel, text, 'Файл как он есть', { from: firstLine, to: lastLine }),
            summary: `! ${rel}`,
        };
    }
    const updated = args.all ? text.split(search).join(replacement) : text.replace(search, () => replacement);
    if (byteLength(updated) > WRITE_LIMIT) {
        throw new Error(`Содержимое больше лимита ${formatBytes(WRITE_LIMIT)}.`);
    }
    await io.writeFile(abs, updated);
    // The file changed: the memory of it is stale.
    io.readMemory?.delete(rel);
    forgetSeen(io, rel);
    // **Что стало.** Кусок — вокруг изменённого места: модель видит правку и её
    // окружение, и правит дальше без чтения.
    const anchor = firstNeedleLine(replacement) || search.split(/\r?\n/)[0] || '';
    return {
        output: `Изменён ${rel}: замен ${args.all ? count : 1}.\n\n`
            + stateOf(rel, updated, 'Файл как он есть теперь', { anchor }),
        summary: `~ ${rel}`,
        changes: [{ op: 'edit', path: rel }],
        // The difference of the file: for the panel, not for the model.
        diff: buildPatch({ path: rel, op: 'edit', before: text, after: updated }),
    };
}

/**
 * Copy a file or a tree of the workspace.
 *
 * The destination is inside the workspace, and it may not be the source itself: a tree
 * copied into itself would never end.
 *
 * @param {object} args
 * @param {object} io
 * @returns {Promise<{ output: string, summary: string, changes: object[] }>}
 */
async function copyPath(args, io) {
    const source = typeof args.source === 'string' ? args.source : '';
    const destination = typeof args.destination === 'string' ? args.destination : '';
    if (!source.trim() || !destination.trim()) {
        throw new Error('Укажите source и destination.');
    }
    const from = await resolveInside(io, source, { allowRoot: false });
    const to = await resolveInside(io, destination, { forWrite: true, allowRoot: false });
    if (isInside(from.abs, to.abs) || isInside(to.abs, from.abs)) {
        throw new Error('Копирование папки в саму себя запрещено.');
    }
    // **The link is followed, not refused**: the copy takes the bytes of the target.
    const info = await statFollowed(io, from.abs);
    if (!info) {
        throw new Error(`Файл не найден: ${source}`);
    }
    if (info.isSymbolicLink) {
        throw new Error(`Символическая ссылка не копируется: ${from.rel}`);
    }
    const existing = await io.stat(to.abs);
    if (existing) {
        throw new Error(`Путь уже существует: ${to.rel}`);
    }
    await io.copy(from.abs, to.abs, { isDirectory: Boolean(info.isDirectory) });
    // A file that was copied is a new file: the panel shows what appeared in it. A tree
    // has no text of its own, and the difference of a tree is not a difference of lines.
    const copied = info.isDirectory ? '' : await readQuiet(io, from.abs);
    // The destination is a new file of the conversation: it has not been read yet.
    io.readMemory?.delete(to.rel);
    forgetSeen(io, to.rel);
    return {
        output: `Скопировано ${from.rel} → ${to.rel}.`,
        summary: `⧉ ${to.rel}`,
        changes: [{ op: 'create', path: to.rel }],
        diff: info.isDirectory ? null : buildPatch({ path: to.rel, op: 'create', before: '', after: copied }),
    };
}

/**
 * Forget the read places of one file in the memory of the run: the file changed.
 *
 * @param {object} io
 * @param {string} rel
 * @returns {void}
 */
function forgetSeen(io, rel) {
    const map = io.readSeen;
    if (!map || typeof map.delete !== 'function') {
        return;
    }
    const prefix = `${rel}|`;
    for (const key of map.keys()) {
        if (key === rel || key.startsWith(prefix)) {
            map.delete(key);
        }
    }
}

async function deleteFileTool(args, io) {
    const { abs, rel } = await resolveInside(io, args.path, { forWrite: true, allowRoot: false });
    const info = await io.stat(abs);
    if (!info) {
        throw new Error(`Файл не найден: ${args.path}`);
    }
    if (info.isSymbolicLink) {
        throw new Error(`Путь через символическую ссылку выходит за рабочий каталог: ${rel}`);
    }
    if (!info.isFile) {
        throw new Error('Удалять можно только файлы (не каталоги).');
    }
    // The text of the file before it is gone: the panel shows what was removed.
    const before = await readQuiet(io, abs);
    await io.deleteFile(abs);
    io.readMemory?.delete(rel);
    forgetSeen(io, rel);
    return {
        output: `Удалён ${rel}.`,
        summary: `- ${rel}`,
        changes: [{ op: 'delete', path: rel }],
        diff: buildPatch({ path: rel, op: 'delete', before, after: '' }),
    };
}

/**
 * The machine a command runs on, when it is not the machine of the window.
 *
 * `server` — the machine of the server of the agent (`vext.agent.host`); when the server
 * is on this machine, the command runs here. `remote` — the SSH host the model named.
 *
 * @param {object} args
 * @param {object} io
 * @returns {{ destination: string, port: string }|null} `null` — the machine of the window
 */
function otherMachine(args, io) {
    const target = String(args?.target ?? 'auto').trim().toLowerCase() || 'auto';
    if (!TARGETS.includes(target)) {
        throw new Error(`target: ${TARGETS.join(' | ')}`);
    }
    if (target === 'auto' || target === 'host') {
        return null;
    }
    if (target === 'server') {
        const raw = io?.serverHost ?? '';
        return isLocalMachine(raw) ? null : sshDestination(raw);
    }
    const parsed = sshDestination(args?.host);
    if (!parsed) {
        throw new Error('Для target=remote укажите host: user@host, host:port или алиас ~/.ssh/config.');
    }
    return parsed;
}

async function runCommandTool(args, io, signal) {
    if (typeof args.command !== 'string' || !args.command.trim()) {
        throw new Error('Пустая команда.');
    }
    const timeoutMs = commandTimeout(args);
    const machine = otherMachine(args, io);
    if (machine) {
        // Another machine: the command goes through the `ssh` of this one, in the shell
        // of the login of that machine. The directory is a path of that machine.
        const line = sshLine({
            ...machine,
            remote: remoteCommandLine(args.command, args.cwd),
            shell: io.shell ?? 'powershell',
        });
        const result = await io.spawn({ commandLine: line }, { cwd: io.root, timeoutMs, signal });
        if (signal?.aborted) {
            throw abortError();
        }
        const report = commandReport(result, timeoutMs);
        return { output: `machine: ${machine.destination}\n${report.output}`, summary: `${machine.destination}: ${report.summary}` };
    }
    const cwd = args.cwd ? (await resolveInside(io, args.cwd)).abs : io.root;
    // The shell is named: the model writes the commands of the shell it knows, and the
    // terminal of the editor has its own default. Without the name the command went to
    // the terminal as it was written, and the model read file after file after the
    // errors of the shell.
    const shell = chosenShell(args.shell) ?? io.shell ?? 'powershell';
    const result = await io.spawn({ commandLine: commandLine(args.command, shell) }, { cwd, timeoutMs, signal });
    if (signal?.aborted) {
        throw abortError();
    }
    return commandReport(result, timeoutMs);
}

async function runScriptTool(args, io, signal) {
    if (typeof args.path !== 'string' || !args.path.trim()) {
        throw new Error('Укажите путь к скрипту.');
    }
    const { abs } = await resolveInside(io, args.path, { allowRoot: false });
    const info = await io.stat(abs);
    if (!info?.isFile) {
        throw new Error(`Файл не найден: ${args.path}`);
    }
    if (otherMachine(args, io)) {
        // The script is a file of this machine, and that machine does not have it.
        throw new Error('Скрипт лежит на этой машине, и на другой его нет: запустите его здесь (target=host) или передайте его текст командой run_command с target=remote.');
    }
    const cwd = args.cwd ? (await resolveInside(io, args.cwd)).abs : io.root;
    const timeoutMs = commandTimeout(args);
    const result = await io.spawn({
        commandLine: scriptLine(abs, chosenShell(args.shell), Array.isArray(args.args) ? args.args : []),
    }, { cwd, timeoutMs, signal });
    if (signal?.aborted) {
        throw abortError();
    }
    return commandReport(result, timeoutMs);
}

const TOOLS = {
    list_files: listFiles,
    read_file: readFileTool,
    search_files: searchFiles,
    write_file: writeFileTool,
    replace_in_file: replaceInFile,
    delete_file: deleteFileTool,
    copy_path: copyPath,
    run_command: runCommandTool,
    run_script: runScriptTool,
};

/**
 * The name of a tool of the catalog: the old name goes to the new one.
 *
 * The monolith of the version 0.2 asks for `replace_text`, and the catalog of the 0.3.0
 * has `replace_in_file`. The server maps the name itself (`TOOL_ALIASES`), and the editor
 * does the same — so there is one implementation of the tool and one name in the catalog
 * of the editor.
 */
function resolveToolName(name) {
    const key = String(name ?? '').trim();
    return TOOL_ALIASES[key] ?? key;
}

/**
 * The names of the tools the editor can run.
 *
 * The catalog of the editor (`CLIENT_TOOLS`) and this list must be the same: the server
 * of the bus publishes the catalog, and the server calls the tools of it.
 *
 * @returns {string[]}
 * @exports
 */
export function toolNames() {
    return Object.keys(TOOLS);
}

export async function executeProcessing(frame, io, signal) {
    ensure(signal);
    if (!io?.root || typeof io.root !== 'string' || !io.root.trim()) {
        return { error: 'нет папки workspace' };
    }
    const asked = frame?.name;
    if (typeof asked !== 'string' || !PROCESSABLE.includes(asked)) {
        return { error: `Инструмент недоступен для захвата: ${asked}.` };
    }
    // The old name goes to the name of the catalog: one tool, one implementation.
    const name = resolveToolName(asked);
    const args = frame?.args && typeof frame.args === 'object' && !Array.isArray(frame.args) ? frame.args : {};
    const tool = TOOLS[name];
    if (!tool) {
        return { error: `Инструмент недоступен для захвата: ${asked}.` };
    }
    try {
        return await tool(args, io, signal);
    } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) {
            throw error?.name === 'AbortError' ? error : abortError();
        }
        return { error: error?.message || String(error) };
    }
}
