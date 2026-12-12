const decoder = new TextDecoder();

export function homeDirectory(env = process.env) {
    const profile = typeof env?.USERPROFILE === 'string' ? env.USERPROFILE.trim() : '';
    if (profile) {
        return profile;
    }
    const drive = typeof env?.HOMEDRIVE === 'string' ? env.HOMEDRIVE : '';
    const homePath = typeof env?.HOMEPATH === 'string' ? env.HOMEPATH : '';
    if (drive && homePath) {
        const sep = homePath.startsWith('\\') || homePath.startsWith('/') ? '' : '\\';
        return `${drive}${sep}${homePath}`;
    }
    return typeof env?.HOME === 'string' ? env.HOME.trim() : '';
}

function joinPath(root, name) {
    const windows = root.includes('\\') || /^[A-Za-z]:/.test(root);
    const sep = windows ? '\\' : '/';
    return `${String(root).replace(/[\\/]+$/, '')}${sep}${name}`;
}

export function agentHome(env = process.env, homedir = homeDirectory(env)) {
    const custom = typeof env?.AI_AGENT_HOME === 'string' ? env.AI_AGENT_HOME.trim() : '';
    if (custom) {
        return custom;
    }
    if (typeof homedir !== 'string' || !homedir.trim()) {
        return '';
    }
    return joinPath(homedir.trim(), '.ai-agent');
}

/**
 * The home of the package `@u2ai/server`: `AI_SERVE_HOME` or `~/.ai-serve`.
 * @param {object} [env]
 * @param {string} [homedir]
 * @returns {string}
 */
export function serveHome(env = process.env, homedir = homeDirectory(env)) {
    const custom = typeof env?.AI_SERVE_HOME === 'string' ? env.AI_SERVE_HOME.trim() : '';
    if (custom) {
        return custom;
    }
    if (typeof homedir !== 'string' || !homedir.trim()) {
        return '';
    }
    return joinPath(homedir.trim(), '.ai-serve');
}

/**
 * The homes the extension reads, in the order of the priority: the package first,
 * the monolith after. A home without a name is left out.
 * @param {object} [env]
 * @param {string} [homedir]
 * @returns {string[]}
 */
export function homeDirectories(env = process.env, homedir = homeDirectory(env)) {
    const out = [];
    for (const dir of [serveHome(env, homedir), agentHome(env, homedir)]) {
        if (dir && !out.includes(dir)) {
            out.push(dir);
        }
    }
    return out;
}

/** The fields of the record that the extension reads besides the address. */
const RECORD_FIELDS = Object.freeze(['httpURL', 'complete', 'structure', 'completeWs', 'mcp', 'protocol']);

/**
 * Whether a text is the address of a bus: `ws://host:port` or `wss://host:port`.
 * @param {string} url
 * @returns {boolean}
 */
function isBusUrl(url) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    return (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') && Boolean(parsed.hostname) && Boolean(parsed.port);
}

export function parseServeRecord(text) {
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const pid = value.pid;
    const url = value.url;
    const token = value.token;
    if (!Number.isInteger(pid) || pid <= 0) {
        return null;
    }
    // The record of the server names the address it listens on: the loopback, or another
    // interface when the server was started for the network (`server.host`).
    if (typeof url !== 'string' || !isBusUrl(url)) {
        return null;
    }
    if (typeof token !== 'string' || token.length === 0) {
        return null;
    }
    const record = { pid, url: url.replace(/\/$/, ''), token };
    for (const field of RECORD_FIELDS) {
        const item = value[field];
        if (typeof item === 'string' && item.length > 0) {
            record[field] = item;
        }
    }
    return record;
}

export function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

function serveUri(vscode, dir) {
    return vscode.Uri.joinPath(vscode.Uri.file(dir), 'serve.json');
}

export async function loadServeRecord(vscode, dir) {
    if (!vscode?.workspace?.fs || typeof dir !== 'string' || !dir.trim() || typeof vscode.Uri?.file !== 'function') {
        return null;
    }
    try {
        const bytes = await vscode.workspace.fs.readFile(serveUri(vscode, dir));
        return parseServeRecord(decoder.decode(bytes));
    } catch {
        return null;
    }
}

/**
 * The record of the first home that has one.
 *
 * The package and the monolith live in different homes: the package writes
 * `~/.ai-serve/serve.json`, the monolith writes `~/.ai-agent/serve.json`. The homes come
 * in the order of the priority, so the package wins.
 *
 * @param {object} vscode
 * @param {string[]} dirs
 * @returns {Promise<object|null>}
 */
export async function loadFirstServeRecord(vscode, dirs) {
    for (const dir of Array.isArray(dirs) ? dirs : []) {
        const record = await loadServeRecord(vscode, dir);
        if (record) {
            return record;
        }
    }
    return null;
}

function completeWs(url, token) {
    return `${url}/v1/complete?token=${encodeURIComponent(token)}`;
}

function withPort(url, port) {
    const parsed = new URL(url);
    parsed.port = String(port);
    return parsed.toString().replace(/\/$/, '');
}

/**
 * The HTTP address of a WebSocket address of the bus.
 * @param {string} url
 * @returns {string}
 */
export function httpOf(url) {
    const text = String(url ?? '');
    if (text.startsWith('ws://')) {
        return `http://${text.slice('ws://'.length)}`;
    }
    if (text.startsWith('wss://')) {
        return `https://${text.slice('wss://'.length)}`;
    }
    return text;
}

/**
 * The host of the setting `vext.agent.host`, as the parts of an address.
 *
 * The setting takes what a user writes when he thinks of a machine: `192.168.0.110`,
 * `192.168.0.110:8765`, `U2RE@192.168.0.110` (the user of the machine is not a part of the
 * address of the bus, so it is dropped), `[::1]:8765`, or a whole `ws://…` / `http://…`.
 *
 * @param {string} text
 * @returns {{ host: string, port: number, secure: boolean }|null}
 */
export function parseHostSetting(text) {
    let value = String(text ?? '').trim();
    if (!value) {
        return null;
    }
    if (/^(wss?|https?):\/\//i.test(value)) {
        let parsed;
        try {
            parsed = new URL(value);
        } catch {
            return null;
        }
        const secure = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
        return {
            host: parsed.hostname.replace(/^\[|\]$/g, ''),
            port: Number(parsed.port) || (secure ? 443 : 80),
            secure,
        };
    }
    const at = value.lastIndexOf('@');
    if (at >= 0) {
        value = value.slice(at + 1);
    }
    let host = value;
    let port = 0;
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(value);
    if (bracketed) {
        host = bracketed[1];
        port = Number(bracketed[2]) || 0;
    } else {
        const colon = value.lastIndexOf(':');
        if (colon > 0 && /^\d+$/.test(value.slice(colon + 1))) {
            host = value.slice(0, colon);
            port = Number(value.slice(colon + 1));
        }
    }
    if (!host || /\s/.test(host)) {
        return null;
    }
    return { host, port, secure: false };
}

/**
 * The address of a server on another machine, from the settings.
 *
 * A server on another machine is not in `serve.json` of this one, so the address and the
 * token come from the settings: `vext.agent.host` names the machine, `vext.agent.port` the
 * port (or the port of the host itself), `vext.agent.token` the key. A missing part is an
 * answer with the sentence the panel shows — the extension must not start a server of its
 * own when the user named another machine.
 *
 * @param {{ host?: string, port?: number, token?: string }} settings
 * @returns {object|{ error: string }}
 */
export function resolveRemoteEndpoint(settings) {
    const target = parseHostSetting(settings?.host);
    if (!target) {
        return { error: `vext.agent.host — это не адрес: ${settings?.host ?? ''}` };
    }
    const port = Number.isInteger(settings?.port) && settings.port > 0 && settings.port <= 65535
        ? settings.port
        : target.port;
    if (!port) {
        return { error: 'Для сервера на другой машине нужен порт: vext.agent.port (или host:port).' };
    }
    const token = typeof settings?.token === 'string' ? settings.token.trim() : '';
    if (!token) {
        return { error: 'Для сервера на другой машине нужен токен: vext.agent.token (его печатает `ai-serve status` на машине сервера).' };
    }
    const name = target.host.includes(':') ? `[${target.host}]` : target.host;
    const url = `${target.secure ? 'wss' : 'ws'}://${name}:${port}`;
    return withParts({ url, token, record: null, port: 0 });
}

/**
 * The address of the server: the bus, the token, and the parts of the server that the
 * record names.
 *
 * The record of the package names the HTTP part, the routes of it and the endpoint of
 * the MCP server. The record of the monolith has no such fields, so the addresses are
 * derived from the bus address.
 *
 * @param {{ record: object|null, settings: object, ownPid?: number|null, alive?: boolean }} input
 * @returns {{ url: string, token: string, completeWs: string, httpURL: string,
 *             complete: string, structure: string, mcp: string|null, protocol: string|null }|null}
 */
export function resolveEndpoint({ record, settings, ownPid = null, alive = false }) {
    const port = Number.isInteger(settings?.port) && settings.port > 0 && settings.port <= 65535 ? settings.port : 0;
    const tokenSetting = typeof settings?.token === 'string' ? settings.token : '';
    // A machine named by the user is not this one: the record of this machine has nothing
    // to say about it, and the address and the token come from the settings.
    if (typeof settings?.host === 'string' && settings.host.trim()) {
        const remote = resolveRemoteEndpoint(settings);
        return remote.error ? null : remote;
    }
    const recordOk = Boolean(alive && record && typeof record.url === 'string' && typeof record.token === 'string');
    if (recordOk) {
        const owned = ownPid !== null && ownPid !== undefined && ownPid === record.pid;
        // The port of the setting may point at **another** server: the token of the
        // record belongs to the server of the record, and the server on the port of the
        // setting has a key of its own. So the token and the address must come from the
        // same place — or the server answers `Неверный токен.`
        //
        // The rule is simple: the token of the setting wins, unless the server is the
        // one this extension started — then the record knows the truth.
        const token = !owned && tokenSetting ? tokenSetting : record.token;
        // The parts of the server follow the port: they are the routes of the server of
        // that port.
        const url = port > 0 ? withPort(record.url, port) : record.url.replace(/\/$/, '');
        return withParts({ url, token, record, port });
    }
    if (port > 0 && tokenSetting) {
        const url = `ws://127.0.0.1:${port}`;
        return withParts({ url, token: tokenSetting, record: null, port });
    }
    return null;
}

/**
 * Add the addresses of the parts of the server to the address of the bus.
 * @param {{ url: string, token: string, record: object|null, port: number }} input
 * @returns {object}
 */
function withParts({ url, token, record, port }) {
    const httpURL = record?.httpURL
        ? (port > 0 ? withPort(record.httpURL, port) : record.httpURL.replace(/\/$/, ''))
        : httpOf(url);
    const route = (value, fallback) => {
        if (typeof value !== 'string' || !value) {
            return fallback;
        }
        return port > 0 ? withPort(value, port) : value;
    };
    return {
        url,
        token,
        completeWs: completeWs(url, token),
        httpURL,
        complete: route(record?.complete, `${httpURL}/v1/complete`),
        structure: route(record?.structure, `${httpURL}/v1/structure`),
        mcp: route(record?.mcp, `${httpURL}/mcp`),
        protocol: typeof record?.protocol === 'string' ? record.protocol : null,
    };
}

export const __agentTest = {
    homeDirectory,
    agentHome,
    serveHome,
    homeDirectories,
    parseServeRecord,
    pidAlive,
    loadServeRecord,
    loadFirstServeRecord,
    resolveEndpoint,
    resolveRemoteEndpoint,
    parseHostSetting,
    httpOf,
};
