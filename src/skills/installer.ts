//! use only TS types
import type * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { readdir, readFile } from "fs/promises";

import vscodePromise from "../imports/api.ts";
import { withMachinePath } from "../fs/machine-path.ts";

/**
 * The CLI of the family of the agents: `skills`.
 *
 * It knows the sources of the packs (a repository of GitHub, a package of npm, a folder of
 * the disk), it writes the lock file of the project, and it puts the packs into the folders
 * of the agents. The house does not reimplement it: the house **calls** it.
 */
export const SKILLS_CLI = "skills";

/**
 * The layouts of the packs, and the agent whose folders they are.
 *
 * The CLI installs into the folders of the agent, and every agent has its own folder. The
 * house reads three of them — and the table is the map between the layout and the agent
 * whose name the CLI wants.
 */
export const SKILL_LAYOUTS = [
    {
        id: "agents",
        label: ".agents/skills (the house, OpenCode, Codex, Cursor)",
        project: "opencode",
        home: "codex",
        projectPath: ".agents/skills",
        homePath: "~/.agents/skills",
    },
    {
        id: "openclaw",
        label: "skills/ (OpenClaw)",
        project: "openclaw",
        home: "openclaw",
        projectPath: "skills",
        homePath: "~/.openclaw/skills",
    },
    {
        id: "claude",
        label: ".claude/skills (Claude Code)",
        project: "claude-code",
        home: "claude-code",
        projectPath: ".claude/skills",
        homePath: "~/.claude/skills",
    },
] as const;

/**
 * The packs of a folder: the name of every pack and the path of its file.
 *
 * The folder is read **asynchronously**: the editor is one thread, and a folder of packs
 * may hold a hundred of them.
 */
export async function packsOf(dir: string): Promise<Array<{ name: string; path: string; description: string }>> {
    const out: Array<{ name: string; path: string; description: string }> = [];
    let entries: fs.Dirent[] = [];
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return out;
    }
    for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) { continue; }
        const file = path.join(dir, entry.name, "SKILL.md");
        let text = "";
        try {
            text = (await readFile(file, "utf8")).slice(0, 4096);
        } catch {
            continue;
        }
        const description = /^\s*description:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "";
        out.push({ name: entry.name, path: file, description });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The folders of the packs of the project and of the home.
 */
export function skillFolders(root: string): Array<{ dir: string; kind: string }> {
    const home = os.homedir();
    return [
        { dir: path.join(root, ".agents", "skills"), kind: "project" },
        { dir: path.join(root, "skills"), kind: "project" },
        { dir: path.join(root, ".claude", "skills"), kind: "project" },
        { dir: path.join(home, ".agents", "skills"), kind: "home" },
        { dir: path.join(home, ".openclaw", "skills"), kind: "home" },
        { dir: path.join(home, ".claude", "skills"), kind: "home" },
    ];
}

/**
 * The packs of the project and of the home, with the folder they live in.
 */
export async function installedSkills(root: string): Promise<Array<{ name: string; kind: string; dir: string; description: string }>> {
    const out: Array<{ name: string; kind: string; dir: string; description: string }> = [];
    const seen = new Set<string>();
    for (const folder of skillFolders(root)) {
        for (const pack of await packsOf(folder.dir)) {
            if (seen.has(pack.name)) { continue; }
            seen.add(pack.name);
            out.push({ ...pack, kind: folder.kind, dir: folder.dir });
        }
    }
    return out;
}

/**
 * Quote the arguments of a command for the shell of Windows.
 *
 * The shims of npm (`npx.cmd`) are started through the shell, and the shell of Windows
 * cuts the line at the first space that is not quoted. The argument with a space in it —
 * the path of a folder of the disk, most of the time — has to be whole.
 */
function windowsQuote(value: string): string {
    const text = String(value ?? "");
    if (!/[\s"]/.test(text)) { return text; }
    return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Install the packs of a source: a repository of GitHub, a package of npm, or a folder of
 * the disk.
 *
 * The CLI of the family does the work: it clones, it discovers the packs, it writes the
 * lock file of the project and it puts the packs where the agent wants them.
 *
 * The packs are **copied**, and not linked: the house reads the packs as the files of a
 * folder, and a link is not a folder for the reader of a directory.
 */
export async function installSkills(root: string, options: {
    source: string;
    skills?: string[];
    layout: typeof SKILL_LAYOUTS[number];
    global?: boolean;
}): Promise<{ ok: boolean; text: string }> {
    const { execFile } = await import("child_process");
    const scope = options.global ? ["--global"] : [];
    const agent = options.global ? options.layout.home : options.layout.project;
    const wanted = options.skills?.length ? options.skills : ["*"];
    const args = [
        "-y",
        SKILLS_CLI,
        "add",
        options.source,
        "--skill",
        wanted.join(","),
        "--agent",
        agent,
        "--copy",
        "--yes",
        ...scope,
    ];
    const windows = process.platform === "win32";
    // The PATH of the machine is asked for in the background: the editor is one thread,
    // and it must not wait for the machine.
    const env = { ...(await withMachinePath()) };
    return await new Promise((resolve) => {
        const child = execFile(
            "npx",
            windows ? args.map(windowsQuote) : args,
            {
                cwd: root,
                env,
                shell: windows,
                windowsHide: true,
            },
            (error, stdout, stderr) => {
                const out = `${String(stdout ?? "")}\n${String(stderr ?? "")}`.trim();
                if (error) {
                    resolve({ ok: false, text: `The installation failed: ${error.message}\n${out}` });
                    return;
                }
                resolve({ ok: true, text: out || "The packs are installed." });
            }
        );
        child.on('error', (error) => {
            resolve({ ok: false, text: `The installation failed: ${error.message}` });
        });
    });
}

/**
 * Install the packs of a source into the project or into the home.
 */
export async function installSkillsCommand(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    const folders = vscodeAPI?.workspace?.workspaceFolders ?? [];
    if (!folders.length) {
        vscodeAPI?.window?.showWarningMessage?.("Skills: open a folder first — the packs go into the project.");
        return;
    }
    const root = folders[0].uri.fsPath;

    const source = await vscodeAPI?.window?.showInputBox?.({
        prompt: "The source of the packs",
        placeHolder: "WordPress/agent-skills, @scope/package, or a folder of the disk",
        validateInput: (value: string) => (String(value ?? "").trim() ? undefined : "The source is needed."),
    });
    if (!source) { return; }

    const layout = await vscodeAPI?.window?.showQuickPick?.(
        SKILL_LAYOUTS.map((item) => ({ label: item.label, item })),
        { placeHolder: "Where do the packs go?" }
    );
    if (!layout) { return; }

    const scope = await vscodeAPI?.window?.showQuickPick?.(
        [
            { label: "The project", description: layout.item.projectPath, global: false },
            { label: "The home", description: layout.item.homePath, global: true },
        ],
        { placeHolder: "The project or the home?" }
    );
    if (!scope) { return; }

    const names = await vscodeAPI?.window?.showInputBox?.({
        prompt: "The packs to install (empty = all of them, a name or a pattern like wp-*)",
        placeHolder: "wp-plugin-development, wp-block-development",
    });
    if (names === undefined) { return; }
    const wanted = String(names ?? "")
        .split(/[,\s]+/)
        .map((item) => item.trim())
        .filter(Boolean);

    const answer = await vscodeAPI?.window?.showInformationMessage?.(
        `Installing the packs of ${source} (${wanted.length ? wanted.join(", ") : "all"}) into ${scope.global ? layout.item.homePath : layout.item.projectPath}…`,
        { modal: true },
        "Install"
    );
    if (answer !== "Install") { return; }

    const result = await installSkills(root, {
        source: String(source).trim(),
        skills: wanted,
        layout: layout.item,
        global: scope.global,
    });
    if (result.ok) {
        vscodeAPI?.window?.showInformationMessage?.(`The packs of ${source} are installed.`);
    } else {
        vscodeAPI?.window?.showErrorMessage?.(result.text);
    }
}

/**
 * Show the packs of the project and of the home.
 */
export async function listSkills(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    const folders = vscodeAPI?.workspace?.workspaceFolders ?? [];
    const root = folders.length ? folders[0].uri.fsPath : process.cwd();
    const packs = await installedSkills(root);
    if (!packs.length) {
        vscodeAPI?.window?.showInformationMessage?.("There are no skill packs here yet.");
        return;
    }
    const lines = packs.map((pack) => `- ${pack.name} (${pack.kind}): ${pack.description || "no description"}`);
    vscodeAPI?.window?.showInformationMessage?.(lines.join("\n"));
}

/**
 * The commands of the packs of the skills.
 */
export async function skills(context: vscode.ExtensionContext): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    context?.subscriptions?.push?.(
        vscodeAPI?.commands?.registerCommand?.("vext.skills.install", () => installSkillsCommand()),
        vscodeAPI?.commands?.registerCommand?.("vext.skills.list", () => listSkills())
    );
}
