//! use only TS types
import type * as vscode from "vscode";
import * as path from "path";
import * as os from "os";
import { readFile, writeFile, mkdir } from "fs/promises";
import { LosslessNumber, isInteger, isSafeNumber, parseJSON6, stringify } from "lossless-json6";

import vscodePromise from "../imports/api.ts";
import { serveHome } from "../agent/endpoint.mjs";
import { MCP_PRESETS, presetServer } from "./presets.ts";

/**
 * The home of the server of the agent: the folder that holds `mcp.json`.
 *
 * The home of the package is `AI_SERVE_HOME` or `~/.ai-serve`.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function agentHome(env: Record<string, string | undefined> = process.env): string {
    return serveHome(env, os.homedir());
}

/**
 * The list of the external MCP servers of the house.
 *
 * The file is `~/.ai-serve/mcp.json` — the same file the server of the agent reads when it
 * starts. The entry of a server is free: a program with its arguments, or an address with
 * a token and the headers. The file is read as JSON5/JSON6 through lossless-json6 and
 * written as strict JSON, so comments, unquoted keys and lossless numbers survive the
 * read.
 */
export interface McpServerEntry {
    name: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    url?: string;
    token?: string;
    headers?: Record<string, string>;
    enabled?: boolean;
    timeoutMs?: number;
}

/**
 * The file of the servers of MCP.
 */
export function mcpFile(): string {
    return path.join(agentHome(), "mcp.json");
}

/**
 * Read one loose JSON5/JSON6 number the way the shared package does: safe values and
 * special tokens stay regular numbers, a big integer becomes BigInt, and a finite number
 * that no `number` can keep becomes a LosslessNumber with its canonical decimal spelling.
 */
function parseLooseNumber(value: string): number | bigint | LosslessNumber {
    const raw = String(value);
    let sign = "";
    let unsigned = raw;
    if (unsigned[0] === "+" || unsigned[0] === "-") {
        sign = unsigned[0];
        unsigned = unsigned.slice(1);
    }
    if (unsigned === "Infinity") { return sign === "-" ? -Infinity : Infinity; }
    if (unsigned === "NaN") { return NaN; }
    if (/^0[xX][0-9a-fA-F]+$/.test(unsigned)) {
        const magnitude = BigInt(unsigned);
        if (magnitude <= BigInt(Number.MAX_SAFE_INTEGER)) {
            const number = Number(magnitude);
            return sign === "-" ? -number : number;
        }
        return sign === "-" ? -magnitude : magnitude;
    }
    let normalized = unsigned;
    if (normalized.startsWith(".")) { normalized = `0${normalized}`; }
    if (normalized.endsWith(".")) { normalized = `${normalized}0`; }
    if (sign === "-") { normalized = `-${normalized}`; }
    if (isSafeNumber(normalized)) { return Number(normalized); }
    if (isInteger(normalized)) { return BigInt(normalized); }
    return new LosslessNumber(normalized);
}

/**
 * Read the list of the servers.
 *
 * A file that is not there is an empty list; a file that is broken is **broken** — the
 * caller has to know the difference, because a broken file must not be overwritten
 * silently.
 *
 * The file is read **asynchronously**: the editor is one thread, and the file is read
 * while the user is doing something else.
 */
export async function readServers(file: string): Promise<{ servers: McpServerEntry[]; broken: boolean }> {
    let raw = "";
    try {
        raw = await readFile(file, "utf8");
    } catch {
        return { servers: [], broken: false };
    }
    try {
        const parsed = parseJSON6(raw.replace(/^\uFEFF/, ""), null, {
            parseNumber: parseLooseNumber,
            onDuplicateKey: ({ newValue }) => newValue,
        }) as { servers?: unknown } | unknown[] | null;
        const list = Array.isArray(parsed) ? parsed : parsed?.servers;
        if (!Array.isArray(list)) { return { servers: [], broken: true }; }
        return { servers: list as McpServerEntry[], broken: false };
    } catch {
        return { servers: [], broken: true };
    }
}

/**
 * Write the list of the servers.
 */
export async function writeServers(file: string, servers: McpServerEntry[]): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    const text = stringify({ servers }, null, 2) ?? "";
    await writeFile(file, `${text}\n`, "utf8");
}

/**
 * Add a server, or replace the one with the same name.
 */
export function upsertServer(servers: McpServerEntry[], entry: McpServerEntry): McpServerEntry[] {
    const index = servers.findIndex((item) => item?.name === entry.name);
    if (index < 0) { return [...servers, entry]; }
    const next = [...servers];
    next[index] = { ...next[index], ...entry };
    return next;
}

/**
 * Remove a server by its name.
 */
export function removeServer(servers: McpServerEntry[], name: string): McpServerEntry[] {
    return servers.filter((item) => item?.name !== name);
}

/**
 * Split a command line into the program and its arguments.
 *
 * The line is the way a person writes a command: `npx -y @scope/pkg --flag "a value with
 * spaces"`. The quotes are the quotes of the shell: a value with spaces is one argument.
 *
 * @param {string} line
 * @returns {string[]}
 */
export function parseCommandLine(line: string): string[] {
    const text = String(line ?? "");
    const out: string[] = [];
    let current = "";
    let quote: string | null = null;
    let started = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quote) {
            if (char === quote) { quote = null; continue; }
            current += char;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            started = true;
            continue;
        }
        if (/\s/.test(char)) {
            if (started) { out.push(current); current = ""; started = false; }
            continue;
        }
        current += char;
        started = true;
    }
    if (started) { out.push(current); }
    return out;
}

/**
 * The environment of a server, parsed from the lines of `KEY=value`.
 */
export function parseEnv(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of String(text ?? "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) { continue; }
        const at = trimmed.indexOf("=");
        if (at <= 0) { continue; }
        const key = trimmed.slice(0, at).trim();
        const value = trimmed.slice(at + 1).trim();
        if (key) { out[key] = value; }
    }
    return out;
}

/**
 * The headers of a server, parsed from the lines of `Name: value`.
 */
export function parseHeaders(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of String(text ?? "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) { continue; }
        const at = trimmed.indexOf(":");
        if (at <= 0) { continue; }
        const key = trimmed.slice(0, at).trim();
        const value = trimmed.slice(at + 1).trim();
        if (key) { out[key] = value; }
    }
    return out;
}

/**
 * The entry of a server, as the text of it: one line for the program, one for the
 * arguments.
 */
export function describeServer(entry: McpServerEntry): string {
    const bits: string[] = [];
    if (entry.command) {
        bits.push([entry.command, ...(entry.args ?? [])].join(" "));
    } else if (entry.url) {
        bits.push(entry.url);
    }
    if (entry.token) { bits.push("(the token is set)"); }
    if (entry.enabled === false) { bits.push("(off)"); }
    return bits.join(" · ");
}

/**
 * Add an MCP server to the house.
 *
 * The server may be a **ready one** (WordPress, Figma, the browser, the files, GitHub — the
 * fields it needs are asked for), a **program** (`npx -y @scope/server --flag value`) or an
 * **address** (`https://host/path` with a token and the headers). Everything the server of
 * the house understands is asked for: the program, the arguments, the environment, the
 * folder, the address, the token, the headers and the time.
 */
export async function addServer(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;

    /** Write the entry into the list of the house. */
    const save = async (entry: McpServerEntry): Promise<void> => {
        const file = mcpFile();
        const { servers, broken } = await readServers(file);
        if (broken) {
            const answer = await vscodeAPI?.window?.showWarningMessage?.(
                `The list of the MCP servers (${file}) is broken. Replace it with the new one?`,
                { modal: true },
                "Replace"
            );
            if (answer !== "Replace") { return; }
        }
        await writeServers(file, upsertServer(servers, entry));
        vscodeAPI?.window?.showInformationMessage?.(
            `The MCP server "${entry.name}" is in ${file}. Restart the agent to pick it up.`
        );
    };

    const kind = await vscodeAPI?.window?.showQuickPick?.(
        [
            { label: "A ready server", description: "WordPress, Figma, the browser, the files, GitHub — the fields are asked for", kind: "preset" },
            { label: "A program of the machine", description: "npx, node, python — anything that speaks MCP over stdio", kind: "command" },
            { label: "An address", description: "A server of MCP over HTTP, with a token and the headers", kind: "url" },
        ],
        { placeHolder: "What kind of server?" }
    );
    if (!kind) { return; }

    if (kind.kind === "preset") {
        const picked = await vscodeAPI?.window?.showQuickPick?.(
            MCP_PRESETS.map((preset) => ({ label: preset.title, description: preset.description, preset })),
            { placeHolder: "Which server?" }
        );
        if (!picked) { return; }
        const values: Record<string, string> = {};
        for (const field of picked.preset.fields ?? []) {
            const answer = await vscodeAPI?.window?.showInputBox?.({
                prompt: field.label,
                password: field.secret === true,
                placeHolder: field.placeholder ?? "",
            });
            // Escape leaves the whole thing alone: nothing is written half-answered.
            if (answer === undefined) { return; }
            values[field.key] = String(answer);
        }
        await save(presetServer(picked.preset, values));
        return;
    }

    const name = await vscodeAPI?.window?.showInputBox?.({
        prompt: "The name of the server",
        placeHolder: "the name the tools of it carry: <name>__<tool>",
        validateInput: (value: string) => (String(value ?? "").trim() ? undefined : "The name is needed."),
    });
    if (!name) { return; }

    const entry: McpServerEntry = { name: String(name).trim() };

    if (kind.kind === "command") {
        const line = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The command of the server",
            placeHolder: "npx -y @scope/server --flag value",
            validateInput: (value: string) => (String(value ?? "").trim() ? undefined : "The command is needed."),
        });
        if (!line) { return; }
        const parts = parseCommandLine(line);
        if (!parts.length) { return; }
        entry.command = parts[0];
        entry.args = parts.slice(1);
    } else {
        const url = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The address of the server",
            placeHolder: "https://host/mcp",
            validateInput: (value: string) => (String(value ?? "").trim() ? undefined : "The address is needed."),
        });
        if (!url) { return; }
        entry.url = String(url).trim();
        const token = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The token of the server (Bearer)",
            password: true,
            placeHolder: "empty when the server wants no token",
        });
        if (token) { entry.token = String(token); }
        const headers = await vscodeAPI?.window?.showInputBox?.({
            prompt: "The headers of the server, one per line (Name: value)",
            placeHolder: "X-Api-Key: the key",
        });
        if (headers) {
            const parsed = parseHeaders(headers);
            if (Object.keys(parsed).length) { entry.headers = parsed; }
        }
    }

    const envText = await vscodeAPI?.window?.showInputBox?.({
        prompt: "The environment of the server, one per line (KEY=value)",
        placeHolder: "TOKEN=the token of the service",
    });
    if (envText) {
        const parsed = parseEnv(envText);
        if (Object.keys(parsed).length) { entry.env = parsed; }
    }

    const cwd = await vscodeAPI?.window?.showInputBox?.({
        prompt: "The folder of the server (empty = the folder of the run)",
        placeHolder: "C:\\path\\to\\the\\server",
    });
    if (cwd) { entry.cwd = String(cwd).trim(); }

    const timeout = await vscodeAPI?.window?.showInputBox?.({
        prompt: "The time of one call of the server, in milliseconds (empty = 60000)",
        value: "60000",
    });
    if (timeout) {
        const ms = Number(timeout);
        if (Number.isSafeInteger(ms) && ms > 0) { entry.timeoutMs = ms; }
    }

    await save(entry);
}

/**
 * Show the list of the servers of MCP.
 */
export async function listServers(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    const file = mcpFile();
    const { servers, broken } = await readServers(file);
    if (broken) {
        vscodeAPI?.window?.showWarningMessage?.(`The list of the MCP servers (${file}) is broken.`);
        return;
    }
    if (!servers.length) {
        vscodeAPI?.window?.showInformationMessage?.(`There are no MCP servers in ${file} yet.`);
        return;
    }
    const lines = servers.map((entry) => `- ${entry.name}: ${describeServer(entry)}`);
    const doc = await vscodeAPI?.workspace?.openTextDocument?.(file).catch?.(() => null);
    if (doc) {
        await vscodeAPI?.window?.showTextDocument?.(doc);
        return;
    }
    vscodeAPI?.window?.showInformationMessage?.(lines.join("\n"));
}

/**
 * Remove a server of MCP by its name.
 */
export async function removeServerCommand(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    const file = mcpFile();
    const { servers, broken } = await readServers(file);
    if (broken) {
        vscodeAPI?.window?.showWarningMessage?.(`The list of the MCP servers (${file}) is broken.`);
        return;
    }
    if (!servers.length) {
        vscodeAPI?.window?.showInformationMessage?.(`There are no MCP servers in ${file} yet.`);
        return;
    }
    const picked = await vscodeAPI?.window?.showQuickPick?.(
        servers.map((entry) => ({ label: entry.name, description: describeServer(entry) })),
        { placeHolder: "Which server to remove?" }
    );
    if (!picked) { return; }
    await writeServers(file, removeServer(servers, picked.label));
    vscodeAPI?.window?.showInformationMessage?.(`The MCP server "${picked.label}" is gone.`);
}

/**
 * The commands of the servers of MCP.
 */
export async function mcpServers(context: vscode.ExtensionContext): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    context?.subscriptions?.push?.(
        vscodeAPI?.commands?.registerCommand?.("vext.mcp.addServer", () => addServer()),
        vscodeAPI?.commands?.registerCommand?.("vext.mcp.listServers", () => listServers()),
        vscodeAPI?.commands?.registerCommand?.("vext.mcp.removeServer", () => removeServerCommand())
    );
}
