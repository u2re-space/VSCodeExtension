//! use only TS types

/**
 * The ready-made servers of MCP: WordPress, Figma, the browser, the files, GitHub.
 *
 * A server of MCP is an entry of a list: a program with its arguments and its environment,
 * or an address with a token and the headers. The entry of a known server is the same in
 * every package of the house — this is the port of `@u2ai/shared/mcp-presets`, because the
 * extension lives its own life and carries no dependency on the packages of the house.
 *
 * A preset never invents a secret: the fields a server needs (the address of the site, the
 * token, the folder) are asked for, and the entry is built from the answers.
 */

export interface McpPresetField {
    key: string;
    into: "env" | "arg" | "url" | "token" | "header";
    label: string;
    placeholder?: string;
    secret?: boolean;
    flag?: string | null;
}

export interface McpPreset {
    id: string;
    title: string;
    description: string;
    server: { name: string; command?: string; args?: string[]; url?: string };
    fields: McpPresetField[];
}

export const MCP_PRESETS: McpPreset[] = [
    {
        id: "wordpress-remote",
        title: "WordPress — the official adapter",
        description: "The proxy of Automattic against a site over the network. The agent reads and writes the posts, the pages and the settings of the site.",
        server: { name: "wordpress-remote", command: "npx", args: ["-y", "@automattic/mcp-wordpress-remote"] },
        fields: [
            { key: "WP_API_URL", into: "env", label: "The address of the site", placeholder: "https://your-site.com" },
            { key: "WP_API_USERNAME", into: "env", label: "The user of the administrator" },
            { key: "WP_API_PASSWORD", into: "env", label: "The application password", secret: true },
        ],
    },
    {
        id: "wordpress-local",
        title: "WordPress — the site on this machine",
        description: "The same proxy of Automattic against a WordPress that runs on the machine.",
        server: { name: "wordpress-local", command: "npx", args: ["-y", "@automattic/mcp-wordpress-remote"] },
        fields: [
            { key: "WP_API_URL", into: "env", label: "The address of the site", placeholder: "http://localhost:8080" },
            { key: "WP_API_USERNAME", into: "env", label: "The user of the administrator" },
            { key: "WP_API_PASSWORD", into: "env", label: "The application password", secret: true },
        ],
    },
    {
        id: "wordpress-easy",
        title: "WordPress — the Easy MCP AI plugin",
        description: "The plugin runs the MCP server inside the site. The house talks to it straight, with the token of the API in the header.",
        server: { name: "wordpress", url: "http://localhost:8080/wp-json/easy-mcp-ai/v1/mcp" },
        fields: [
            { key: "url", into: "url", label: "The address of the MCP of the site", placeholder: "http://localhost:8080/wp-json/easy-mcp-ai/v1/mcp" },
            { key: "token", into: "token", label: "The API token of the site", secret: true },
        ],
    },
    {
        id: "wordpress-playground",
        title: "WordPress — the Playground",
        description: "A WordPress in the browser. Nothing to install, nothing to configure.",
        server: { name: "wordpress-playground", command: "npx", args: ["-y", "@wp-playground/mcp"] },
        fields: [
            { key: "url", into: "arg", flag: "--url", label: "The address of the Playground (empty for the default one)", placeholder: "https://playground.wordpress.net/" },
        ],
    },
    {
        id: "figma-dev-mode",
        title: "Figma — the desktop application",
        description: "The local server of Figma: the selected frame, its layers, its variables and its styles. The desktop application must be open with the Dev Mode server enabled.",
        server: { name: "figma", url: "http://127.0.0.1:3845/mcp" },
        fields: [
            { key: "url", into: "url", label: "The address of the local server of Figma", placeholder: "http://127.0.0.1:3845/mcp" },
        ],
    },
    {
        id: "figma-remote",
        title: "Figma — the remote server",
        description: "The server of Figma over the network: the files, the frames and the comments of the team.",
        server: { name: "figma", url: "https://mcp.figma.com/mcp" },
        fields: [
            { key: "url", into: "url", label: "The address of the server", placeholder: "https://mcp.figma.com/mcp" },
            { key: "token", into: "token", label: "The token of Figma", secret: true },
        ],
    },
    {
        id: "playwright",
        title: "The browser — Playwright",
        description: "A real browser: the agent opens the page, clicks, types, reads the console and takes a screenshot.",
        server: { name: "browser", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
        fields: [],
    },
    {
        id: "filesystem",
        title: "The files of a folder",
        description: "The server of the files: read, write and search inside one folder.",
        server: { name: "files", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"] },
        fields: [
            { key: "dir", into: "arg", flag: null, label: "The folder the server may touch" },
        ],
    },
    {
        id: "github",
        title: "GitHub",
        description: "The repositories, the issues and the pull requests of the user.",
        server: { name: "github", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
        fields: [
            { key: "GITHUB_PERSONAL_ACCESS_TOKEN", into: "env", label: "The personal token of GitHub", secret: true },
        ],
    },
    {
        id: "memory",
        title: "The memory of the machine",
        description: "A store of notes that lives between the runs: the agent remembers what it was told.",
        server: { name: "memory", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
        fields: [],
    },
];

/**
 * The entry of a server, built from a preset and the answers of the user.
 *
 * An answer that is empty leaves the preset as it is: the field was not answered, and an
 * empty variable of the environment is worse than no variable.
 */
export function presetServer(preset: McpPreset, values: Record<string, string> = {}): {
    name: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    token?: string;
    headers?: Record<string, string>;
} {
    const server: {
        name: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        token?: string;
        headers?: Record<string, string>;
    } = {
        name: preset.server.name,
        ...(preset.server.command ? { command: preset.server.command } : {}),
        ...(Array.isArray(preset.server.args) ? { args: [...preset.server.args] } : {}),
        ...(preset.server.url ? { url: preset.server.url } : {}),
    };
    for (const field of preset.fields ?? []) {
        const answer = String(values?.[field.key] ?? "").trim();
        if (!answer) { continue; }
        if (field.into === "env") {
            server.env = { ...(server.env ?? {}), [field.key]: answer };
            continue;
        }
        if (field.into === "arg") {
            const args = Array.isArray(server.args) ? [...server.args] : [];
            args.push(field.flag ? `${field.flag}=${answer}` : answer);
            server.args = args;
            continue;
        }
        if (field.into === "url") {
            server.url = answer;
            continue;
        }
        if (field.into === "token") {
            server.token = answer;
            continue;
        }
        if (field.into === "header") {
            server.headers = { ...(server.headers ?? {}), [field.key]: answer };
        }
    }
    return server;
}
