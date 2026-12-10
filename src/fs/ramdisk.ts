/**
 * The RAM disk of the house: the temp of the processes of the editor.
 *
 * The work of a run must not wait for the disk, and it must not spoil the SSD either.
 * So the temp of the house is the **real RAM disk** of the machine — `R:\Temp` — when the
 * machine has one, and the temp of the system when it has not.
 *
 * The shims of the server do the same for the server itself (`ai-serve.cmd`, `ai-serve.ps1`),
 * but the editor starts processes of its own: the server of the bus, the agent of the ACP,
 * the program of the stdio server of MCP, the terminals of the agent and of the manager.
 * Their temp is named here, and the house puts it into the environment of every child.
 *
 * The setting of the user wins over everything: `vext.tempDir` names the folder, and an
 * empty setting means the RAM disk of the machine.
 */

import * as fs from "fs";
import * as path from "path";

/** The temp of the house on the real RAM disk of the machine. */
export const RAMDISK_TEMP = "R:\\Temp";

/** The setting that names the temp of the house. */
export const TEMP_DIR_SETTING = "vext.tempDir";

/**
 * Is the folder there?
 *
 * @param target the folder
 * @returns true when the folder is there
 */
function isFolder(target: string): boolean {
    try {
        return fs.statSync(target).isDirectory();
    } catch {
        return false;
    }
}

/**
 * The temp of the house: the folder the processes of the editor use for their temporary
 * files.
 *
 * The setting of the user wins and is used as it is named — the editor does not create it
 * and does not repair it. An empty setting means the RAM disk of the machine, and a
 * machine without one keeps the temp of the system.
 *
 * @param setting the setting of the user
 * @param options the probe of the volume: it is a parameter so that the answer may be
 *   tested without a RAM disk
 * @returns the folder, or an empty string when there is none
 */
export function resolveTempDir(
    setting?: unknown,
    options: { exists?: (target: string) => boolean } = {}
): string {
    const wanted = typeof setting === "string" ? setting.trim() : "";
    if (wanted) {
        return path.resolve(wanted);
    }
    const exists = options.exists ?? isFolder;
    return exists(RAMDISK_TEMP) ? RAMDISK_TEMP : "";
}

/**
 * The patch of the environment: the temp of the house.
 *
 * @param dir the folder of the temp
 * @returns the names of the environment, or nothing when there is no temp
 */
export function tempEnv(dir?: unknown): { TEMP?: string; TMP?: string } {
    const wanted = typeof dir === "string" ? dir.trim() : "";
    return wanted ? { TEMP: wanted, TMP: wanted } : {};
}

/**
 * The temp of the house, read from the settings of the editor.
 *
 * @param get the reader of the settings: `(key) => value`
 * @returns the folder, or an empty string when there is none
 */
export function readTempDir(get: (key: string) => unknown): string {
    return resolveTempDir(get(TEMP_DIR_SETTING));
}
