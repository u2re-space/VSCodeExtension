//! use only TS types
import { execFile } from "child_process";
import path from "path";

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
 * **The read is asynchronous.** The machine is asked through a process, and a process that
 * is waited for synchronously holds the thread of the editor until it answers: the editor
 * is one thread, and it has the whole house of the user to run. So the question goes out,
 * and the editor goes on with its work.
 *
 * The answer is cached: the PATH changes when the user installs something, and the editor
 * reads it once per session. A reload of the window reads it again.
 */

/** The answer of the machine, or the promise of it while it is being read. */
let cachedRead: Promise<string> | null = null;

/**
 * Read the PATH of the machine from the registry (Windows) or from the login shell.
 *
 * @returns {Promise<string>} the PATH, or an empty string
 */
function readMachinePath(): Promise<string> {
    if (process.platform === "win32") {
        const script = [
            "[Environment]::GetEnvironmentVariable('Path','Machine')",
            "[Environment]::GetEnvironmentVariable('Path','User')",
        ].join("; ';' ; ");
        return new Promise((resolve) => {
            execFile(
                "powershell.exe",
                ["-NoProfile", "-NonInteractive", "-Command", script],
                { encoding: "utf8", timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
                (error, stdout) => { resolve(error ? "" : String(stdout ?? "").trim()); }
            );
        });
    }
    return new Promise((resolve) => {
        execFile(
            "/bin/sh",
            ["-lc", "printf %s \"$PATH\""],
            { encoding: "utf8", timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
            (error, stdout) => { resolve(error ? "" : String(stdout ?? "").trim()); }
        );
    });
}

/**
 * The PATH of the machine as it is now.
 *
 * @param {object} env the environment of the editor
 * @returns {Promise<string>} the PATH of the machine and of the user
 */
export async function machinePath(env: Record<string, string | undefined> = process.env): Promise<string> {
    if (!cachedRead) { cachedRead = readMachinePath(); }
    const fresh = await cachedRead;
    const current = String(env?.PATH ?? env?.Path ?? "");
    // The machine did not answer: the PATH of the editor is the best we have.
    if (!fresh) { return current; }
    const separator = path.delimiter;
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const entry of `${fresh}${separator}${current}`.split(separator)) {
        const dir = entry.trim();
        if (!dir || seen.has(dir)) { continue; }
        seen.add(dir);
        parts.push(dir);
    }
    return parts.join(separator);
}

/**
 * Forget the cached PATH — the next read asks the machine again.
 */
export function resetMachinePath(): void {
    cachedRead = null;
}

/**
 * The environment of a child of the editor, with the PATH of the machine.
 *
 * The rest of the environment stays as it is: the keys of the house, the temp of the house
 * and the settings of the editor are put on top of it by the caller.
 *
 * @param {object} env the environment of the editor
 * @returns {Promise<Record<string, string | undefined>>}
 */
export async function withMachinePath(env: Record<string, string | undefined> = process.env): Promise<Record<string, string | undefined>> {
    const fresh = await machinePath(env);
    if (!fresh) { return { ...env }; }
    return { ...env, PATH: fresh, Path: fresh };
}
