//! use only TS types
import type * as vscode from "vscode";

/**
 * The kinds of a project of WordPress.
 *
 * The house tells them apart by the files that are on the disk, and the files are the truth:
 * a theme has a `style.css` with a header, a plugin has a PHP file with a header, a block
 * has a `block.json`, and a site has the core of WordPress in it.
 */
export type WordPressKind = "core" | "theme" | "plugin" | "block";

/** The marker of the row of the panel: the project is a project of WordPress. */
export const WORDPRESS_MARKER = "wordpress";

/** How many bytes of the header of a file are read. The header of WordPress is in the head. */
const HEADER_BYTES = 8192;

/** How many PHP files of the root are read before the answer is "not a plugin". */
const MAX_PLUGIN_FILES = 3;

/**
 * Read the head of a file of the workspace.
 *
 * The file service of the editor reads whole files, so the head is cut afterwards. The file
 * of a header is small, and a file that is not small is not a header.
 */
async function readHead(vscodeAPI: any, uri: vscode.Uri): Promise<string> {
    try {
        const bytes = await vscodeAPI.workspace.fs.readFile(uri);
        return Buffer.from(bytes).toString("utf8", 0, Math.min(bytes.length, HEADER_BYTES));
    } catch {
        return "";
    }
}

/**
 * The header of a theme: the comment WordPress reads to know the theme.
 *
 * The key is `Theme Name:` — a `style.css` without it is a stylesheet of something else.
 *
 * The key is written inside the comment of the file, and the comment of a plugin is a
 * docblock: every line of it starts with an asterisk. The mark of the asterisk is
 * optional, or the header of every plugin of the world would go unnoticed.
 */
function isThemeHeader(text: string): boolean {
    return /^\s*\*?\s*Theme\s+Name\s*:/im.test(text);
}

/**
 * The header of a plugin: the comment WordPress reads to load the plugin.
 *
 * The key is `Plugin Name:` — a PHP file without it is a file of a theme or a part of a
 * plugin that lives in the subfolders. The asterisk of the docblock is optional, the same
 * way it is in the header of the theme.
 */
function isPluginHeader(text: string): boolean {
    return /^\s*\*?\s*Plugin\s+Name\s*:/im.test(text);
}

/**
 * What this folder of the workspace is, in the terms of WordPress.
 *
 * The answer is `null` for a folder that is not a project of WordPress — and that is the
 * common answer: the check runs on every folder of the workspace, so it must be cheap. The
 * cheap way is to look at the names of the files first and to read a file only when the
 * names do not answer.
 *
 * @param vscodeAPI the API of the editor
 * @param dirUri the folder
 * @returns {Promise<WordPressKind|null>}
 */
export async function detectWordPress(vscodeAPI: any, dirUri: vscode.Uri): Promise<WordPressKind | null> {
    let entries: [string, number][] = [];
    try {
        entries = await vscodeAPI.workspace.fs.readDirectory(dirUri);
    } catch {
        return null;
    }
    if (!entries.length) { return null; }

    const names = new Set(entries.map(([name]) => name));

    // The core of a site: `wp-includes` beside the entry of WordPress.
    if (names.has("wp-includes") && (names.has("wp-load.php") || names.has("wp-settings.php"))) {
        return "core";
    }
    // A site: the folder of the content is the marker of a WordPress that is installed.
    if (names.has("wp-content")) { return "core"; }

    // A block: the contract of the block is a file of its own.
    if (names.has("block.json")) { return "block"; }

    // A theme: the header of the theme lives in `style.css`.
    if (names.has("style.css")) {
        const head = await readHead(vscodeAPI, vscodeAPI.Uri.joinPath(dirUri, "style.css"));
        if (isThemeHeader(head)) { return "theme"; }
    }

    // A plugin: the header of the plugin lives in the PHP file of the root.
    const phpFiles = entries
        .filter(([name, type]) => name.endsWith(".php") && !name.startsWith(".") && (type & 1) === 1)
        .map(([name]) => name)
        .slice(0, MAX_PLUGIN_FILES);
    for (const name of phpFiles) {
        const head = await readHead(vscodeAPI, vscodeAPI.Uri.joinPath(dirUri, name));
        if (isPluginHeader(head)) { return "plugin"; }
    }

    return null;
}

/**
 * Is this file of the folder there?
 *
 * The check is a stat of the file service of the editor, so it works for a local folder, a
 * remote one and a virtual one alike.
 */
export async function projectHasFile(vscodeAPI: any, dirUri: vscode.Uri, name: string): Promise<boolean> {
    try {
        const stat = await vscodeAPI.workspace.fs.stat(vscodeAPI.Uri.joinPath(dirUri, name));
        return (stat?.type & 1) === 1;
    } catch {
        return false;
    }
}

/**
 * The commands of a project of WordPress.
 *
 * The buttons of the panel are the same for every project — the build, the watch, the dev
 * — but the command of a theme is not the command of a package of npm. A theme is PHP and
 * composer, a block is JavaScript and `@wordpress/scripts`, and a site is the core of
 * WordPress with its own tools.
 *
 * The commands that the project does not have are not run: a build of a theme that has no
 * build is an error of the machine, and an error of the machine reads as a defect of the
 * project.
 *
 * @param kind what the project is
 * @param hasPackageJson the project has a manifest of npm
 * @param hasComposer the project has a manifest of composer
 * @returns {Record<string, string[]>}
 */
export function wordpressCommands(kind: WordPressKind, hasPackageJson: boolean, hasComposer: boolean): Record<string, string[]> {
    const commands: Record<string, string[]> = {};
    if (kind === "block") {
        // A block plugin is a package of npm: the editor of the blocks is its build.
        commands.build = ["npm run build"];
        commands.watch = ["npm run start"];
        commands.dev = ["npm run start"];
        commands.test = ["npm run lint:js"];
        commands.install = ["npm install"];
        commands.publish = ["npm run build && npm run plugin-zip"];
        commands.audit_fix = ["npm audit fix"];
        return commands;
    }
    if (kind === "theme" || kind === "plugin") {
        commands.dev = ["wp-env start"];
        commands.watch = ["wp-env start"];
        commands.stop = ["wp-env stop"];
        commands.install = hasComposer ? ["composer install"] : [];
        commands.test = hasComposer ? ["composer run lint"] : [];
        commands.audit_fix = hasComposer ? ["composer run lint" ] : [];
        return commands;
    }
    // The core of a site: the tools of the site itself.
    commands.dev = ["wp server"];
    commands.install = ["wp core install --url=localhost --title=Site --admin_user=admin --admin_password=admin --admin_email=admin@example.com --skip-email"];
    return commands;
}
