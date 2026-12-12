import { resolveTempDir, tempEnv } from '../fs/ramdisk.ts';
import { withMachinePath } from '../fs/machine-path.ts';

const APPROVE = new Set(['ask', 'read', 'write', 'all']);

const RECONNECT_SECTIONS = [
    'vext.agent.port',
    'vext.agent.token',
    'vext.agent.host',
    'vext.agent.openaiBaseUrl',
    'vext.agent.openaiApiKey',
    'vext.agent.launch',
    'vext.agent.command',
    'vext.agent.server',
    // The temp of the house is the environment of the server: a new temp is a new
    // server, or the old one keeps the old folder.
    'vext.tempDir',
];

export function shouldReconnectAgent(affectsConfiguration) {
    return RECONNECT_SECTIONS.some((section) => affectsConfiguration(section));
}

/**
 * The servers the extension knows.
 *
 * `ai-serve` is the package `@u2ai/server`, `ai` is the monolith. Both take the same
 * subcommand `serve`, so the difference is the name of the program.
 */
const SERVERS = new Set(['ai-serve', 'ai']);

/** The program of every server. */
const SERVER_PROGRAMS = Object.freeze({
    'ai-serve': 'ai-serve',
    ai: 'ai',
});

/**
 * The model of the completion by default.
 *
 * The completion is a small action — the insertion of a few characters — and the model
 * of the agent is a different one: the agent does the work, the completion answers the
 * caret. So the two are separate, and the completion has its own model.
 *
 * The setting takes **any** name: the server knows the models of its gateways and
 * refuses the names it does not know. A model of a gateway that the house does not know
 * yet still works — the editor has no reason to stand in the way of it. A **group**
 * (`group:small`) or a **family** (`family:gemini`) lets the server pick the member that
 * fits the work.
 */
export const DEFAULT_COMPLETION_MODEL = 'deepseek/deepseek-v4.1-flash';

/**
 * The themes of the agent panel.
 *
 * `native` takes the colours of the theme of the editor: the panel follows the theme of
 * the user without the extension knowing anything about it.
 */
export const PANEL_THEMES = new Set(['native', 'light', 'dark', 'oled']);

/**
 * The policies of the rights of the tools the editor holds.
 *
 * `ask` — the editor asks the user about every writing tool and every command;
 * `write` — the commands go free, the writing tools ask;
 * `all` — everything the editor holds goes free (the server asks about the rest).
 */
export const APPROVAL_POLICIES = new Set(['ask', 'write', 'all']);

export function readAgentSettings(get) {
    const portValue = get('vext.agent.port');
    const port = Number.isInteger(portValue) && portValue >= 0 && portValue <= 65535 ? portValue : 0;
    const debounceValue = get('vext.agent.completion.debounceMs');
    const parsedDebounce = typeof debounceValue === 'number' && Number.isFinite(debounceValue) && debounceValue >= 0 ? debounceValue : 350;
    const debounceMs = Math.max(50, parsedDebounce);
    const approveValue = get('vext.agent.approve');
    const completionValue = get('vext.agent.completion.model');
    // The model of the completion is any text: the server knows the models of its
    // gateways, and the editor has no reason to refuse a name it does not know.
    const completionModel = typeof completionValue === 'string' && completionValue.trim()
        ? completionValue.trim()
        : DEFAULT_COMPLETION_MODEL;
    const serverValue = get('vext.agent.server');
    const commandValue = typeof get('vext.agent.command') === 'string' ? get('vext.agent.command').trim() : '';
    const themeValue = get('vext.agent.panel.theme');
    const policyValue = get('vext.agent.panel.approval');
    const transportValue = get('vext.agent.transport');
    const agentValue = get('vext.agent.model');
    const historyValue = get('vext.agent.terminal.history');
    const visibilityValue = get('vext.agent.terminal.visibility');
    const maxTurnsValue = get('vext.agent.maxTurns');
    const tempDirValue = get('vext.tempDir');
    // The budget of the turns of a run. Zero means the budget of the mode of the panel
    // (`ask` — 8, `plan` — 12, `code` and `auto` — 40, `chat` — 4); a bigger number is
    // the budget itself — the work of a big project needs more turns.
    const maxTurns = Number.isInteger(maxTurnsValue) && maxTurnsValue >= 0 && maxTurnsValue <= 200
        ? maxTurnsValue
        : 0;
    // The model of the agent: empty means the model of the house — the server picks it,
    // and the panel may name another one for a run.
    const model = typeof agentValue === 'string' && agentValue.trim() ? agentValue.trim() : '';
    return {
        port,
        token: typeof get('vext.agent.token') === 'string' ? get('vext.agent.token') : '',
        // The machine of the server, when it is not this one: a Linux window over SSH
        // reaches the server of the Windows machine by its address. Empty means the
        // loopback — the server of this machine, started here or found in serve.json.
        host: typeof get('vext.agent.host') === 'string' ? get('vext.agent.host').trim() : '',
        openaiBaseUrl: typeof get('vext.agent.openaiBaseUrl') === 'string' ? get('vext.agent.openaiBaseUrl') : '',
        openaiApiKey: typeof get('vext.agent.openaiApiKey') === 'string' ? get('vext.agent.openaiApiKey') : '',
        launch: get('vext.agent.launch') === true,
        // The program of the server. Empty means the program of the setting `server`.
        command: commandValue,
        // The server to start: the package, the monolith, or the first one that answers.
        server: SERVERS.has(serverValue) ? serverValue : 'auto',
        approve: APPROVE.has(approveValue) ? approveValue : 'ask',
        completionEnabled: get('vext.agent.completion.enabled') !== false,
        debounceMs,
        completionModel,
        // The model of the agent: empty means the model of the house.
        model,
        // The theme of the panel: `native` follows the theme of the editor.
        theme: PANEL_THEMES.has(themeValue) ? themeValue : 'native',
        // The rights of the tools the editor holds for itself.
        approval: APPROVAL_POLICIES.has(policyValue) ? policyValue : 'ask',
        // The transport of the panel: the bus of the server or the Agent Client Protocol.
        transport: transportValue === 'acp' ? 'acp' : 'bus',
        // The commands of the agent stay out of the history of the system.
        terminalHistory: historyValue === 'persist' ? 'persist' : 'suppress',
        // The visibility of the terminal of the agent: `show`, `hide` or `close`.
        terminalVisibility: ['show', 'hide', 'close'].includes(visibilityValue) ? visibilityValue : 'show',
        // The multiplier of the budget of the turns of the run.
        maxTurns,
        // The temp of the house: the RAM disk of the machine, when it has one. The
        // server and everything under it write their temporary files there, and the disk
        // of the system is not touched.
        tempDir: resolveTempDir(tempDirValue),
    };
}

/**
 * The programs to try, in the order of the attempt.
 *
 * The command of the settings wins: a user with a build of their own points the
 * extension at it. Without a command the server decides: the package first, the
 * monolith after.
 *
 * @param {{ server?: string, command?: string }} settings
 * @returns {string[]}
 */
export function serverCommands(settings) {
    const custom = typeof settings?.command === 'string' ? settings.command.trim() : '';
    if (custom) {
        return [custom];
    }
    const server = SERVERS.has(settings?.server) ? settings.server : 'auto';
    if (server === 'ai-serve') {
        return [SERVER_PROGRAMS['ai-serve']];
    }
    if (server === 'ai') {
        return [SERVER_PROGRAMS.ai];
    }
    return [SERVER_PROGRAMS['ai-serve'], SERVER_PROGRAMS.ai];
}

export function spawnArgs(settings) {
    const args = ['serve'];
    // The shell of the 0.3.0 is a dashboard for a terminal. The extension starts the
    // service in the **headless** mode: the worker owns the ordinary stdout and stderr,
    // and the dashboard of the house is not drawn in the terminal of the editor.
    if (settings.server === 'ai-serve') {
        args.push('--headless');
    }
    if (settings.port > 0) {
        args.push('--port', String(settings.port));
    }
    return args;
}

export function shouldKillSpawnedPid({ ownPid, livePid }) {
    return Number.isInteger(ownPid) && ownPid > 0 && ownPid === livePid;
}

export function launchOutcome({ cancelled, spawnError, found }) {
    if (spawnError) {
        return 'spawn-error';
    }
    if (cancelled) {
        return 'cancelled';
    }
    if (!found) {
        return 'timeout';
    }
    return 'adopt';
}

/**
 * The budget of the turns of a run.
 *
 * A turn is one question of the model to the API. The budget of the mode is the one of
 * the house (`SERVER_MODES` of the server): a question needs a few of them, and the work
 * of a project needs many — the model reads a file, writes another, runs the tests and
 * reads the log of them.
 *
 * The setting `vext.agent.maxTurns` is the budget **itself**, not a multiplier: the user
 * knows his project better than the house does. The setting of `0` leaves the budget of
 * the mode as it is. The budget never goes below the budget of the mode, and never goes
 * above the ceiling of the server (200 turns — `AI_SERVE_MAX_TURNS`).
 *
 * @param {unknown} turns the budget of the mode
 * @param {unknown} setting the setting of the user
 * @returns {number|undefined} the budget of the run, or undefined when there is none
 */
export function budgetOfTurns(turns, setting) {
    if (!Number.isSafeInteger(turns) || turns <= 0) {
        return undefined;
    }
    // The setting of the user is the budget — but only when it is bigger than the
    // budget of the mode: a smaller one would cut the work short.
    if (!Number.isSafeInteger(setting) || setting <= 0) {
        return turns;
    }
    return Math.min(200, Math.max(turns, setting));
}

/**
 * The environment of the server the extension starts.
 *
 * The server is a **child of the editor**, and the keys of the house live in the
 * environment of the machine: `ROUTERAI_API_KEY` names the key of the gateway of the
 * house, and the config of the house names it as the key of its backend
 * (`{"baseURL": "https://routerai.ru/api/v1", "env": "ROUTERAI_API_KEY"}`).
 *
 * So the environment of the server is the environment of the machine — the base of it,
 * not a replacement of it. An empty base took the keys away: the server found no key
 * for the gateway of the house, took the next backend, and answered with `401` — and
 * the model, which got nothing but errors, kept asking until the budget of the turns
 * was gone.
 *
 * The settings of the editor win over the environment: `vext.agent.openaiBaseUrl` and
 * `vext.agent.openaiApiKey` are the answer of the user, and they are put into the
 * environment of the server.
 *
 * The **temp of the house** goes there too: the server and everything under it write
 * their temporary files into the RAM disk of the machine, and the SSD of the user is not
 * worn out by a run.
 *
 * @param {object} baseEnv the environment of the machine
 * @param {object} settings
 * @returns {object}
 */
export async function spawnEnv(baseEnv, settings) {
    // The PATH of the machine as it is **now**: the extension host was started when the
    // editor started, and a program installed after it is not in the PATH it holds. The
    // server has to see the machine, and not the machine of the morning of the session.
    //
    // The question goes to the machine in the background: the editor is one thread, and it
    // must not stand still while the machine answers.
    const env = { ...(await withMachinePath(baseEnv ?? {})) };
    if (settings.openaiBaseUrl) {
        env.OPENAI_BASE_URL = settings.openaiBaseUrl;
    }
    if (settings.openaiApiKey) {
        env.OPENAI_API_KEY = settings.openaiApiKey;
    }
    return { ...env, ...tempEnv(settings.tempDir) };
}
