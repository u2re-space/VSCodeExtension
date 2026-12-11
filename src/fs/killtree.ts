//! use only TS types
import { spawn } from "child_process";

/**
 * Kill a process and the processes it started — **without waiting**.
 *
 * The house starts its programs through the shell of the machine, and the shell starts
 * them through their shims: `ai-serve.ps1` is a script of PowerShell, and the script starts
 * `node`. Killing the script alone leaves the node running — it holds the port of the bus,
 * it holds the file of the record, and the next editor meets the old one.
 *
 * The kill is **not awaited**: the tree is asked to die and the caller goes on. A waiting
 * kill blocks the whole house behind one process that may not answer, and the house has
 * work to do.
 *
 * @param {{ pid?: number, kill?: () => void } | null | undefined} child
 * @returns {void}
 */
export function killTree(child: { pid?: number; kill?: () => void } | null | undefined): void {
    const pid = child?.pid;
    if (!pid) {
        try { child?.kill?.(); } catch { /* the child is gone */ }
        return;
    }
    killTreeByPid(pid);
}

/**
 * Kill a process of the machine and the processes it started — **without waiting**.
 *
 * @param {number} pid
 * @returns {void}
 */
export function killTreeByPid(pid: number): void {
    if (!pid) { return; }
    if (process.platform === "win32") {
        try {
            // taskkill must see the parent alive to enumerate its tree; the shell dies after.
            const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
            killer.unref?.();
            return;
        } catch {
            /* taskkill is not there: the process itself is killed */
        }
    }
    try { process.kill(-pid, "SIGKILL"); } catch { /* the group is not there */ }
}
