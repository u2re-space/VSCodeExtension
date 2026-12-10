//! use only TS types
import type * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";

import vscodePromise from "../imports/api.ts";
import { readTempDir, tempEnv } from "../fs/ramdisk.ts";
import { serveHome } from "../agent/endpoint.mjs";

/**
 * The official WordPress agent-skills.
 *
 * The house reads the packs of a project from `.agents/skills/<name>/SKILL.md` — and the
 * official packs of WordPress land exactly there, together with the copies for the other
 * agents of the family (`.codex`, `.github`, `.claude`, `.cursor`).
 */
export const WORDPRESS_SKILLS_REPO = "https://github.com/WordPress/agent-skills.git";

/** The targets of the installer of the official packs, and the folders they write. */
export const SKILL_TARGETS = "codex,vscode,claude,cursor,antigravity";

/** The skills the official repository carries. */
export const WORDPRESS_SKILLS = [
    "wordpress-router",
    "wp-project-triage",
    "wp-block-development",
    "wp-block-themes",
    "wp-plugin-development",
    "wp-rest-api",
    "wp-interactivity-api",
    "wp-abilities-api",
    "wp-ability-development",
    "wp-abilities-audit",
    "wp-abilities-verify",
    "wp-wpcli-and-ops",
    "wp-performance",
    "wp-phpstan",
    "wp-playground",
    "wpds",
    "wp-plugin-directory-guidelines",
    "wp-patterns",
    "wp-env",
    "blueprint",
];

/**
 * The home of the server of the agent: the folder that holds `mcp.json`.
 *
 * The home of the package is `AI_SERVE_HOME` or `~/.ai-serve`.
 */
export function agentHome(env: Record<string, string | undefined> = process.env): string {
    return serveHome(env, os.homedir());
}

/**
 * Read the list of the external MCP servers of the house.
 *
 * The file is `~/.ai-serve/mcp.json` and it holds `{ "servers": [ ... ] }`. A file that is
 * not there is an empty list, and a file that is broken is a broken file: the caller has to
 * know the difference.
 */
export function readMcpServers(file: string): { servers: any[]; broken: boolean } {
    let raw = "";
    try {
        raw = fs.readFileSync(file, "utf8");
    } catch {
        return { servers: [], broken: false };
    }
    try {
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
        const list = Array.isArray(parsed) ? parsed : parsed?.servers;
        if (!Array.isArray(list)) { return { servers: [], broken: true }; }
        return { servers: list, broken: false };
    } catch {
        return { servers: [], broken: true };
    }
}

/**
 * Write the list of the external MCP servers of the house.
 *
 * The file keeps everything it holds: only the list of the servers changes, and a server
 * with the same name is replaced instead of added twice.
 */
export function writeMcpServers(file: string, servers: any[]): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const merged = [...servers];
    fs.writeFileSync(file, `${JSON.stringify({ servers: merged }, null, 2)}\n`, "utf8");
}

/**
 * Add a server of MCP to the list, or replace the one with the same name.
 */
export function upsertMcpServer(servers: any[], entry: { name: string }): any[] {
    const index = servers.findIndex((item) => item && typeof item === "object" && item.name === entry.name);
    if (index >= 0) {
        const next = [...servers];
        next[index] = entry;
        return next;
    }
    return [...servers, entry];
}

/**
 * The commands that install the official packs into a project.
 *
 * The sequence is the one of the official repository: the packs are built from the sources
 * and installed into the folders of the agents. The `antigravity` target writes
 * `.agents/skills` — the folder the house of the agent reads.
 *
 * The commands run in a terminal on purpose: the clone reaches the network, and the user
 * has to see what it brought.
 */
export function skillInstallCommands(projectDir: string, cloneDir: string, skills?: string[]): string[] {
    const quotedProject = quoteShell(projectDir);
    const quotedClone = quoteShell(cloneDir);
    const list = Array.isArray(skills) && skills.length ? skills.join(",") : "";
    const commands = [
        `git clone --depth 1 ${WORDPRESS_SKILLS_REPO} ${quotedClone}`,
        `cd ${quotedClone}`,
        `node shared/scripts/skillpack-build.mjs --clean --targets=${SKILL_TARGETS}`,
    ];
    if (list) {
        commands.push(
            `node shared/scripts/skillpack-install.mjs --dest=${quotedProject} --targets=${SKILL_TARGETS} --skills=${list} --mode=merge`
        );
    } else {
        commands.push(
            `node shared/scripts/skillpack-install.mjs --dest=${quotedProject} --targets=${SKILL_TARGETS} --mode=merge`
        );
    }
    return commands;
}

/**
 * Quote a path for the shell of the terminal.
 *
 * The path of a project may hold a space (`C:\Program Files\...`), and the shell cuts the
 * line at the first space that is not quoted.
 */
export function quoteShell(value: string): string {
    const text = String(value ?? "");
    if (process.platform === "win32") {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The temp of the house for the clone of the official packs.
 *
 * The clone is a temporary thing, and it belongs to the RAM disk of the machine.
 */
export function cloneDir(get: (key: string) => unknown): string {
    const temp = readTempDir(get);
    const root = temp || os.tmpdir();
    return path.join(root, "vext", "wordpress-agent-skills");
}

/**
 * Install the official WordPress agent-skills into the project of the workspace.
 */
export async function installWordPressSkills(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    const folders = vscodeAPI?.workspace?.workspaceFolders ?? [];
    if (!folders.length) {
        vscodeAPI?.window?.showWarningMessage?.("WordPress: open a folder first — the packs go into the project.");
        return;
    }
    const folder = folders[0];
    const projectDir = folder.uri.fsPath;

    const picked = await vscodeAPI?.window?.showQuickPick?.(
        [
            { label: "All the official skills", description: "Every pack of the official repository", skills: [] as string[] },
            { label: "wp-plugin-development", description: "The architecture of a plugin", skills: ["wp-plugin-development"] },
            { label: "wp-block-development", description: "The blocks: block.json, the render, the deprecations", skills: ["wp-block-development"] },
            { label: "wp-block-themes", description: "The block themes: theme.json, the templates, the patterns", skills: ["wp-block-themes"] },
            { label: "wp-project-triage", description: "The detection of the kind of the project", skills: ["wp-project-triage"] },
            { label: "wp-playground", description: "The Playground: the site in the browser", skills: ["wp-playground"] },
            { label: "wp-wpcli-and-ops", description: "WP-CLI and the operations of the site", skills: ["wp-wpcli-and-ops"] },
        ],
        { placeHolder: "Which WordPress skills to install?" }
    );
    if (!picked) { return; }

    const get = (key: string) => vscodeAPI?.workspace?.getConfiguration?.()?.get?.(key);
    const dir = cloneDir(get);
    const commands = skillInstallCommands(projectDir, dir, picked.skills);

    const terminal = vscodeAPI?.window?.createTerminal?.({
        name: "WordPress skills",
        cwd: projectDir,
        env: tempEnv(readTempDir(get)),
    });
    terminal?.show?.();
    for (const command of commands) {
        terminal?.sendText?.(command);
    }
    vscodeAPI?.window?.showInformationMessage?.(
        `WordPress: the official skills go into ${projectDir} — .agents/skills, .claude/skills, .cursor/skills, .codex/skills, .github/skills.`
    );
}

/**
 * The server of MCP of a live WordPress.
 *
 * Three shapes:
 *
 * - the Playground — a WordPress in the browser, nothing to install;
 * - **Easy MCP AI over HTTP** — the plugin runs the MCP server inside the site and the
 *   house talks to it straight, with the token in the header;
 * - the proxy of Automattic — the same proxy for the remote site and for the site on the
 *   machine, against the official adapter.
 */
export function wordpressMcpServer(
    scenario: "playground" | "easy" | "remote" | "local",
    options: { url?: string; username?: string; password?: string; jwt?: string; oauth?: boolean } = {}
): { name: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; token?: string } {
    if (scenario === "playground") {
        const args = ["-y", "@wp-playground/mcp"];
        if (options.url) { args.push(`--url=${options.url}`); }
        return { name: "wordpress-playground", command: "npx", args };
    }
    if (scenario === "easy") {
        // The Easy MCP AI plugin runs the MCP server inside the site:
        // `/wp-json/easy-mcp-ai/v1/mcp`. The house talks to it straight — the transport
        // of the house speaks the Streamable HTTP and sends the token in the header.
        const url = String(options.url ?? "").trim()
            || 'http://localhost:8080/wp-json/easy-mcp-ai/v1/mcp';
        const entry: { name: string; url: string; token?: string } = { name: "wordpress", url };
        if (options.password) { entry.token = String(options.password); }
        return entry;
    }
    const env: Record<string, string> = {};
    const url = String(options.url ?? "").trim();
    if (url) { env.WP_API_URL = url; }
    if (options.jwt) {
        env.JWT_TOKEN = options.jwt;
        env.OAUTH_ENABLED = "false";
    } else if (options.username && options.password) {
        env.WP_API_USERNAME = options.username;
        env.WP_API_PASSWORD = options.password;
        env.OAUTH_ENABLED = "false";
    } else {
        env.OAUTH_ENABLED = options.oauth === false ? "false" : "true";
    }
    return {
        name: scenario === "local" ? "wordpress-local" : "wordpress-remote",
        command: "npx",
        args: ["-y", "@automattic/mcp-wordpress-remote"],
        env,
    };
}

/**
 * Set up the MCP of a live WordPress for the agent.
 *
 * The server is written into `~/.ai-serve/mcp.json` — the file the server of the agent
 * reads when it starts. The rest of the file stays as it is.
 */
export async function setupWordPressMcp(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    const picked = await vscodeAPI?.window?.showQuickPick?.(
        [
            {
                label: "Easy MCP AI (the plugin of the site)",
                description: "The plugin runs the MCP server inside the site. The house talks to it straight, with the token.",
                scenario: "easy" as const,
            },
            {
                label: "The Playground (local)",
                description: "A WordPress in the browser of the user. Nothing to install.",
                scenario: "playground" as const,
            },
            {
                label: "The remote site (the official adapter)",
                description: "The proxy of Automattic against a site over the network.",
                scenario: "remote" as const,
            },
            {
                label: "The site on this machine (the official adapter)",
                description: "The proxy of Automattic against a local WordPress.",
                scenario: "local" as const,
            },
        ],
        { placeHolder: "Which WordPress does the agent talk to?" }
    );
    if (!picked) { return; }

    let url = "";
    let username = "";
    let password = "";
    let jwt = "";

    if (picked.scenario === "playground") {
        const answer = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The URL of the Playground (empty for the default one)",
            placeHolder: "https://playground.wordpress.net/",
        });
        if (answer === undefined) { return; }
        url = String(answer ?? "").trim();
    } else if (picked.scenario === "easy") {
        const endpoint = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The URL of the MCP of the site",
            value: "http://localhost:8080/wp-json/easy-mcp-ai/v1/mcp",
            placeHolder: "http://localhost:8080/wp-json/easy-mcp-ai/v1/mcp",
        });
        if (endpoint === undefined) { return; }
        url = String(endpoint).trim();
        // The token of the API: Easy MCP AI → Connections → API tokens. It is shown once.
        const token = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The API token of the site (Easy MCP AI → Connections → API tokens)",
            password: true,
            placeHolder: "the token is shown only once",
        });
        if (!token) { return; }
        password = String(token);
    } else {
        const endpoint = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The URL of the MCP of the site",
            placeHolder: "https://your-site.com/wp-json/mcp/mcp-adapter-default-server",
        });
        if (!endpoint) { return; }
        url = String(endpoint).trim();

        const way = await vscodeAPI?.window?.showQuickPick?.(
            [
                { label: "OAuth", description: "The browser opens and the token is stored", kind: "oauth" },
                { label: "Application password", description: "The user and the application password", kind: "password" },
                { label: "JWT", description: "A token of the service", kind: "jwt" },
            ],
            { placeHolder: "How does the agent authenticate?" }
        );
        if (!way) { return; }
        if (way.kind === "password") {
            const user = await vscodeAPI?.window?.showInputBox?.({ prompt: "The user of the admin" });
            if (!user) { return; }
            username = String(user).trim();
            const secret = await vscodeAPI?.window?.showInputBox?.({
                prompt: "The application password",
                password: true,
            });
            if (!secret) { return; }
            password = String(secret);
        } else if (way.kind === "jwt") {
            const token = await vscodeAPI?.window?.showInputBox?.({ prompt: "The JWT token", password: true });
            if (!token) { return; }
            jwt = String(token);
        }
    }

    const server = wordpressMcpServer(picked.scenario, { url, username, password, jwt });
    const file = path.join(agentHome(), "mcp.json");
    const { servers, broken } = readMcpServers(file);
    if (broken) {
        const answer = await vscodeAPI?.window?.showWarningMessage?.(
            `The list of the MCP servers (${file}) is broken. Replace it with the new one?`,
            { modal: true },
            "Replace"
        );
        if (answer !== "Replace") { return; }
    }
    writeMcpServers(file, upsertMcpServer(servers, server));
    vscodeAPI?.window?.showInformationMessage?.(
        `WordPress: the MCP server "${server.name}" is in ${file}. Restart the agent to pick it up.`
    );
}

/**
 * The commands of WordPress.
 */
export async function wordpress(context: vscode.ExtensionContext): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    context?.subscriptions?.push?.(
        vscodeAPI?.commands?.registerCommand?.("vext.wordpress.installSkills", () => installWordPressSkills()),
        vscodeAPI?.commands?.registerCommand?.("vext.wordpress.setupMcp", () => setupWordPressMcp())
    );
}
