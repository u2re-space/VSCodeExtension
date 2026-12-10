//! use only TS types
import type * as vscode from "vscode";

/**
 * The themes of the panels.
 *
 * `native` takes the colours of the theme of the editor itself: the webview gets the
 * variables `--vscode-*` of the workbench, so the panel looks like a part of the editor
 * and follows every theme of the user — light, dark, high contrast and any other.
 *
 * The other three are fixed schemes of their own: `light`, `dark` and `oled`.
 */
export type ManagerTheme = "auto" | "native" | "light" | "dark" | "oled";
export type ManagerLayout = "compactMore";

export interface ManagerUiConfig {
    theme: ManagerTheme;
    layout: ManagerLayout;
    smartActionsEnabled: boolean;
    powerUserEnabled: boolean;
    primaryActions: string[];
    secondaryActions: string[];
    bulkActions: string[];
    commands: Record<string, any>;
}

export interface ManagerActionDef {
    id: string;
    title: string;
    group: "navigate" | "run" | "build" | "git" | "setup" | "smart";
    icon: string;
    scope: "row" | "bulk";
    /**
     * The kinds of the project the action belongs to.
     *
     * An action without the list is shown for every project. An action with the list is
     * shown only for the projects of these kinds — the actions of WordPress mean nothing
     * for a package of npm.
     */
    kinds?: string[];
    primary?: boolean;
    dangerous?: boolean;
    smart?: boolean;
    powerUser?: boolean;
    requiresConfirm?: boolean;
}

export const DEFAULT_PRIMARY_ACTIONS: string[] = [
    "terminal",
    "open-dir",
    "dev",
    "build",
    "watch",
    "publish",
    "install",
    "push"
];

export const DEFAULT_BULK_ACTIONS: string[] = [
    "bulk_build",
    "bulk_install",
    "bulk_push"
];

export const MANAGER_ACTIONS: ManagerActionDef[] = [
    { id: "terminal", title: "Terminal", group: "run", icon: "terminal-window", scope: "row", primary: true },
    { id: "open-dir", title: "Open", group: "navigate", icon: "folder-open", scope: "row", primary: true },
    { id: "dev", title: "Dev Serve", group: "run", icon: "rocket-launch", scope: "row", primary: true },
    { id: "build", title: "Build", group: "build", icon: "package", scope: "row", primary: true },
    { id: "watch", title: "Watch", group: "run", icon: "eye", scope: "row", primary: true },
    { id: "publish", title: "Publish", group: "setup", icon: "upload-simple", scope: "row", primary: true },
    { id: "install", title: "Install", group: "setup", icon: "download-simple", scope: "row", primary: true },
    { id: "push", title: "Commit & push", group: "git", icon: "git-commit", scope: "row", primary: true, requiresConfirm: true },
    { id: "test", title: "Test", group: "build", icon: "flask", scope: "row" },
    { id: "restart", title: "Restart", group: "run", icon: "arrow-clockwise", scope: "row" },
    { id: "stop", title: "Stop", group: "run", icon: "stop-circle", scope: "row" },
    { id: "diff", title: "Git diff", group: "git", icon: "git-diff", scope: "row" },
    { id: "audit-fix", title: "Audit fix", group: "smart", icon: "shield-check", scope: "row", smart: true },
    { id: "install-fix", title: "Install + audit fix", group: "smart", icon: "wrench", scope: "row", smart: true },
    { id: "copy-file-content", title: "Copy active file content", group: "smart", icon: "file-text", scope: "row", smart: true },
    { id: "copy-file-base64", title: "Copy active file base64", group: "smart", icon: "binary", scope: "row", smart: true },
    {
        id: "git-revert-file",
        title: "Git revert active file",
        group: "smart",
        icon: "arrow-counter-clockwise",
        scope: "row",
        smart: true,
        requiresConfirm: true
    },
    {
        id: "git-reset-file",
        title: "Git reset active file",
        group: "smart",
        icon: "arrows-clockwise",
        scope: "row",
        smart: true,
        powerUser: true,
        dangerous: true,
        requiresConfirm: true
    },
    {
        id: "git-revert-dir",
        title: "Git revert directory",
        group: "smart",
        icon: "folder-notch-minus",
        scope: "row",
        smart: true,
        powerUser: true,
        dangerous: true,
        requiresConfirm: true
    },
    {
        id: "git-reset-dir",
        title: "Git reset directory",
        group: "smart",
        icon: "warning-circle",
        scope: "row",
        smart: true,
        powerUser: true,
        dangerous: true,
        requiresConfirm: true
    },
    { id: "bulk_build", title: "Build all", group: "build", icon: "package", scope: "bulk", primary: true },
    { id: "bulk_install", title: "Install all", group: "setup", icon: "download-simple", scope: "bulk", primary: true },
    { id: "bulk_push", title: "Push all", group: "git", icon: "git-commit", scope: "bulk", requiresConfirm: true },
    // The actions of WordPress: they mean nothing for a package of npm, and the panel shows
    // them only for the rows of a project of WordPress.
    { id: "wp-env", title: "WP env", group: "run", icon: "globe", scope: "row", kinds: ["wordpress"] },
    { id: "wp-cli", title: "WP-CLI", group: "run", icon: "terminal", scope: "row", kinds: ["wordpress"] },
    { id: "wp-lint", title: "PHP lint", group: "build", icon: "check-circle", scope: "row", kinds: ["wordpress"] }
];

export const getManagerUiConfig = (vscodeAPI: typeof vscode): ManagerUiConfig => {
    const cfg = vscodeAPI.workspace.getConfiguration("vext");
    const userPrimary = cfg.get<string[]>("managerView.primaryActions", DEFAULT_PRIMARY_ACTIONS);
    const userSecondary = cfg.get<string[]>("managerView.secondaryActions", []);
    const userBulk = cfg.get<string[]>("managerView.bulkActions", DEFAULT_BULK_ACTIONS);
    return {
        theme: cfg.get<ManagerTheme>("managerView.theme", "auto"),
        layout: cfg.get<ManagerLayout>("managerView.layout", "compactMore"),
        smartActionsEnabled: cfg.get<boolean>("managerView.smartActions.enabled", true),
        powerUserEnabled: cfg.get<boolean>("managerView.smartActions.powerUser", true),
        primaryActions: (Array.isArray(userPrimary) && userPrimary.length > 0) ? userPrimary : DEFAULT_PRIMARY_ACTIONS,
        secondaryActions: Array.isArray(userSecondary) ? userSecondary : [],
        bulkActions: (Array.isArray(userBulk) && userBulk.length > 0) ? userBulk : DEFAULT_BULK_ACTIONS,
        commands: cfg.get<Record<string, any>>("managerView.commands", {})
    };
};

export const getFilteredActions = (cfg: ManagerUiConfig): ManagerActionDef[] => {
    return MANAGER_ACTIONS.filter((action) => {
        if (action.smart && !cfg.smartActionsEnabled) { return false; }
        if (action.powerUser && !cfg.powerUserEnabled) { return false; }
        return true;
    });
};

/**
 * The theme of the panels.
 *
 * `native` is the scheme of the editor itself: the webview gets the variables
 * `--vscode-*` of the workbench, so the panel follows the theme of the user without the
 * extension knowing anything about it.
 *
 * `auto` follows the kind of the theme of the editor: a light theme gives `light`, every
 * other theme gives `dark`.
 *
 * The three fixed schemes are `light`, `dark` and `oled`.
 */
export const resolveTheme = (vscodeAPI: typeof vscode, explicitTheme: ManagerTheme): "native" | "light" | "dark" | "oled" => {
    if (explicitTheme === "native" || explicitTheme === "light" || explicitTheme === "dark" || explicitTheme === "oled") {
        return explicitTheme;
    }
    const kind = vscodeAPI.window.activeColorTheme?.kind;
    if (kind === vscodeAPI.ColorThemeKind.Light || kind === vscodeAPI.ColorThemeKind.HighContrastLight) {
        return "light";
    }
    return "dark";
};

