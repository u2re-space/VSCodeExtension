/**
 * @file src/agent/protocol.mjs
 * @module agent/protocol
 * @purpose The frames of the bus `ai-serve` of the server 0.3.0 and the vocabulary of the panel.
 *
 *   The protocol of the bus is version `0.4`. The client says `hello` with the token and the
 *   name of the editor, and the server answers with `ready` — the frame carries the version
 *   of the protocol and the runs that are already going.
 *
 *   Two lists of the protocol are closed, and the extension has to follow them exactly:
 *
 *   - the **tools of the editor**: the server publishes them under the name with the prefix
 *     of the client (`vscode__read_file`), and the model may call any of them;
 *   - the **tools the editor may hold for a run**: `processing.claim` is checked against the
 *     list of the server, and a name outside it is an error, not a silence.
 *
 *   The names of the second list are the names of the **catalog of the server**: the model
 *   asks for `replace_in_file`, and an editor that holds `replace_text` never runs it. So
 *   the names of the claim are the names of the catalog — one list, one truth.
 *
 * @depends none
 * @usedBy agent/bus, agent/processing, agent/index, agent/html
 * @exports FULL_BYTES, JSON_BYTES, CLIENT_NAME, CLIENT_TOOLS, PROCESSABLE, TOOL_CATEGORIES,
 *          helloFrame, toolsRegisterFrame, toolCallRequest, claimFrames, toolResultFrame,
 *          submissionFrame, approveFrame, answerFrame, runTitle, isOwnRun, panelMessageFromEvent,
 *          panelMessageFromHub, toolKindOf, toolLabelOf
 * @ai.tags protocol, bus, frames
 * @ai.hint pure
 */

/** The version of the protocol the extension speaks. */
export const PROTOCOL_VERSION = '0.4';

/** A document up to this size goes to the model whole. */
export const FULL_BYTES = 262144;

/** A completion frame bigger than this shrinks the window of the file. */
export const JSON_BYTES = 900000;

/** The radii of the window around the cursor: the lines above and below it. */
const RADII = [[200, 50], [100, 25], [50, 12], [25, 6], [12, 3], [6, 1], [0, 0]];

export function nextDelay(previous) {
    const current = Number(previous) || 0;
    if (current <= 0) {
        return 2000;
    }
    return Math.min(current * 2, 30000);
}

export function approveFrame(requestId, decision) {
    return { type: 'approve', requestId, decision };
}

export function answerFrame(requestId, text) {
    return { type: 'answer', requestId, text: String(text ?? '') };
}

/**
 * The names of the tools the editor may hold for a run.
 *
 * The old name of the monolith of the version 0.2 goes to the one of the catalog: the
 * server maps it itself (`TOOL_ALIASES`), and the editor does the same — so there is
 * one implementation of the tool and one name in the catalog of the editor.
 *
 * @type {ReadonlyArray<string>}
 */
export const PROCESSABLE = Object.freeze([
    'copy_path',
    'delete_file',
    'list_files',
    'read_file',
    'replace_in_file',
    'replace_text',
    'run_command',
    'run_script',
    'search_files',
    'write_file',
]);

/** The name of a tool of the catalog: the old name goes to the new one. */
export const TOOL_ALIASES = Object.freeze({ replace_text: 'replace_in_file' });

/**
 * The categories of the tools of the editor.
 *
 * The category decides the question of the rights: the reading tools go free, the writing
 * ones ask, the commands ask more. The names are the categories of the server.
 */
export const TOOL_CATEGORIES = Object.freeze({
    list_files: 'read',
    read_file: 'read',
    search_files: 'read',
    write_file: 'write',
    replace_in_file: 'write',
    delete_file: 'write',
    copy_path: 'write',
    run_command: 'exec',
    run_script: 'exec',
});

/**
 * The name of the editor on the bus.
 *
 * The server puts the name of the client in front of the name of every tool of it, so
 * two clients may have a tool with the same name: the tool `read_file` of the editor
 * `vscode` is `vscode__read_file`.
 */
export const CLIENT_NAME = 'vscode';

/**
 * The tools the editor publishes to the bus.
 *
 * The list is the catalog of the editor: the file system of the workspace and the
 * terminal of the editor. The server shows the list in the MCP server, so another
 * system may use the editor as the source of its own tools.
 *
 * The names are the names of the tools of the editor itself: the server adds the name
 * of the client, and the server asks the editor to run a tool with the name it
 * published.
 *
 * @type {ReadonlyArray<{ name: string, description: string, parameters: object, category: string }>}
 */
export const CLIENT_TOOLS = Object.freeze([
    {
        name: 'list_files',
        description: 'The files and the directories of a path of the workspace of the editor.',
        category: 'read',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The path, relative to the root of the workspace.' },
                depth: { type: 'integer', description: 'How deep the listing goes, from 1 to 6.' },
                include_hidden: { type: 'boolean', description: 'The hidden files are in the list too.' },
            },
        },
    },
    {
        name: 'read_file',
        description: 'A text file of the workspace of the editor, with the numbered lines. Use start_line and end_line for a big file — a file of a thousand lines does not have to be read whole.',
        category: 'read',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The path, relative to the root of the workspace.' },
                start_line: { type: 'integer', description: 'The first line of the range.' },
                end_line: { type: 'integer', description: 'The last line of the range.' },
            },
            required: ['path'],
        },
    },
    {
        name: 'search_files',
        description: 'The files of the workspace of the editor that hold a string or a regular expression.',
        category: 'read',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'The text or the regular expression to find.' },
                path: { type: 'string', description: 'The path, relative to the root of the workspace.' },
                regex: { type: 'boolean', description: 'The query is a regular expression.' },
                inContent: { type: 'boolean', description: 'The text of the files is searched. False = the paths are matched.' },
                glob: { type: 'string', description: 'The names of the files to search in, like `*.scss` or `**/*.tsx`. `{a,b}` is a list of alternatives (`*.{ts,svelte}`), a comma joins patterns, a leading `!` excludes files (`!tests/**`).' },
            },
            required: ['query'],
        },
    },
    {
        name: 'write_file',
        description: 'Create or overwrite a file of the workspace of the editor. The text is checked before it is written: a JSON that does not parse, an unclosed bracket or string, an `@use` of an ordinary CSS file are refused with the line of the mistake, and the file is not written.',
        category: 'write',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The path, relative to the root of the workspace.' },
                content: { type: 'string', description: 'The text of the file.' },
                overwrite: { type: 'boolean', description: 'The file may be overwritten.' },
                force: { type: 'boolean', description: 'Write the text without the check (a fixture, a generated file).' },
            },
            required: ['path', 'content'],
        },
    },
    {
        name: 'replace_in_file',
        description: 'Replace a fragment of a file of the workspace of the editor. The search must be a unique fragment of the file unless all is true; a search with other line endings or another indentation than the file is matched when the result is unambiguous, and the file keeps its line endings. A failed replace answers with the piece of the file around the closest place — use the exact lines and numbers of that answer.',
        category: 'write',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The path, relative to the root of the workspace.' },
                search: { type: 'string', description: 'The text to replace.' },
                replacement: { type: 'string', description: 'The text to put instead.' },
                all: { type: 'boolean', description: 'Every occurrence is replaced, not the first one.' },
            },
            required: ['path', 'search', 'replacement'],
        },
    },    {
        name: 'delete_file',
        description: 'Delete a file of the workspace of the editor.',
        category: 'write',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The path, relative to the root of the workspace.' },
            },
            required: ['path'],
        },
    },
    {
        name: 'copy_path',
        description: 'Copy a file or a tree of the workspace of the editor.',
        category: 'write',
        parameters: {
            type: 'object',
            properties: {
                source: { type: 'string', description: 'The path of the source, relative to the root of the workspace.' },
                destination: { type: 'string', description: 'The path of the destination, relative to the root of the workspace.' },
            },
            required: ['source', 'destination'],
        },
    },
    {
        name: 'run_command',
        description: 'Run a command in the terminal of the editor. The command is the command of the shell named below — write the syntax of that shell, not of another one. Without the name the shell of the terminal of the user answers, and the command may fail. `target` says **where** it runs: `host` (the default) is the machine of this window, `server` is the machine of the agent server, `remote` is an SSH host named in `host`. On another machine the command runs in the shell of the login of that machine (bash on Linux), and `cwd` is a path of that machine.',
        category: 'exec',
        parameters: {
            type: 'object',
            properties: {
                command: { type: 'string', description: 'The line of the command.' },
                cwd: { type: 'string', description: 'The working directory, relative to the root of the workspace (a path of the target machine for `server` and `remote`).' },
                shell: { type: 'string', description: 'The interpreter: powershell, pwsh, cmd, bash, sh or zsh. Null = the shell of the machine of the user.' },
                target: { type: 'string', description: 'Where the command runs: host (the machine of this window, the default), server (the machine of the agent server) or remote (the SSH host of `host`).' },
                host: { type: 'string', description: 'The SSH host for target=remote: user@host, host:port or an alias of ~/.ssh/config.' },
                timeout_seconds: { type: 'number', description: 'How long the command may run.' },
            },
            required: ['command'],
        },
    },
    {
        name: 'run_script',
        description: 'Run a script of the workspace of the editor in the terminal of the editor. A script is a file of this machine: it runs here, and `target` other than host is refused.',
        category: 'exec',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The path of the script, relative to the root of the workspace.' },
                args: { type: 'array', items: { type: 'string' }, description: 'The arguments of the script.' },
                cwd: { type: 'string', description: 'The working directory, relative to the root of the workspace.' },
                shell: { type: 'string', description: 'The interpreter: powershell, pwsh, cmd, bash, sh or zsh.' },
                target: { type: 'string', description: 'Where the script runs: only host — a script of this machine is not on another one.' },
                timeout_seconds: { type: 'number', description: 'How long the script may run.' },
            },
            required: ['path'],
        },
    },
]);

/**
 * The frame that opens the talk with the server.
 *
 * The name of the client is in the frame: the server puts it in front of the names of
 * the tools of the client. The version of the protocol goes with it: the server answers
 * with the version it speaks, and the extension knows what to expect.
 *
 * @param {string} token
 * @param {string} [protocol]
 * @returns {object}
 */
export function helloFrame(token, protocol = PROTOCOL_VERSION) {
    return {
        type: 'hello',
        role: 'client',
        token: String(token ?? ''),
        name: CLIENT_NAME,
        protocol: String(protocol ?? PROTOCOL_VERSION),
    };
}

/**
 * The frame that publishes the tools of the editor.
 *
 * The list replaces the list the server had: a client that changes its catalog
 * publishes it again.
 *
 * @param {Array<{ name: string, description?: string, parameters?: object }>} [tools]
 * @returns {object}
 */
export function toolsRegisterFrame(tools = CLIENT_TOOLS) {
    const list = [];
    for (const tool of Array.isArray(tools) ? tools : []) {
        const name = typeof tool?.name === 'string' ? tool.name.trim() : '';
        if (!name) {
            continue;
        }
        list.push({
            name,
            description: typeof tool.description === 'string' ? tool.description : '',
            parameters: tool.parameters && typeof tool.parameters === 'object' && !Array.isArray(tool.parameters)
                ? tool.parameters
                : { type: 'object', properties: {} },
        });
    }
    return { type: 'tools.register', tools: list };
}

/**
 * The catalog of the tools of the editor, with the **real** shell of the machine in it.
 *
 * The model writes the commands of the shell it knows — and it does not know the shell
 * of the user. So the description of the tool names it: the model writes the syntax of
 * that shell, and the command does not fail with «out-file: Could not find a part of the
 * path 'C:\dev\null'».
 *
 * @param {string} shell the shell of the machine of the user
 * @returns {Array<{ name: string, description: string, parameters: object, category: string }>}
 */
export function clientToolsFor(shell) {
    const name = String(shell ?? '').trim();
    const known = ['powershell', 'pwsh', 'cmd', 'bash', 'sh', 'zsh'].includes(name) ? name : '';
    return CLIENT_TOOLS.map((tool) => {
        if (tool.name !== 'run_command' && tool.name !== 'run_script') {
            return tool;
        }
        const properties = { ...tool.parameters.properties };
        properties.shell = {
            type: 'string',
            description: known
                ? `The interpreter: powershell, pwsh, cmd, bash, sh or zsh. The shell of this machine is **${known}** — write the syntax of it (a command of another shell fails).`
                : 'The interpreter: powershell, pwsh, cmd, bash, sh or zsh.',
        };
        // The words about the machine stay: the shell of the window is one thing, the
        // machines the command may run on are another.
        const where = tool.name === 'run_command'
            ? ' `target` says where it runs: `host` (the default) is the machine of this window, `server` is the machine of the agent server, `remote` is the SSH host of `host`; on another machine the command runs in the shell of the login of that machine.'
            : ' A script is a file of this machine: it runs here.';
        return {
            ...tool,
            description: known
                ? `${tool.name === 'run_command' ? 'Run a command' : 'Run a script of the workspace'} in the terminal of the editor. The shell of this machine is **${known}**: the command must be the command of that shell.${where}`
                : tool.description,
            parameters: { ...tool.parameters, properties },
        };
    });
}

/**
 * The request of the server to run a tool of the editor.
 *
 * The server sends it when another system calls a tool of the editor through the MCP
 * server of the package. The editor answers with `tool.result`.
 *
 * @param {object} frame
 * @returns {{ requestId: string, name: string, args: object }|null}
 */
export function toolCallRequest(frame) {
    if (!frame || frame.type !== 'tool.call') {
        return null;
    }
    const requestId = typeof frame.requestId === 'string' ? frame.requestId : '';
    const name = typeof frame.name === 'string' ? frame.name.trim() : '';
    if (!requestId || !name) {
        return null;
    }
    const args = frame.arguments && typeof frame.arguments === 'object' && !Array.isArray(frame.arguments)
        ? frame.arguments
        : {};
    return { requestId, name, args };
}

/**
 * The title of a run: the server builds it from the command and the prompt.
 *
 * @param {string} command
 * @param {string} prompt
 * @returns {string}
 */
export function runTitle(command, prompt) {
    return `${command} ${prompt}`.trim().slice(0, 200);
}

/**
 * Is the run the one this client has started?
 *
 * A run of another client belongs to another client: the tools of it stay with it. The
 * title and the folder tell the runs apart.
 *
 * @param {object} run
 * @param {{ command: string, prompt: string, cwd: string }|null} submitted
 * @returns {boolean}
 */
export function isOwnRun(run, submitted) {
    if (!run || !submitted) {
        return false;
    }
    if (typeof run.title === 'string' && run.title !== runTitle(submitted.command, submitted.prompt)) {
        return false;
    }
    if (typeof run.cwd === 'string' && run.cwd !== submitted.cwd) {
        return false;
    }
    return true;
}

const CHANGE_OPS = new Set(['create', 'overwrite', 'edit', 'delete']);

export function claimFrames(runs) {
    if (!Array.isArray(runs)) {
        return [];
    }
    const frames = [];
    for (const run of runs) {
        if (!run || run.source !== 'client' || run.status !== 'running' || typeof run.id !== 'string' || run.id === '') {
            continue;
        }
        frames.push({ type: 'processing.claim', runId: run.id, tools: PROCESSABLE.slice() });
    }
    return frames;
}

export function toolResultFrame(requestId, result) {
    const error = result && typeof result.error === 'string' ? result.error.trim() : '';
    if (!result || error) {
        const frame = { type: 'tool.result', requestId, error: error || 'Ошибка инструмента.' };
        // **Провал инструмента — с его выводом.** Инструмент, который не смог записать
        // файл, знает, что в файле: его вывод несёт это знание модели, и она правит
        // дальше без чтения. Без вывода провал — это только «не вышло».
        if (typeof result?.output === 'string' && result.output.trim()) {
            frame.output = result.output;
        }
        return frame;
    }
    const frame = {
        type: 'tool.result',
        requestId,
        output: typeof result.output === 'string' ? result.output : '',
        summary: typeof result.summary === 'string' ? result.summary : '',
    };
    if (Array.isArray(result.changes)) {
        const changes = [];
        for (const item of result.changes) {
            if (!item || typeof item.path !== 'string' || !CHANGE_OPS.has(item.op)) {
                continue;
            }
            changes.push({ op: item.op, path: item.path });
            if (changes.length >= 100) {
                break;
            }
        }
        if (changes.length) {
            frame.changes = changes;
        }
    }
    return frame;
}

/**
 * The frame that starts a run.
 *
 * The list of the fields of the frame is closed on the side of the server: a field it does
 * not know is an error, not a silence (`validateStart` of the decoder). So the frame
 * carries only what the protocol allows: the command, the prompt, the folder, the mode of
 * the rights, the tools the editor holds, the model the user chose and the attachments.
 *
 * The mode of the work is **not** a field of the frame: the bus of the 0.3.0 has no modes
 * — it has the commands `ask`, `run`, `chat` and `image`, and the transport of the panel
 * turns a mode of the interface into one of them.
 *
 * @param {{ command: string, prompt: string, cwd: string, approve: string, model?: string, maxTurns?: number, attachments?: object[] }} input
 * @returns {object}
 */
export function startFrame({ command, prompt, cwd, approve, model, maxTurns, attachments, effort, summary, continue: continues }) {
    const frame = {
        type: 'start',
        command,
        prompt,
        cwd,
        approve,
        processing: PROCESSABLE.slice(),
    };
    // The model of the run: the user chose it in the panel, and the house keeps its own
    // model when the frame says nothing.
    if (typeof model === 'string' && model.trim()) {
        frame.model = model.trim();
    }
    // The thinking of the run: the effort and the detail of the summary the user asked for
    // in the panel. The frame of the server takes both (`effort`, `summary`), and the
    // house keeps its own when the frame says nothing.
    if (typeof effort === 'string' && effort.trim()) {
        frame.effort = effort.trim();
    }
    if (typeof summary === 'string' && summary.trim()) {
        frame.summary = summary.trim();
    }
    // The budget of the turns: the work of the project needs many of them, and the
    // server has one budget for every run.
    if (Number.isSafeInteger(maxTurns) && maxTurns > 0) {
        frame.maxTurns = maxTurns;
    }
    // The run that this one continues: the server keeps the conversation of a run that
    // stopped, so the work continues from the point where it stopped.
    if (typeof continues === 'string' && continues.trim()) {
        frame.continue = continues.trim();
    }
    // The attachments of the question: the pictures go to `images`, the rest to `files`.
    // The type of every one of them is decided by the bytes, on the side of the server.
    const list = Array.isArray(attachments) ? attachments : [];
    const pictures = list.filter((item) => item?.kind === 'image');
    const files = list.filter((item) => item?.kind !== 'image');
    if (pictures.length) {
        frame.images = pictures.map((item) => ({ name: item.name, mime: item.mime, data: item.data }));
    }
    if (files.length) {
        frame.files = files.map((item) => ({ name: item.name, mime: item.mime, data: item.data }));
    }
    return frame;
}

/**
 * The frames of a submission.
 *
 * A run that is already going is continued with `input` (the chat) or replaced (the work
 * starts again). A submission that arrives before the server is ready waits: the phase
 * `starting` is the answer of the client.
 *
 * @param {{ command: string, prompt: string, cwd: string, approve: string, phase: any, model?: string, maxTurns?: number, attachments?: object[] }} input
 * @returns {{ frames: object[] }|{ error: string }}
 */
export function submissionFrame({ command, prompt, cwd, approve, phase, model, maxTurns, attachments, effort, summary, continue: continues }) {
    if (typeof prompt !== 'string' || prompt.trim() === '') {
        return { error: 'empty' };
    }
    if (phase === 'starting') {
        return { error: 'pending' };
    }
    const running = phase !== null && typeof phase === 'object';
    if (running && phase.runId) {
        const input = { type: 'input', runId: phase.runId, text: prompt };
        const list = Array.isArray(attachments) ? attachments : [];
        const pictures = list.filter((item) => item?.kind === 'image');
        const files = list.filter((item) => item?.kind !== 'image');
        if (pictures.length) {input.images = pictures.map(({ name, mime, data }) => ({ name, mime, data }));}
        if (files.length) {input.files = files.map(({ name, mime, data }) => ({ name, mime, data }));}
        return { frames: [input] };
    }
    if (typeof cwd !== 'string' || cwd.trim() === '') {
        return { error: 'no-workspace' };
    }
    const start = startFrame({ command, prompt, cwd, approve, model, maxTurns, attachments, effort, summary, continue: continues });
    return { frames: [start] };
}

const HEADER_LINE = /^\s*(?:import\s|import\(|export\s+(?:type\s+|interface\s+|\{|\*)|export\s+[\w$]+\s+from\s|const\s+\w+\s*=\s*require\s*\(|[A-Za-z_$][\w$.]*\s*=\s*require\s*\(|using\s|#include\s|package\s|namespace\s|from\s+\S+\s+import\s)/;
const HEADER_NOTE = /^\s*(?:\/\/|\/\*|\*(?:\/|\s|$)|#(?!include\s)\s|--)/;
const HEADER_DIRECTIVE = /^\s*['"]use [\w.]+['"];?\s*$/;

/**
 * Import block above the cursor. Empty when the file does not open with imports.
 * @param {string} text
 * @param {number} cursorLine
 * @returns {string|undefined}
 */
export function completionHeader(text, cursorLine) {
    const lines = String(text ?? '').split('\n');
    const stop = Math.min(Math.max(cursorLine ?? 0, 0), lines.length);
    const header = [];
    let started = false;
    for (let i = 0; i < stop && header.length < 24; i++) {
        const line = lines[i];
        if (HEADER_LINE.test(line)) {
            started = true;
            header.push(line);
            continue;
        }
        const blank = line.trim() === '';
        const note = HEADER_NOTE.test(line) || HEADER_DIRECTIVE.test(line) || line.startsWith('#!');
        if (!started) {
            if (blank) {
                continue;
            }
            if (note) {
                header.push(line);
                continue;
            }
            return undefined;
        }
        if (blank || note) {
            header.push(line);
            continue;
        }
        break;
    }
    if (!started) {
        return undefined;
    }
    while (header.length > 0 && header[header.length - 1].trim() === '') {
        header.pop();
    }
    const joined = header.join('\n').trim();
    if (!joined) {
        return undefined;
    }
    return joined.length > 4000 ? joined.slice(0, 4000) : joined;
}

/**
 * The body of the request of the completion.
 *
 * The bridge of the server takes the **whole** file and the true cursor, and the window
 * around the cursor is cut by the server itself (`agent/autocomplete.js`). So the frame
 * holds the document as it is, and the cursor is the place of the caret in it.
 *
 * The frame may name the **model** of the completion: the model of the user is the model
 * of the ghost text, and it is separate from the model of the agent. The server asks its
 * own model when the frame says nothing.
 *
 * The extra context of the old protocol — the diagnostics, the references, the header —
 * is not a part of the contract of the 0.3.0 any more: the bridge reads only `content`,
 * `cursor`, `path`, `language` and `model`. So the frame carries only what it reads.
 *
 * @param {{ id: string, language: string, path: string|undefined, content: string, cursor: { line: number, character: number }, model?: string }} input
 * @returns {object|null}
 */
export function completionRequest({ id, language, path: filePath, content, cursor, model }) {
    const text = String(content ?? '');
    if (!text) {
        return null;
    }
    const line = Math.max(0, cursor?.line ?? 0);
    const character = Math.max(0, cursor?.character ?? 0);
    const body = {
        type: 'complete',
        id,
        language,
        content: text,
        cursor: { line, character },
    };
    if (filePath) {
        body.path = filePath;
    }
    if (typeof model === 'string' && model.trim()) {
        body.model = model.trim();
    }
    return body;
}

export function acceptCompletion(expectedId, message) {
    if (!message || message.type !== 'completion') {
        return null;
    }
    if (message.id !== expectedId) {
        return null;
    }
    if (typeof message.text !== 'string' || message.text === '') {
        return null;
    }
    return message.text;
}

/**
 * The kind of a tool of the editor: the icon and the colour of the card.
 *
 * @param {string} name
 * @returns {string} one of `read`, `write`, `exec`, `other`
 */
export function toolKindOf(name) {
    const category = TOOL_CATEGORIES[String(name ?? '')];
    if (String(name ?? '') === 'write_ready' || String(name ?? '') === 'ready_write') {
        return 'write';
    }
    if (String(name ?? '') === 'update_plan') {
        return 'read';
    }
    if (String(name ?? '') === 'web_rules' || String(name ?? '') === 'web_guidance' || String(name ?? '') === 'web_check') {
        return 'read';
    }
    if (String(name ?? '') === 'web_setup') {
        return 'write';
    }
    if (category === 'read') {
        return 'read';
    }
    if (category === 'write') {
        return 'write';
    }
    if (category === 'exec') {
        return 'exec';
    }
    return 'other';
}

/**
 * The word of a tool of the editor: what the card of the call shows.
 *
 * @param {string} name
 * @returns {string}
 */
export function toolLabelOf(name) {
    const text = String(name ?? '').trim();
    if (!text) {
        return 'инструмент';
    }
    const words = {
        list_files: 'список файлов',
        read_file: 'чтение файла',
        search_files: 'поиск',
        write_file: 'запись файла',
        replace_in_file: 'правка файла',
        delete_file: 'удаление файла',
        copy_path: 'копирование',
        run_command: 'команда',
        run_script: 'скрипт',
        view_image: 'просмотр картинки',
        write_ready: 'готовность к записи',
        ready_write: 'готовность к записи',
        update_plan: 'план и прогресс',
        web_rules: 'правила веб-работы',
        web_guidance: 'гайды веб-платформы',
        web_setup: 'подготовка веб-проекта',
        web_check: 'проверка веб-проекта',
    };
    return words[text] ?? text;
}

/**
 * The plan of a run, cleaned for the panel.
 *
 * The plan comes from the model through the server, so it is not trusted: the statuses
 * are a closed list, the strings are bounded, and a plan without steps is nothing.
 *
 * @param {unknown} plan
 * @returns {{ order: string, activeId: string, explanation: string, steps: Array<{ id: string, title: string, status: string, note: string }> }|null}
 */
export function normalizePlan(plan) {
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
        return null;
    }
    const source = plan;
    const steps = [];
    for (const step of Array.isArray(source.steps) ? source.steps.slice(0, 60) : []) {
        if (!step || typeof step !== 'object') {
            continue;
        }
        const title = String(step.title ?? '').trim().slice(0, 400);
        if (!title) {
            continue;
        }
        const raw = String(step.status ?? '').trim();
        const status = ['pending', 'in_progress', 'done', 'failed', 'skipped'].includes(raw) ? raw : 'pending';
        steps.push({
            id: String(step.id ?? '').trim().slice(0, 60),
            title,
            status,
            note: String(step.note ?? '').trim().slice(0, 400),
        });
    }
    if (!steps.length) {
        return null;
    }
    return {
        order: source.order === 'graph' ? 'graph' : 'sequential',
        activeId: typeof source.activeId === 'string' ? source.activeId : '',
        explanation: String(source.explanation ?? '').trim().slice(0, 800),
        turnLimit: Number.isSafeInteger(source.turnLimit) ? source.turnLimit : 0,
        steps,
    };
}

/**
 * The event of a run becomes a line of the panel.
 *
 * The server of the 0.3.0 publishes the life of the call of a tool as
 * `tool.call.start`, `tool.args.done` and `tool.call.done`. The old names
 * (`tool.exec.*`) are still read, so an older server keeps working.
 *
 * @param {object} event
 * @returns {object|null}
 */
export function panelMessageFromEvent(event) {
    if (!event || typeof event.type !== 'string') {
        return null;
    }
    if (event.type === 'text.delta') {
        return { type: 'text', text: String(event.text ?? '') };
    }
    if (event.type === 'text.done') {
        // The answer of the model is over: the panel renders the whole of it as the
        // markdown of it.
        return { type: 'textDone', text: String(event.text ?? '') };
    }
    if (event.type === 'tool.call.start' || event.type === 'tool.exec.start') {
        const name = String(event.name ?? 'tool');
        return {
            type: 'tool',
            phase: 'start',
            callId: String(event.callId ?? event.id ?? ''),
            name,
            kind: toolKindOf(name),
            label: toolLabelOf(name),
            title: String(event.title ?? toolLabelOf(name)),
        };
    }
    if (event.type === 'tool.args.done') {
        const name = String(event.name ?? 'tool');
        return {
            type: 'tool',
            phase: 'args',
            callId: String(event.callId ?? event.itemId ?? ''),
            name,
            kind: toolKindOf(name),
            label: toolLabelOf(name),
            args: event.arguments ?? null,
        };
    }
    if (event.type === 'tool.call.done' || event.type === 'tool.exec.done') {
        const name = String(event.name ?? 'tool');
        const summary = event.summary || (event.ok ? 'готово' : 'ошибка');
        // The picture of a tool that looks at one (`view_image`): a small copy of it, so
        // the panel shows the picture itself and not the base64 of it.
        const raw = event.preview && typeof event.preview === 'object' ? event.preview : null;
        const preview = raw && typeof raw.data === 'string' && raw.data && typeof raw.mime === 'string'
            ? {
                mime: raw.mime,
                data: raw.data,
                width: Number.isSafeInteger(raw.width) ? raw.width : 0,
                height: Number.isSafeInteger(raw.height) ? raw.height : 0,
                bytes: Number.isSafeInteger(raw.bytes) ? raw.bytes : 0,
                path: typeof raw.path === 'string' ? raw.path : '',
            }
            : null;
        return {
            type: 'tool',
            phase: 'done',
            callId: String(event.callId ?? event.id ?? ''),
            name,
            kind: toolKindOf(name),
            label: toolLabelOf(name),
            ok: event.ok !== false,
            summary: String(summary),
            changes: Array.isArray(event.changes) ? event.changes : [],
            // The output of the tool: what the model saw. Without it the panel shows
            // only "ran the tool" — and the user cannot tell why the agent keeps
            // asking the same thing.
            output: typeof event.output === 'string' ? event.output : '',
            error: typeof event.error === 'string' ? event.error : '',
            preview,
        };
    }
    if (event.type === 'warning') {
        return { type: 'log', level: 'warn', text: String(event.message ?? '') };
    }
    if (event.type === 'model.changed') {
        // The model of the run changed under the work: the panel says so, so the user
        // sees that the work went on with another model.
        const next = String(event.model ?? '');
        const previous = String(event.previous ?? '');
        return {
            type: 'model',
            model: next,
            previous,
            text: previous ? `Модель сменилась: ${previous} → ${next}. Работа продолжается.` : `Модель: ${next}.`,
        };
    }
    if (event.type === 'error') {
        return { type: 'log', level: 'fail', text: String(event.message ?? '') };
    }
    if (event.type === 'image.saved') {
        return { type: 'log', level: 'info', text: `Изображение сохранено: ${event.path}` };
    }
    if (event.type === 'response.done') {
        const usage = event.usage;
        const parts = [];
        if (usage && Number.isFinite(usage.input)) {
            parts.push(`↑ ${usage.input}`);
        }
        if (usage && Number.isFinite(usage.output)) {
            parts.push(`↓ ${usage.output}`);
        }
        if (Number.isFinite(event.costUsd)) {
            parts.push(`${event.costUsd} USD`);
        }
        if (parts.length === 0) {
            return null;
        }
        return { type: 'log', level: 'info', text: parts.join(' · ') };
    }
    if (event.type === 'reasoning.delta' || event.type === 'reasoning.start') {
        // The **thinking** of the model: it is the text of it, and the panel shows it as
        // the markdown of it. The old answer was the status «думает…» — and the words
        // of the thinking were lost.
        return {
            type: 'reasoning',
            phase: event.type === 'reasoning.start' ? 'start' : 'delta',
            text: String(event.text ?? event.delta ?? ''),
            summary: typeof event.summary === 'string' ? event.summary : '',
        };
    }
    if (event.type === 'reasoning.done') {
        // The thinking of the turn is over: the whole of it is rendered as markdown.
        return { type: 'reasoningDone', text: String(event.text ?? '') };
    }
    if (event.type === 'image.progress') {
        return { type: 'status', state: 'ready', detail: 'генерирует изображение…' };
    }
    if (event.type === 'write.ready') {
        // The write gate: the model says it is ready to write the files (or one file in a
        // back request). The panel shows the card of the write.
        return {
            type: 'write',
            phase: 'ready',
            callId: String(event.callId ?? event.id ?? ''),
            purpose: typeof event.purpose === 'string' ? event.purpose : '',
            outputTokens: Number.isSafeInteger(event.outputTokens) ? event.outputTokens : 0,
            maxOutputTokens: Number.isSafeInteger(event.maxOutputTokens) ? event.maxOutputTokens : 0,
            path: typeof event.path === 'string' ? event.path : '',
        };
    }
    if (event.type === 'back.request') {
        return {
            type: 'write',
            phase: 'request',
            callId: String(event.callId ?? event.id ?? ''),
            path: String(event.path ?? ''),
            prompt: String(event.prompt ?? ''),
            purpose: typeof event.purpose === 'string' ? event.purpose : '',
            mode: String(event.mode ?? 'whole'),
            from: Number.isSafeInteger(event.from) ? event.from : 0,
            to: Number.isSafeInteger(event.to) ? event.to : 0,
            maxOutputTokens: Number.isSafeInteger(event.maxOutputTokens) ? event.maxOutputTokens : 0,
            model: typeof event.model === 'string' ? event.model : '',
            escalated: event.escalated === true,
            reason: typeof event.reason === 'string' ? event.reason : '',
        };
    }
    if (event.type === 'back.result') {
        const edits = Array.isArray(event.edits)
            ? event.edits
                .filter((edit) => edit && Number.isSafeInteger(edit.startLine) && Number.isSafeInteger(edit.endLine))
                .slice(0, 20)
                .map((edit) => ({ from: edit.startLine, to: edit.endLine }))
            : [];
        return {
            type: 'write',
            phase: 'result',
            callId: String(event.callId ?? event.id ?? ''),
            path: String(event.path ?? ''),
            ok: event.ok !== false,
            bytes: Number.isSafeInteger(event.bytes) ? event.bytes : 0,
            mode: String(event.mode ?? 'whole'),
            error: typeof event.error === 'string' ? event.error : '',
            edits,
            state: typeof event.state === 'string' ? event.state : '',
            model: typeof event.model === 'string' ? event.model : '',
            escalated: event.escalated === true,
            reason: typeof event.reason === 'string' ? event.reason : '',
        };
    }
    if (event.type === 'plan.updated') {
        // The plan and the progress of the run: the panel shows the steps and their
        // statuses; every new call replaces the shown plan.
        const plan = normalizePlan(event.plan ?? null);
        return plan ? { type: 'plan', plan } : null;
    }
    if (event.type === 'processing.held') {
        const tools = Array.isArray(event.tools) ? event.tools.filter((name) => typeof name === 'string') : [];
        const text = tools.length ? `редактор выполняет: ${tools.join(', ')}` : 'инструменты выполняет агент';
        return { type: 'log', level: 'info', text };
    }
    return null;
}

/**
 * The frame of the bus becomes a line of the panel.
 *
 * @param {object} frame
 * @returns {object|null}
 */
export function panelMessageFromHub(frame) {
    if (!frame || typeof frame.type !== 'string') {
        return null;
    }
    if (frame.type === 'ready') {
        return { type: 'status', state: 'ready', detail: '' };
    }
    if (frame.type === 'error' && frame.code === 'unauthorized') {
        return { type: 'status', state: 'unauthorized', detail: String(frame.message ?? 'Неверный токен.') };
    }
    if (frame.type === 'error' && frame.code === 'bad_request'
        && /requestId is unknown/i.test(String(frame.message ?? ''))) {
        // The answer came after the request was settled (a run that ended, a wait that
        // was over). The server forgot the id; the panel says it quietly instead of
        // flashing a failure of the whole connection.
        return { type: 'log', level: 'info', text: 'Запрос уже закрыт — поздний ответ проигнорирован.' };
    }
    if (frame.type === 'error') {
        return { type: 'status', state: 'error', detail: String(frame.message ?? '') };
    }
    if (frame.type === 'run.started' && frame.run) {
        return { type: 'run', runId: frame.run.id, command: frame.run.command, status: 'started' };
    }
    if (frame.type === 'run.ended') {
        return {
            type: 'run',
            runId: frame.runId,
            status: 'ended',
            exitCode: frame.exitCode,
            result: String(frame.status ?? ''),
        };
    }
    if (frame.type === 'run.event') {
        const inner = panelMessageFromEvent(frame.event);
        if (!inner) {
            return null;
        }
        return { ...inner, runId: frame.runId };
    }
    if (frame.type === 'approval.request') {
        return {
            type: 'approval',
            runId: frame.runId,
            requestId: frame.requestId,
            name: frame.name ?? '',
            category: frame.category ?? '',
            preview: frame.preview ?? '',
        };
    }
    if (frame.type === 'question.request') {
        return { type: 'question', runId: frame.runId, requestId: frame.requestId, question: String(frame.question ?? '') };
    }
    if (frame.type === 'processing.released') {
        const tools = Array.isArray(frame.tools) ? frame.tools.filter((name) => typeof name === 'string') : [];
        const text = tools.length ? `редактор отпустил: ${tools.join(', ')}` : 'редактор отпустил инструменты';
        return { type: 'log', level: 'warn', text };
    }
    return null;
}

export const __agentTest = {
    PROTOCOL_VERSION,
    FULL_BYTES,
    JSON_BYTES,
    nextDelay,
    PROCESSABLE,
    TOOL_CATEGORIES,
    CLIENT_NAME,
    CLIENT_TOOLS,
    claimFrames,
    toolResultFrame,
    submissionFrame,
    startFrame,
    approveFrame,
    answerFrame,
    helloFrame,
    toolsRegisterFrame,
    clientToolsFor,
    toolCallRequest,
    runTitle,
    isOwnRun,
    completionHeader,
    completionRequest,
    acceptCompletion,
    panelMessageFromEvent,
    panelMessageFromHub,
    toolKindOf,
    toolLabelOf,
    normalizePlan,
    RADII,
};
