//! use only TS types
import type * as vscode from "vscode";
import * as path from "path";
import { spawn } from "child_process";

import vscodePromise from "../imports/api.ts";
import { readTempDir, tempEnv } from "../fs/ramdisk.ts";
import { withMachinePath } from "../fs/machine-path.ts";

/**
 * The port of the inspector of the host of the extensions.
 *
 * The host of the extensions is a Node.js process like any other, and the inspector of
 * Node speaks the Chrome DevTools Protocol on the port 9229. The debugger of the editor
 * attaches to it — and the DevTools MCP and Playwright can talk to the same port.
 */
export const EXTENSION_HOST_PORT = 9229;

/**
 * The arguments of the host of the extensions.
 *
 * The host is a **second** editor: the folder of the extension is loaded into it, and the
 * inspector of it is open on the port. The profile is a folder of its own — the host must
 * not fight the editor of the user over the profile.
 *
 * @param {{ folder: string, port: number, userDataDir: string }} options
 * @returns {string[]}
 */
export function extensionHostArgs({ folder, port, userDataDir }: { folder: string; port: number; userDataDir: string }): string[] {
    return [
        `--extensionDevelopmentPath=${folder}`,
        `--inspect-extensions=${Math.round(Number(port) || EXTENSION_HOST_PORT)}`,
        `--user-data-dir=${userDataDir}`,
        `--extensions-dir=${path.join(userDataDir, "extensions")}`,
        "--new-window",
    ];
}

/**
 * The program of the editor on the machine.
 *
 * The command `code` is the way the editor is started from the shell. The root of the
 * editor is the second place — and it is the right one when the command is not on the PATH
 * of the session.
 */
export function editorProgram(appRoot?: string): string {
    if (appRoot) {
        const name = process.platform === "win32" ? "code.cmd" : "code";
        const candidate = path.join(appRoot, "bin", name);
        return candidate;
    }
    return "code";
}

/**
 * The name of the session of the debugger.
 */
export const SESSION_NAME = "U2RE: the host of the extensions";

/**
 * Start the host of the extensions under the inspector and attach the debugger to it.
 *
 * The host lives in its own window, and the debugger of the editor attaches to the
 * inspector of it: the breakpoints are in the code of the extension, the call stack is the
 * call stack of the host, and the variables are the variables of the extension.
 */
export async function launchExtensionHost(): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    const folders = vscodeAPI?.workspace?.workspaceFolders ?? [];
    if (!folders.length) {
        vscodeAPI?.window?.showWarningMessage?.("Debug: open the folder of the extension first.");
        return;
    }
    const folder = folders[0];

    const answer = await vscodeAPI?.window?.showInputBox?.({
        prompt: `The port of the inspector of the host (${EXTENSION_HOST_PORT})`,
        value: String(EXTENSION_HOST_PORT),
    });
    if (answer === undefined) { return; }
    const port = Number(answer) > 0 ? Number(answer) : EXTENSION_HOST_PORT;

    const get = (key: string) => vscodeAPI?.workspace?.getConfiguration?.()?.get?.(key);
    const temp = readTempDir(get);
    const userDataDir = path.join(temp || require("os").tmpdir(), "vext", "extension-host");
    // The PATH of the machine is asked for in the background: the editor is one thread,
    // and it must not wait for the machine.
    const env = { ...(await withMachinePath()), ...tempEnv(temp) };

    // The host is started in the background: it is a window of its own, and the debugger
    // attaches to it when the port answers.
    const program = editorProgram(vscodeAPI?.env?.appRoot);
    const child = spawn(program, extensionHostArgs({ folder: folder.uri.fsPath, port, userDataDir }), {
        cwd: folder.uri.fsPath,
        env,
        detached: true,
        stdio: "ignore",
        shell: process.platform === "win32",
        windowsHide: false,
    });
    child.unref?.();

    // The debugger waits for the port: the host needs a moment to open it.
    const started = await vscodeAPI?.debug?.startDebugging?.(folder, {
        type: "node",
        request: "attach",
        name: SESSION_NAME,
        port,
        timeout: 30_000,
        continueOnAttach: true,
    });
    if (!started) {
        vscodeAPI?.window?.showWarningMessage?.(
            `Debug: the debugger did not attach to the host on the port ${port}. The host is running: the inspector is at http://127.0.0.1:${port}/json/list.`
        );
    }
}

/**
 * The commands of the debugger.
 */
export async function debuggerCommands(context: vscode.ExtensionContext): Promise<void> {
    const vscodeAPI: any = await vscodePromise;
    context?.subscriptions?.push?.(
        vscodeAPI?.commands?.registerCommand?.("vext.debug.extensionHost", () => launchExtensionHost())
    );
}
