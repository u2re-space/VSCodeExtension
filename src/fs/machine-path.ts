//! use only TS types
import { execFileSync } from "child_process";

/**
 * The PATH of the machine **as it is now**.
 *
 * The extension host was started when the editor started, and the PATH it holds is the one
 * of that moment. A program installed after it — PHP, psmux, PM2, a new Node — is not in
 * that PATH, and every child of the editor (the server of the agent, the terminals, the
 * programs of MCP) does not see it. The agent then says "the program is not found" about a
 * program that is installed, and the user says "I have just installed it".
 *
 * So the PATH is read again — from the registry of the machine and of the user on Windows,
 * from the login shell on the other systems — and it is put in front of the old one: the
 * old entries stay (a program of the session of the editor may be there), and the new ones
 * come first.
 *
 * The answer is cached: the PATH changes when the user installs something, and the editor
 * reads it once per session. A reload of the window reads it again.
 */

/** The PATH of the machine, or an empty string when it cannot be read. */
let cachedPath: string | null = null;

/**
 * Read the PATH of the machine from the registry (Windows) or from the login shell.
 *
 * @param {object} env the environment of the editor
 * @returns {string} the PATH, or an empty string
 */
function readMachinePath(): string {
    if (process.platform === "win32") {
        try {
            const script = [
                "[Environment]::GetEnvironmentVariable('Path','Machine')",
                "[Environment]::GetEnvironmentVariable('Path','User')",
            ].join("; ';' ; ");
            const out = execFileSync(
                "powershell.exe",
                ["-NoProfile", "-NonInteractive", "-Command", script],
                { encoding: "utf8", timeout: 15000, windowsHide: true }
            );
            return String(out ?? "").trim();
        } catch {
            return "";
        }
    }
    try {
        const out = execFileSync("/bin/sh", ["-lc", "printf %s \"$PATH\""], {
            encoding: "utf8",
            timeout: 10000,
        });
        return String(out ?? "").trim();
    } catch {
        return "";
    }
}

/**
 * The PATH of the machine as it is now.
 *
 * @param {object} env the environment of the editor
 * @returns {string} the PATH of the machine and of the user, or an empty string
 */
export function machinePath(env: Record<string, string | undefined> = process.env): string {
    if (cachedPath !== null) { return cachedPath; }
    const current = String(env?.PATH ?? env?.Path ?? "");
    const fresh = readMachinePath();
    if (!fresh) {
        // The machine did not answer: the PATH of the editor is the best we have.
        cachedPath = "";
        return cachedPath;
    }
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const entry of `${fresh};${current}`.split(/[;]/)) {
        const dir = entry.trim();
        if (!dir || seen.has(dir)) { continue; }
        seen.add(dir);
        parts.push(dir);
    }
    cachedPath = parts.join(";");
    return cachedPath;
}

/**
 * Forget the cached PATH — the next read asks the machine again.
 */
export function resetMachinePath(): void {
    cachedPath = null;
}

/**
 * The environment of a child of the editor, with the PATH of the machine.
 *
 * The rest of the environment stays as it is: the keys of the house, the temp of the house
 * and the settings of the editor are put on top of it by the caller.
 *
 * @param {object} env the environment of the editor
 * @returns {Record<string, string | undefined>}
 */
export function withMachinePath(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
    const fresh = machinePath(env);
    if (!fresh) { return { ...env }; }
    return { ...env, PATH: fresh, Path: fresh };
}
