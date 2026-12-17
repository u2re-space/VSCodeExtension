/**
 * @file src/agent/acp.mjs
 * @module agent/acp
 * @purpose The transport of the Agent Client Protocol: the panel talks to the agent over
 *          the standard protocol, as a child process of the editor.
 *
 *   The Agent Client Protocol is the protocol between an editor and an agent: the editor
 *   starts the agent as a child process and speaks to it over JSON-RPC on stdin and
 *   stdout, one JSON message per line. The server of the house speaks it as well
 *   (`ai-serve acp`), so the panel may use it instead of the bus.
 *
 *   The two transports are not the same, and the difference matters:
 *
 *   | | the bus | ACP |
 *   |---|---|---|
 *   | the tools of the editor | the editor holds them (`processing.claim`) and the server asks the editor to run them | the editor gives the file system (`fs.readTextFile`), and the terminal runs in the process of the server |
 *   | the modes of the work | the commands `ask`, `run`, `chat` | the modes of the server: `code`, `auto`, `ask`, `plan`, `chat` |
 *   | the plan | — | the server publishes the plan of the work |
 *   | the history | the run dies with the socket | the session comes back from the disk (`session/load`) |
 *
 *   So the panel speaks one vocabulary and the transport turns it into the one of its
 *   protocol: the modes of the interface become the commands of the bus and the modes of
 *   the protocol, and the calls of the tools become the events of the run and the updates
 *   of the session.
 *
 *   **The one exception to the rule of the tree.** The rest of the agent code never
 *   touches the disk of Node.js: it goes through `vscode.workspace.fs`, so it works on
 *   `vscode-remote:` and in every host of the editor. This module is the exception: the
 *   protocol of the agent is a stream of lines over the standard input and the standard
 *   output of a child process, and there is no API of the editor that speaks it. The
 *   child is the **agent** — the files of the project it reads come back to the editor
 *   through `fs/read_text_file`, and the editor answers them from the buffer of the
 *   editor, unsaved changes and all.
 *
 * @depends node:child_process
 * @usedBy agent/index
 * @exports createAcpClient, ACP_METHODS, ACP_PROTOCOL_VERSION
 * @ai.tags acp, protocol, transport
 * @ai.hint io
 */

import { spawn } from 'node:child_process';
import { killTree } from '../fs/killtree.ts';

/** The version of the protocol the house speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/**
 * The command of the shell, with the arguments of it quoted.
 *
 * The shell of Windows is `cmd.exe`, and it knows three things the spawn of the standard
 * library does not:
 *
 *   - the **shims** of npm: `ai-serve` is `ai-serve.cmd`, and the spawn of the standard
 *     library looks for the program itself — so `spawn('ai-serve')` fails with `ENOENT`;
 *   - the **quoting** of the paths: a path with spaces in it needs the quotes, and the
 *     spawn of the standard library does not put them;
 *   - the **aliases** of the machine.
 *
 * So the agent starts through the shell, and the shell is given the command in the form
 * it understands: the name of the program when it is a name, and the quoted path when
 * the user pointed at a file.
 *
 * @param {string} command
 * @param {string[]} args
 * @returns {string}
 */
export function shellCommand(command, args = []) {
    const text = String(command ?? '').trim();
    const quoted = text.includes(' ') ? `"${text}"` : text;
    const rest = args.map((item) => {
        const word = String(item ?? '');
        return word.includes(' ') ? `"${word}"` : word;
    });
    return [quoted, ...rest].join(' ');
}

/**
 * The start of the agent, the way the shell of the machine starts it.
 *
 * The transport of the Agent Client Protocol is the one exception of the tree: it
 * speaks over the standard input of a child process, and there is no API of the editor
 * that speaks it. So the child starts through the shell of the machine — the shell
 * knows the shims of npm, and the agent of the house is a shim.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {object} options
 * @returns {object}
 */
export function startAgent(command, args = [], options = {}) {
    if (process.platform !== 'win32') {
        return spawn(command, args, options);
    }
    // The whole command is one string, so the shell parses it — and the arguments of
    // the protocol must not be parsed by it again.
    return spawn(shellCommand(command, args), [], {
        ...options,
        shell: true,
    });
}


/** The methods of the protocol the client uses. */
export const ACP_METHODS = Object.freeze({
    initialize: 'initialize',
    sessionNew: 'session/new',
    sessionLoad: 'session/load',
    sessionResume: 'session/resume',
    sessionList: 'session/list',
    sessionClose: 'session/close',
    sessionPrompt: 'session/prompt',
    sessionCancel: 'session/cancel',
    sessionSetMode: 'session/set_mode',
    sessionSetModel: 'session/set_model',
    sessionUpdate: 'session/update',
    requestPermission: 'session/request_permission',
    fsReadTextFile: 'fs/read_text_file',
    fsWriteTextFile: 'fs/write_text_file',
    terminalCreate: 'terminal/create',
    terminalOutput: 'terminal/output',
    terminalRelease: 'terminal/release',
    terminalWaitForExit: 'terminal/wait_for_exit',
});

/** The kinds of the tools of the protocol. */
const KIND_OF = Object.freeze({
    read: 'read',
    edit: 'write',
    delete: 'write',
    move: 'write',
    search: 'read',
    execute: 'exec',
    think: 'other',
    fetch: 'read',
    switch_mode: 'other',
    other: 'other',
});

/** The words of a tool of the protocol. */
const LABEL_OF = Object.freeze({
    list_files: 'список файлов',
    read_file: 'чтение файла',
    search_files: 'поиск',
    write_file: 'запись файла',
    replace_in_file: 'правка файла',
    delete_file: 'удаление файла',
    copy_path: 'копирование',
    run_command: 'команда',
    run_script: 'скрипт',
    subagent: 'под-агент',
    code_mode: 'программа',
    write_ready: 'готовность к записи',
    ready_write: 'готовность к записи',
    web_rules: 'правила веб-работы',
    web_guidance: 'гайды веб-платформы',
    web_setup: 'подготовка веб-проекта',
    web_check: 'проверка веб-проекта',
});

const labelOf = (name) => LABEL_OF[String(name ?? '')] ?? String(name ?? 'инструмент');

/**
 * The client of the Agent Client Protocol.
 *
 * The client starts the agent as a child process, speaks the protocol over its standard
 * input and its standard output, and turns the notifications of the agent into the
 * messages of the panel — the same messages the bus produces, so the panel does not know
 * which transport it is talking through.
 *
 * @param {{ command?: string, args?: string[], cwd?: string, env?: object,
 *           spawn?: Function, onMessage?: Function, onStatus?: Function,
 *           readTextFile?: Function, writeTextFile?: Function }} options
 *   `readTextFile` — the file system of the editor: `async (path) => string`.
 *   `writeTextFile` — the writing of the editor: `async (path, content) => void`.
 * @returns {{ connect: Function, close: Function, prompt: Function, cancel: Function,
 *             setMode: Function, sessions: Function, isOpen: Function }}
 */
export function createAcpClient({
    command = 'ai-serve',
    args = ['acp'],
    cwd = process.cwd(),
    // The environment of the agent. The house gives it the PATH of the machine as it is
    // now — the caller asks the machine for it, and the answer travels here.
    env = process.env,
    spawn = null,
    readTextFile = null,
    writeTextFile = null,
    onMessage = null,
    onStatus = null,
} = {}) {
    let child = null;
    let sessionId = '';
    let mode = 'auto';
    let counter = 0;
    let buffer = '';
    /** The requests of the client that wait for the answer of the agent. */
    const pending = new Map();
    /** The requests of the agent that wait for the answer of the client. */
    const incoming = new Map();
    /** The calls of the tools, by the id of the call. */
    const calls = new Map();
    /** The tools the agent asked for. */
    const capabilities = {};

    const write = (message) => {
        if (!child || child.killed) {
            return false;
        }
        try {
            child.stdin.write(`${JSON.stringify(message)}\n`);
            return true;
        } catch {
            return false;
        }
    };

    /** A request of the client: the agent answers with the id of it. */
    const ask = (method, params = {}) => new Promise((resolve, reject) => {
        counter += 1;
        const id = `vext-${counter}`;
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`The agent did not answer ${method} in time.`));
        }, 120_000);
        timer.unref?.();
        pending.set(id, {
            resolve: (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            reject: (error) => {
                clearTimeout(timer);
                reject(error);
            },
        });
        if (!write({ jsonrpc: '2.0', id, method, params })) {
            clearTimeout(timer);
            pending.delete(id);
            reject(new Error('The agent is not running.'));
        }
    });

    /**
     * The text of a block of the content.
     *
     * @param {object} content
     * @returns {string}
     */
    const textOf = (content) => {
        if (!content) {
            return '';
        }
        if (typeof content === 'string') {
            return content;
        }
        if (typeof content.text === 'string') {
            return content.text;
        }
        if (Array.isArray(content)) {
            return content.map(textOf).join('');
        }
        return '';
    };

    /**
     * The arguments of a call of a tool, as the text of them.
     *
     * @param {unknown} rawInput
     * @returns {string}
     */
    const argsText = (rawInput) => {
        if (rawInput === undefined || rawInput === null) {
            return '';
        }
        if (typeof rawInput === 'string') {
            return rawInput;
        }
        try {
            return JSON.stringify(rawInput, null, 2);
        } catch {
            return String(rawInput);
        }
    };

    /** The thinking of the turn: it comes in pieces, and it ends when the answer begins. */
    let thought = '';
    let thoughtOpen = false;
    /**
     * The thinking of the turn is over: the panel renders the whole of it as markdown.
     * @returns {void}
     */
    const flushThought = () => {
        if (!thoughtOpen) {
            return;
        }
        onMessage?.({ type: 'reasoningDone', text: thought });
        thought = '';
        thoughtOpen = false;
    };

    /** The updates of the session become the messages of the panel. */
    const onUpdate = (update) => {
        const kind = String(update?.sessionUpdate ?? '');
        if (kind === 'agent_message_chunk') {
            flushThought();
            const text = textOf(update.content);
            if (text) {
                onMessage?.({ type: 'text', text });
            }
            return;
        }
        if (kind === 'agent_thought_chunk') {
            const text = textOf(update.content);
            if (text) {
                // The thinking goes to the panel as the thinking of the bus goes: its own
                // block, open while it comes.
                thought += text;
                onMessage?.({ type: 'reasoning', phase: thoughtOpen ? 'delta' : 'start', text });
                thoughtOpen = true;
            }
            return;
        }
        if (kind === 'tool_call') {
            flushThought();
            const name = String(update.name ?? 'tool');
            const id = String(update.toolCallId ?? '');
            calls.set(id, name);
            onMessage?.({
                type: 'tool',
                phase: 'start',
                callId: id,
                name,
                kind: KIND_OF[String(update.kind ?? 'other')] ?? 'other',
                label: labelOf(name),
                title: String(update.title ?? labelOf(name)),
            });
            return;
        }
        if (kind === 'tool_call_update') {
            const id = String(update.toolCallId ?? '');
            const name = calls.get(id) ?? 'tool';
            if (update.rawInput !== undefined && update.rawInput !== null) {
                onMessage?.({
                    type: 'tool',
                    phase: 'args',
                    callId: id,
                    name,
                    kind: KIND_OF[String(update.kind ?? 'other')] ?? 'other',
                    label: labelOf(name),
                    args: argsText(update.rawInput),
                });
            }
            if (update.status === 'completed' || update.status === 'failed') {
                const ok = update.status !== 'failed';
                onMessage?.({
                    type: 'tool',
                    phase: 'done',
                    callId: id,
                    name,
                    kind: KIND_OF[String(update.kind ?? 'other')] ?? 'other',
                    label: labelOf(name),
                    ok,
                    summary: ok ? 'готово' : 'ошибка',
                    changes: [],
                });
            }
            return;
        }
        if (kind === 'plan' || kind === 'plan_update') {
            const entries = Array.isArray(update.entries) ? update.entries : [];
            const steps = entries
                .map((entry, index) => {
                    const status = String(entry?.status ?? 'pending');
                    return {
                        id: String(entry?.id ?? `step-${index + 1}`),
                        title: String(entry?.content ?? entry?.title ?? '').trim(),
                        status: status === 'completed' ? 'done' : (status === 'failed' ? 'failed' : (status === 'in_progress' ? 'in_progress' : 'pending')),
                        note: '',
                    };
                })
                .filter((step) => step.title);
            if (steps.length) {
                const active = steps.find((step) => step.status === 'in_progress') ?? null;
                onMessage?.({
                    type: 'plan',
                    plan: {
                        order: 'sequential',
                        activeId: active?.id ?? '',
                        explanation: '',
                        steps,
                    },
                });
            }
            return;
        }
        if (kind === 'current_mode_update') {
            mode = String(update.currentModeId ?? mode);
            onMessage?.({ type: 'status', state: 'ready', detail: `режим: ${mode}` });
            return;
        }
        if (kind === 'available_commands_update') {
            const commands = Array.isArray(update.availableCommands) ? update.availableCommands : [];
            const names = commands.map((item) => `/${item.name}`).join(', ');
            if (names) {
                onMessage?.({ type: 'log', level: 'info', text: `Команды агента: ${names}` });
            }
            return;
        }
        if (kind === 'usage_update') {
            onMessage?.({
                type: 'log',
                level: 'info',
                text: `↑ ${Number(update.used ?? 0)} · ${Number(update.size ?? 0)}`,
            });
            return;
        }
        if (kind === 'session_info_update') {
            const title = String(update.title ?? '');
            if (title) {
                onMessage?.({ type: 'log', level: 'info', text: `Сессия: ${title}` });
            }
        }
    };

    /** The message of the agent: an answer, a request or a notification. */
    const onMessageOfAgent = (message) => {
        if (!message || typeof message !== 'object') {
            return;
        }
        if (message.method === ACP_METHODS.sessionUpdate) {
            onUpdate(message.params?.update);
            return;
        }
        // The file system of the editor: the agent asks the **client** for the file, so
        // the unsaved buffer of the editor is what the model sees.
        if (message.method === ACP_METHODS.fsReadTextFile || message.method === ACP_METHODS.fsWriteTextFile) {
            const id = message.id ?? null;
            const params = message.params ?? {};
            const path = String(params.path ?? '');
            const isWrite = message.method === ACP_METHODS.fsWriteTextFile;
            const handler = isWrite ? writeTextFile : readTextFile;
            if (typeof handler !== 'function') {
                write({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32603, message: 'The file system of the editor is not available.' },
                });
                return;
            }
            Promise.resolve(isWrite ? handler(path, String(params.content ?? '')) : handler(path))
                .then((value) => {
                    write({
                        jsonrpc: '2.0',
                        id,
                        result: isWrite ? {} : { content: String(value ?? '') },
                    });
                })
                .catch((error) => {
                    write({
                        jsonrpc: '2.0',
                        id,
                        error: { code: -32603, message: error?.message ?? String(error) },
                    });
                });
            return;
        }
        if (message.method === ACP_METHODS.requestPermission) {
            const params = message.params ?? {};
            const options = Array.isArray(params.options) ? params.options : [];
            const id = String(message.id ?? '');
            incoming.set(id, options);
            onMessage?.({
                type: 'approval',
                requestId: id,
                name: String(params.toolCall?.title ?? params.toolCall?.name ?? 'действие'),
                category: String(params.toolCall?.kind ?? ''),
                preview: '',
                options: options.map((option) => ({
                    id: String(option.optionId ?? ''),
                    label: String(option.name ?? option.optionId ?? ''),
                    kind: String(option.kind ?? ''),
                })),
            });
            return;
        }
        if (message.id !== undefined && message.id !== null) {
            const item = pending.get(String(message.id));
            if (!item) {
                return;
            }
            pending.delete(String(message.id));
            if (message.error) {
                item.reject(new Error(message.error.message ?? 'the agent refused'));
                return;
            }
            item.resolve(message.result ?? {});
        }
    };

    const onData = (chunk) => {
        buffer += String(chunk ?? '');
        for (;;) {
            const index = buffer.indexOf('\n');
            if (index < 0) {
                break;
            }
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) {
                continue;
            }
            let message;
            try {
                message = JSON.parse(line);
            } catch {
                continue;
            }
            onMessageOfAgent(message);
        }
    };

    /** The process of the agent: the standard output of it is the protocol. */
    const start = () => {
        if (child) {
            return;
        }
        try {
            const options = {
                cwd,
                env,
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
            };
            const wanted = Array.isArray(args) ? args.map(String) : ['acp'];
            if (typeof spawn === 'function') {
                // The test brings its own spawn: it must see the command as it is.
                child = spawn(command, wanted, options);
            } else {
                child = startAgent(command, wanted, options);
            }        } catch (error) {
            child = null;
            onStatus?.(error?.message ?? String(error));
            return;
        }
        child.stdout?.setEncoding?.('utf8');
        child.stdout?.on('data', onData);
        child.stderr?.setEncoding?.('utf8');
        child.stderr?.on('data', (chunk) => {
            const text = String(chunk ?? '').trim();
            if (text) {
                onMessage?.({ type: 'log', level: 'info', text });
            }
        });
        child.on('error', (error) => {
            onStatus?.(error?.message ?? String(error));
        });
        child.on('exit', (code) => {
            child = null;
            sessionId = '';
            onStatus?.(`Агент завершился (код ${code ?? 0}).`);
        });
    };

    /**
     * The greeting of the client: the versions and the capabilities of the editor.
     *
     * @returns {Promise<void>}
     */
    const initialize = async () => {
        const answer = await ask(ACP_METHODS.initialize, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            clientCapabilities: {
                fs: { readTextFile: true, writeTextFile: true },
                terminal: true,
            },
            clientInfo: { name: 'vscode', version: '0.3.0' },
        });
        const announced = answer?.agentCapabilities ?? {};
        capabilities.fs = Boolean(announced.promptCapabilities?.embeddedContext);
        capabilities.terminal = true;
    };

    /**
     * Open the session of the conversation.
     *
     * @returns {Promise<void>}
     */
    const openSession = async () => {
        if (sessionId) {
            return;
        }
        const answer = await ask(ACP_METHODS.sessionNew, { cwd, mcpServers: [] });
        sessionId = String(answer?.sessionId ?? '');
        const modes = Array.isArray(answer?.modes?.availableModes) ? answer.modes.availableModes : [];
        const current = String(answer?.modes?.currentModeId ?? '');
        if (current) {
            mode = current;
        }
        if (modes.length) {
            onMessage?.({
                type: 'log',
                level: 'info',
                text: `Режимы агента: ${modes.map((item) => item.id).join(', ')}`,
            });
        }
    };

    return {
        /**
         * Start the agent and open the session.
         *
         * @returns {Promise<void>}
         */
        async connect() {
            start();
            if (!child) {
                return;
            }
            await initialize();
            await openSession();
            onStatus?.('Агент готов.');
        },

        /**
         * Close the session and stop the agent.
         *
         * @returns {Promise<void>}
         */
        async close() {
            for (const item of pending.values()) {
                item.reject(new Error('The agent is gone.'));
            }
            pending.clear();
            if (sessionId) {
                const id = sessionId;
                sessionId = '';
                try {
                    await ask(ACP_METHODS.sessionClose, { sessionId: id });
                } catch {
                    /* the agent is gone */
                }
            }
            if (child) {
                try {
                    killTree(child);
                } catch {
                    /* the agent is gone */
                }
                child = null;
            }
        },

        /**
         * The words of the user.
         *
         * @param {string} text
         * @returns {Promise<void>}
         */
        async prompt(text) {
            if (!child) {
                return;
            }
            if (!sessionId) {
                await openSession();
            }
            if (!sessionId) {
                return;
            }
            try {
                await ask(ACP_METHODS.sessionPrompt, {
                    sessionId,
                    prompt: [{ type: 'text', text: String(text ?? '') }],
                });
            } catch (error) {
                onMessage?.({ type: 'log', level: 'fail', text: error?.message ?? String(error) });
            }
            // The turn is over: the thinking that was still open is closed.
            flushThought();
        },

        /**
         * Stop the turn.
         *
         * @returns {Promise<void>}
         */
        async cancel() {
            if (!child || !sessionId) {
                return;
            }
            try {
                await ask(ACP_METHODS.sessionCancel, { sessionId });
            } catch {
                /* the turn is over */
            }
        },

        /**
         * Change the mode of the session.
         *
         * The session of the conversation is opened here when it is not open yet: the
         * mode belongs to a session, and a session that does not exist has no modes.
         *
         * @param {string} modeId
         * @returns {Promise<void>}
         */
        async setMode(modeId) {
            if (!child) {
                return;
            }
            if (!sessionId) {
                await openSession();
            }
            if (!sessionId) {
                return;
            }
            mode = String(modeId ?? mode);
            try {
                await ask(ACP_METHODS.sessionSetMode, { sessionId, modeId: mode });
            } catch (error) {
                onMessage?.({ type: 'log', level: 'fail', text: error?.message ?? String(error) });
            }
        },

        /**
         * The model of the session.
         *
         * The session keeps everything it has — the conversation, the files, the rights —
         * and the next turn is answered by the model named here.
         *
         * @param {string} model the model from now on
         * @returns {Promise<void>}
         */
        async setModel(model) {
            const wanted = typeof model === 'string' ? model.trim() : '';
            if (!child || !wanted) {
                return;
            }
            if (!sessionId) {
                await openSession();
            }
            if (!sessionId) {
                return;
            }
            try {
                await ask(ACP_METHODS.sessionSetModel, { sessionId, model: wanted });
            } catch (error) {
                onMessage?.({ type: 'log', level: 'fail', text: error?.message ?? String(error) });
            }
        },

        /**
         * The sessions the agent knows.
         *
         * @returns {Promise<object[]>}
         */
        async sessions() {
            if (!child) {
                return [];
            }
            try {
                const answer = await ask(ACP_METHODS.sessionList, { cwd });
                const list = Array.isArray(answer?.sessions) ? answer.sessions : [];
                return list;
            } catch {
                return [];
            }
        },

        /**
         * Whether the agent is running.
         *
         * @returns {boolean}
         */
        isOpen() {
            return Boolean(child);
        },

        /**
         * The id of the session of the conversation.
         *
         * @returns {string}
         */
        session() {
            return sessionId;
        },

        /**
         * Answer the question of the rights of the agent.
         *
         * The protocol asks the client: `session/request_permission` — and the answer is
         * one of the options the agent named. The panel shows them, and the answer goes
         * back with the id of the request.
         *
         * @param {string} requestId
         * @param {string} optionId
         * @returns {boolean}
         */
        permit(requestId, optionId) {
            const key = String(requestId ?? '');
            if (!key || !incoming.has(key)) {
                return false;
            }
            incoming.delete(key);
            write({
                jsonrpc: '2.0',
                id: key,
                result: {
                    outcome: {
                        outcome: 'selected',
                        optionId: String(optionId ?? ''),
                    },
                },
            });
            return true;
        },

        /**
         * The mode of the session.
         *
         * @returns {string}
         */
        mode() {
            return mode;
        },
    };
}
