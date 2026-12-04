const APPROVE = new Set(['ask', 'read', 'write', 'all']);

const RECONNECT_SECTIONS = [
    'vext.agent.port',
    'vext.agent.token',
    'vext.agent.openaiBaseUrl',
    'vext.agent.openaiApiKey',
    'vext.agent.launch',
    'vext.agent.command',
    'vext.agent.server',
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
 * The models of the servers.
 *
 * The first three are the models of the package `@u2ai/server`: the default one and the
 * chain of the fallback. The other ones belong to the monolith.
 *
 * A model may also be named by a **group** of the house (`group:small`) or by a family
 * (`family:gemini`): the server resolves the name itself and picks the member that fits
 * the work. So the list is open — the setting takes any text, and the server refuses
 * the names it does not know.
 */
const COMPLETION_MODELS = new Set([
    'minimax/minimax-m3.1-flash',
    'moonshotai/kimi-k3',
    'moonshotai/kimi-k3.1-pro',
    'google/gemini-4-hydrogen',
    'openai/gpt-5.1',
    'gpt-6-luna',
    'anthropic/claude-haiku-5-5',
    'qwen/qwen3.8-omni-flash',
    'qwen/qwen3.8-flash',
    'z-ai/glm-5.3-flash',
    'x-ai/grok-4.7',
    'gemini-3.8-flash',
    'deepseek/deepseek-v4.1-flash',
]);

/** The model of the server by default. */
export const DEFAULT_COMPLETION_MODEL = 'minimax/minimax-m3.1-flash';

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
    const modelValue = get('vext.agent.completion.model');
    const completionModel = COMPLETION_MODELS.has(modelValue) ? modelValue : DEFAULT_COMPLETION_MODEL;
    const serverValue = get('vext.agent.server');
    const commandValue = typeof get('vext.agent.command') === 'string' ? get('vext.agent.command').trim() : '';
    const themeValue = get('vext.agent.panel.theme');
    const policyValue = get('vext.agent.panel.approval');
    const transportValue = get('vext.agent.transport');
    return {
        port,
        token: typeof get('vext.agent.token') === 'string' ? get('vext.agent.token') : '',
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
        // The theme of the panel: `native` follows the theme of the editor.
        theme: PANEL_THEMES.has(themeValue) ? themeValue : 'native',
        // The rights of the tools the editor holds for itself.
        approval: APPROVAL_POLICIES.has(policyValue) ? policyValue : 'ask',
        // The transport of the panel: the bus of the server or the Agent Client Protocol.
        transport: transportValue === 'acp' ? 'acp' : 'bus',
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

export function spawnEnv(baseEnv, settings) {
    const env = { ...baseEnv };
    if (settings.openaiBaseUrl) {
        env.OPENAI_BASE_URL = settings.openaiBaseUrl;
    }
    if (settings.openaiApiKey) {
        env.OPENAI_API_KEY = settings.openaiApiKey;
    }
    return env;
}
