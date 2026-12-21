import vscodeAPI from '../imports/api.ts';
import { tempEnv } from '../fs/ramdisk.ts';
import { createAcpClient } from './acp.mjs';
import { ATTACHMENT_LIMIT, readAttachment } from './attachments.mjs';
import { createApprovalGate } from './approval.mjs';
import { createBus } from './bus.mjs';
import { createCompleteClient, registerAgentCompletion } from './complete.mjs';
import { createMcpClient } from './mcpclient.mjs';
import { mcpServerConfiguration } from './mcpconfig.mjs';
import { readModelCatalog } from './models.mjs';
import { createWorkspaceIo, defaultShell, executeProcessing } from './processing.mjs';
import { briefRows } from './diff.mjs';
import { createStore } from './store.mjs';
import { agentHome, homeDirectories, loadFirstServeRecord, pidAlive, resolveEndpoint, resolveRemoteEndpoint } from './endpoint.mjs';
import { killTree, killTreeByPid } from '../fs/killtree.ts';
import { AgentViewProvider } from './panel.mjs';
import { budgetOfTurns, launchOutcome, readAgentSettings, serverCommands, shouldKillSpawnedPid, shouldReconnectAgent, spawnArgs, spawnEnv } from './settings.mjs';
import { TOOL_CATEGORIES, normalizePlan } from './protocol.mjs';

/**
 * The category of a tool of the editor.
 *
 * The category decides the rights: the reading tools go free, the writing ones and the
 * commands ask.
 *
 * @param {string} name
 * @returns {string}
 */
const toolCategory = (name) => TOOL_CATEGORIES[String(name ?? '')] ?? 'other';

/**
 * The deadline of the question of the rights.
 *
 * The card of the panel is only visible when the panel is open. So a question that
 * nobody answers must end by itself — or the run waits forever, and the user sees a
 * run that "does nothing".
 *
 * The deadline is **shorter** than the wait of the server for the holder of a tool
 * (`TOOL_REQUEST_TIMEOUT_MS`, 120 seconds): the answer of the editor must reach the
 * server while the server still knows the id of the request. An answer that comes too
 * late is refused by the server — "The requestId is unknown." — and the run goes on
 * with a tool that failed.
 */
const RIGHTS_TIMEOUT_MS = 90_000;

/**
 * The words that mean "continue the work".
 *
 * The user asks to continue when the run stopped at the limit of the turns. The
 * question is short and it is about the work that was stopped — so the editor reads
 * the intent and continues the run instead of starting a new one.
 */
const CONTINUE_WORDS = [
    'продолжи',
    'продолжай',
    'дальше',
    'давай дальше',
    'continue',
    'resume',
    'keep going',
];

/**
 * The run that the question continues — or an empty string, when the question starts
 * a new work.
 *
 * The server keeps the conversation of a run that stopped, so the model sees what it
 * has already done and continues from the point where it stopped. Without it the agent
 * begins from nothing: it reads the whole project again, and the budget of the turns is
 * gone before the work is done.
 *
 * @param {string} prompt the question of the user
 * @param {string} lastRunId the id of the last run of this client
 * @returns {string} the id of the run to continue, or an empty string
 */
export function continuesRun(prompt, lastRunId) {
    const text = String(prompt ?? '').trim().toLowerCase();
    if (!text || !lastRunId) {
        return '';
    }
    // The question must be **about** the work: "продолжи" continues it, and
    // "продолжи работу над кнопкой" continues it too.
    const wanted = CONTINUE_WORDS.some((word) => text.includes(word));
    return wanted ? String(lastRunId) : '';
}

/**
 * The line of the question of the rights: what the tool is about to do.
 *
 * @param {string} name
 * @param {object} args
 * @returns {string}
 */
const previewOf = (name, args) => {
    const text = args && typeof args === 'object' ? args : {};
    if (typeof text.path === 'string') {
        return text.path;
    }
    if (typeof text.source === 'string') {
        return `${text.source} → ${text.destination ?? ''}`;
    }
    if (typeof text.command === 'string') {
        // The machine the command runs on is a part of the question: `ssh user@host` is
        // not the same thing as a command in the terminal of the window.
        const target = typeof text.target === 'string' ? text.target.trim().toLowerCase() : '';
        if (target === 'remote' || target === 'server') {
            const where = target === 'remote' ? (typeof text.host === 'string' && text.host.trim() ? text.host.trim() : 'remote') : 'server';
            return `${where}: ${text.command}`;
        }
        return text.command;
    }
    if (typeof text.query === 'string') {
        return text.query;
    }
    return String(name ?? '');
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const positivePid = (pid) => (Number.isInteger(pid) && pid > 0 ? pid : null);

const missingFile = (error) => error?.code === 'FileNotFound' || error?.code === 'EntryNotFound';

const isWindows = (vscode) => {
    const shell = String(vscode.env?.shell ?? '');
    return shell.includes('\\') || /\.exe$/i.test(shell);
};

const lockUri = (vscode) => vscode.Uri.joinPath(vscode.Uri.file(agentHome()), 'launch.lock');

const readLock = async (vscode, uri) => {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return decoder.decode(bytes).trim();
};

const taskPresentation = (vscode) => ({
    reveal: vscode.TaskRevealKind.Never,
    echo: false,
    focus: false,
    panel: vscode.TaskPanelKind.Dedicated,
    showReuseMessage: false,
    close: true,
});

const runTask = async (vscode, name, execution, onStart, onEnd) => {
    const task = new vscode.Task({ type: execution instanceof vscode.ProcessExecution ? 'process' : 'shell' }, vscode.TaskScope.Global, name, 'U2RE Agent', execution);
    task.presentationOptions = taskPresentation(vscode);
    const started = [];
    const ended = [];
    let executionHandle = null;
    const handle = {
        execution: null,
        pid: null,
        kill() {
            try {
                executionHandle?.terminate();
            } catch {
                /* already gone */
            }
        },
        dispose() {},
    };
    const remember = (bucket, event) => {
        if (!executionHandle || event.execution === executionHandle) {
            bucket.push(event);
        }
    };
    const startSub = vscode.tasks.onDidStartTaskProcess((event) => {
        if (!executionHandle) {
            remember(started, event);
            return;
        }
        if (event.execution === executionHandle && positivePid(event.processId)) {
            handle.pid = event.processId;
            onStart?.(event.processId);
        }
    });
    const endSub = vscode.tasks.onDidEndTaskProcess((event) => {
        if (!executionHandle) {
            remember(ended, event);
            return;
        }
        if (event.execution === executionHandle) {
            onEnd?.(event.exitCode);
        }
    });
    try {
        executionHandle = await vscode.tasks.executeTask(task);
    } catch (error) {
        startSub.dispose();
        endSub.dispose();
        throw error;
    }
    handle.execution = executionHandle;
    handle.dispose = () => {
        startSub.dispose();
        endSub.dispose();
    };
    for (const event of started) {
        if (event.execution === executionHandle && positivePid(event.processId)) {
            handle.pid = event.processId;
            onStart?.(event.processId);
        }
    }
    for (const event of ended) {
        if (event.execution === executionHandle) {
            onEnd?.(event.exitCode);
        }
    }
    return handle;
};

const endPid = async (vscode, pid) => {
    if (!positivePid(pid)) {
        return;
    }
    const execution = isWindows(vscode)
        ? new vscode.ProcessExecution('taskkill', ['/T', '/F', '/PID', String(pid)])
        : new vscode.ProcessExecution('kill', ['-KILL', String(pid)]);
    try {
        const handle = await runTask(vscode, 'stop', execution);
        handle.dispose();
    } catch {
        /* already gone */
    }
};

const killHandle = (proc) => {
    if (!proc) {
        return;
    }
    proc.kill?.();
    proc.dispose?.();
};

const takeLaunchLock = async (vscode) => {
    const uri = lockUri(vscode);
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(agentHome()));
    const marker = String(process.pid);
    const claim = async () => {
        await vscode.workspace.fs.writeFile(uri, encoder.encode(marker));
        const current = await readLock(vscode, uri);
        if (current !== marker) {
            return null;
        }
        return { uri, marker };
    };
    let existing = null;
    try {
        existing = await readLock(vscode, uri);
    } catch (error) {
        if (!missingFile(error)) {
            throw error;
        }
    }
    if (existing !== null) {
        const holder = Number(existing);
        if (Number.isInteger(holder) && pidAlive(holder)) {
            return null;
        }
        try {
            await vscode.workspace.fs.delete(uri);
        } catch {
            return null;
        }
    }
    try {
        return await claim();
    } catch {
        return null;
    }
};

const releaseLaunchLock = async (vscode, lock) => {
    if (!lock) {
        return;
    }
    try {
        const current = await readLock(vscode, lock.uri);
        if (current === lock.marker) {
            await vscode.workspace.fs.delete(lock.uri);
        }
    } catch {
        /* already gone */
    }
};

export async function agent(context) {
    const vscode = await vscodeAPI;
    const views = new Set();
    let ownPid = null;
    let child = null;
    let endpoint = null;
    let completeUrl = '';
    let launchTask = null;
    let launchToken = 0;
    let wakeLaunch = null;
    let spawnWatch = null;
    let completionOffline = false;

    const settingsOf = () => readAgentSettings((key) => vscode.workspace.getConfiguration().get(key));

    /**
     * The memory of the panel: the dialogs of the past and the quick settings.
     *
     * The state of the extension is the place for it — it survives the restart of the
     * editor, and it is written by the host, so it works on a remote machine too.
     */
    const store = createStore(context.globalState);

    /**
     * The dialog that is being written.
     *
     * The panel tells the host what it shows, and the host keeps it: the questions of
     * the user, the answers of the agent and the cards of the tools between them.
     */
    let dialog = null;

    /**
     * The whole patches of the changes of this session.
     *
     * The panel shows the short view of a difference at once, and asks for the whole of it
     * when the user wants to read it. The whole patch stays here — it may be large, and it
     * must not travel to the page until it is asked for. The store is bounded: the patches
     * of the old changes go away, and the panel says so when the user asks for one.
     */
    const patches = new Map();
    let patchCounter = 0;
    const PATCH_LIMIT = 40;

    /**
     * The part of the dialog that the message of the panel makes.
     * @param {object} message
     * @returns {object|null}
     */
    const partOf = (message) => {
        if (!message || typeof message.type !== 'string') {
            return null;
        }
        if (message.type === 'user' && typeof message.text === 'string') {
            return { kind: 'user', text: message.text };
        }
        if (message.type === 'textDone' && typeof message.text === 'string' && message.text.trim()) {
            return { kind: 'agent', text: message.text };
        }
        if (message.type === 'log' && typeof message.text === 'string') {
            return { kind: 'line', level: message.level ?? 'info', text: message.text };
        }
        if (message.type === 'tool' && message.phase === 'done' && message.name) {
            return {
                kind: 'tool',
                name: message.name,
                label: message.label ?? '',
                summary: message.summary ?? '',
                ok: message.ok !== false,
                changes: Array.isArray(message.changes) ? message.changes : [],
            };
        }
        if (message.type === 'reasoningDone') {
            // The thinking of the turn goes into the memory of the dialog: it is the
            // «why» of the answer, and the dialog of the past shows it again.
            const text = String(message.text ?? '').trim();
            return text ? { kind: 'reasoning', text: text.slice(0, 8000) } : null;
        }
        if (message.type === 'plan' && message.plan && typeof message.plan === 'object') {
            // The plan and the progress of the run: the last plan goes into the memory of
            // the dialog, so the dialog of the past shows what the run was doing.
            const plan = normalizePlan(message.plan);
            return plan ? { kind: 'plan', plan } : null;
        }
        if (message.type === 'diff' && typeof message.path === 'string') {
            // The short view of the difference goes into the memory of the dialog: the
            // whole patch may be large, and the state of the extension is not a warehouse.
            return {
                kind: 'diff',
                id: String(message.id ?? ''),
                path: message.path,
                op: String(message.op ?? 'edit'),
                added: Number(message.added) || 0,
                removed: Number(message.removed) || 0,
                rows: Array.isArray(message.rows) ? message.rows : [],
                more: Number(message.more) || 0,
                coarse: message.coarse === true,
                truncated: message.truncated === true,
            };
        }
        if (message.type === 'write' && message.phase === 'result') {
            // The result of the write gate / the back request goes into the memory of the
            // dialog: the panel shows that the file was written (or why it was not) and
            // the new state of the file when it came.
            return {
                kind: 'write',
                callId: String(message.callId ?? ''),
                path: String(message.path ?? ''),
                ok: message.ok !== false,
                bytes: Number.isSafeInteger(message.bytes) ? message.bytes : 0,
                mode: String(message.mode ?? 'whole'),
                error: typeof message.error === 'string' ? message.error : '',
                edits: Array.isArray(message.edits) ? message.edits : [],
                state: typeof message.state === 'string' ? message.state : '',
            };
        }
        return null;
    };

    /** The dialog begins with the question of the user. */
    const beginDialog = (text) => {
        const title = String(text ?? '').trim().slice(0, 80) || 'диалог';
        dialog = {
            id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            title,
            at: new Date().toISOString(),
            parts: [],
        };
    };

    /** The dialog is over: it goes into the memory. */
    const endDialog = async () => {
        if (!dialog) {
            return;
        }
        const finished = dialog;
        dialog = null;
        if (!finished.parts.length) {
            return;
        }
        await store.addDialog(finished);
    };

    const post = (message) => {
        // The trace of the run: the events of it go to the channel of the output, so the
        // user can read what the agent did after the fact.
        traceMessage(message);
        // The dialog of the panel is kept as it goes.
        const part = partOf(message);
        if (part) {
            if (!dialog) {
                beginDialog('');
            }
            // The plan of the run is kept once: every new snapshot replaces the plan part
            // in the dialog instead of growing the memory with a copy per step.
            const last = dialog.parts[dialog.parts.length - 1];
            if (part.kind === 'plan' && last?.kind === 'plan') {
                dialog.parts[dialog.parts.length - 1] = part;
            } else {
                dialog.parts.push(part);
            }
            // The answer of the agent is the end of the dialog.
            if (part.kind === 'agent') {
                void endDialog();
            }
        }
        for (const webview of views) {
            webview.postMessage(message);
        }
    };

    /**
     * Show the difference of a change of a file in the panel.
     *
     * The tool that wrote the file knows the text as it was and the text as it became, and
     * the difference of the two is what the user wants to see: the short view at once, and
     * the whole patch when it is asked for. The difference never goes to the model — the
     * answer of the tool is its `output`, and the frame of the result takes only that.
     *
     * @param {object} result the answer of a tool of the editor
     * @returns {void}
     */
    const publishDiff = (result) => {
        const patch = result?.diff;
        // Nothing changed, or nothing to show: a file that was written as it was.
        if (!patch || !Array.isArray(patch.rows) || (!patch.added && !patch.removed)) {
            return;
        }
        patchCounter += 1;
        const id = `diff-${patchCounter}`;
        patches.set(id, patch);
        while (patches.size > PATCH_LIMIT) {
            patches.delete(patches.keys().next().value);
        }
        const brief = briefRows(patch);
        post({
            type: 'diff',
            id,
            path: patch.path,
            op: patch.op,
            added: patch.added,
            removed: patch.removed,
            rows: brief.rows,
            more: brief.more,
            coarse: patch.coarse === true,
            truncated: patch.truncated === true,
        });
    };

    /**
     * The button of the stop.
     *
     * The server is stopped whatever started it: the user asked for the button, and the
     * button is the way to stop the work. A server that the extension did not start is
     * stopped by its pid — the same way the extension stops its own.
     */
    const showStop = () => {
        post({ type: 'stopVisible', visible: true });
    };

    const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBar.name = 'U2RE Agent';
    statusBar.text = 'U2RE Agent';
    statusBar.show();
    context.subscriptions.push(statusBar);

    const flash = (detail) => {
        statusBar.text = detail;
        post({ type: 'status', state: 'error', detail });
        queueMicrotask?.()?.then?.(() => {
            statusBar.text = 'U2RE Agent';
        });
    };

    /**
     * The question of the rights of a tool.
     *
     * The server of the 0.3.0 trusts the holder of a tool: it asks the user only when
     * the server runs the tool itself. So the editor asks, and the answer of the user
     * goes back to the panel as a card with the buttons of it.
     *
     * The question has a **deadline**. The card of the panel is only visible when the
     * panel is open — and the run of the agent goes on while nobody answers it, so the
     * agent waits and the user sees nothing. A question that nobody answers must end:
     * the tool is refused, the run continues, and the answer of the user comes too late
     * for this run.
     *
     * @param {{ name: string, category: string, preview?: string, title?: string }} request
     * @returns {Promise<string>} the decision of the user
     */
    const askRights = (request) => new Promise((resolve) => {
        const requestId = `vext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        post({
            type: 'approval',
            requestId,
            name: request.name,
            category: request.category,
            preview: request.preview ?? '',
        });
        trace(`the rights are asked: ${request.name} (${request.category})`);
        // The question goes to the editor too: the panel may be closed, and the user
        // must know that the agent is waiting for the answer.
        try {
            vscode.window.showInformationMessage(
                `Агент ждёт разрешения: ${request.name}`,
                'Разрешить',
                'Всегда',
                'Отклонить',
            ).then((choice) => {
                const decision = choice === 'Разрешить'
                    ? 'yes'
                    : choice === 'Всегда'
                        ? 'always'
                        : choice === 'Отклонить'
                            ? 'no'
                            : '';
                if (!decision) {
                    return;
                }
                // The card of the panel is closed too: the question is answered.
                post({ type: 'approvalResolved', requestId, decision });
                const waiter = rightsWaiters.get(requestId);
                if (waiter) {
                    rightsWaiters.delete(requestId);
                    waiter(decision);
                }
            }, () => {});
        } catch {
            /* the editor has no windows */
        }
        const timer = setTimeout(() => {
            if (!rightsWaiters.has(requestId)) {
                return;
            }
            rightsWaiters.delete(requestId);
            trace(`the rights were not answered: ${request.name} — the tool is refused`);
            post({ type: 'approvalResolved', requestId, decision: 'no' });
            resolve('no');
        }, RIGHTS_TIMEOUT_MS);
        rightsWaiters.set(requestId, (decision) => {
            clearTimeout(timer);
            resolve(decision);
        });
    });

    const rightsWaiters = new Map();

    /**
     * The file system of the workspace, with the settings of the agent.
     *
     * The terminal of the agent keeps its commands out of the history of the system —
     * unless the user wants them there.
     *
     * The memory of the run lives here: the file system of the run is **flat** — the
     * memory first, the disk after — and the memory is shared by every tool of the run.
     * So the file system is made **once** for the run, and the preload fills it.
     *
     * @param {string} root
     * @returns {object}
     */
    const workspaceIo = (root) => {
        const io = createWorkspaceIo(vscode, root);
        io.suppressHistory = settingsOf().terminalHistory !== 'persist';
        io.terminalVisibility = settingsOf().terminalVisibility;
        // The temp of the house: the shell of the agent writes its temporary files into
        // the RAM disk of the machine.
        io.tempEnv = tempEnv(settingsOf().tempDir);
        return io;
    };

    /** The file system of the run: one for the whole run, with its memory. */
    let runIo = null;

    /**
     * The file system of the run, with the code of the project in the memory.
     *
     * The preload reads the project into the memory before the run: the manifests of
     * it, the source of it and the docs go first, and the noisy folders are walked
     * past. So the tools of the editor answer from the memory, and the work of the run
     * does not wait for the disk.
     *
     * @param {string} root
     * @returns {Promise<object>}
     */
    const runFileSystem = async (root, fresh = false) => {
        if (runIo && runIo.root === root) {
            if (fresh) {
                // A new run is a new conversation: the notes "already read in this
                // conversation" of the previous run are not true for it. The memory of the
                // files stays (it is checked against the disk on every read).
                runIo.readSeen?.clear();
            }
            return runIo;
        }
        runIo = workspaceIo(root);
        try {
            const card = await runIo.preload();
            trace(`the memory of the run: ${card.files} файлов, ${Math.round(card.bytes / 1024)} КБ, ${card.spilled} на диске`);
        } catch (error) {
            trace(`the preload failed: ${error?.message ?? String(error)}`);
        }
        return runIo;
    };

    /** The gate of the rights: the memory of the decisions of the user. */
    const gate = createApprovalGate({
        ask: async (request) => {
            const policy = settingsOf().approval;
            if (policy === 'all') {
                return 'yes';
            }
            if (policy === 'write' && request.category === 'exec') {
                return 'yes';
            }
            const decision = await askRights(request);
            return decision || 'no';
        },
    });

    const bus = createBus({
        WebSocketImpl: globalThis.WebSocket,
        // The shell of the machine of the user: the catalog of the tools names it, so the
        // model writes the commands of that shell and not of another one.
        shell: defaultShell(vscode),
        onToolRequest: async (frame, cwd, signal) => {
            const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
            const root = typeof cwd === 'string' && cwd.trim() ? cwd : folder;
            if (!root) {
                return executeProcessing(frame, { root: '' }, signal);
            }
            // The file system of the run: one for the whole run, with the memory of it.
            const result = await executeProcessing(frame, await runFileSystem(root), signal);
            // A file that was written: the panel shows what changed in it.
            publishDiff(result);
            return result;
        },
        onApproval: async ({ name, args }) => {
            const category = toolCategory(name);
            const preview = previewOf(name, args);
            return await gate.request({ name, category, preview });
        },
        onMessage: (message) => post(message),
        // The run is over: the questions of the rights that nobody answered are over
        // too. A question that lives after the run ends answers a request the server
        // has already forgotten — "The requestId is unknown." — and the run goes on
        // with a tool that failed.
        onRunEnded: () => {
            for (const [requestId, waiter] of [...rightsWaiters.entries()]) {
                rightsWaiters.delete(requestId);
                waiter('no');
            }
        },
        onStatus: (message) => {
            const detail = message.detail || (message.state === 'ready' ? endpoint?.url : message.state);
            post({ ...message, detail: message.detail || detail });
            if (message.state === 'ready' && endpoint) {
                post({ type: 'status', state: 'ready', detail: endpoint.url });
                if (settingsOf().completionEnabled) {
                    void ensureComplete().catch(() => {});
                }
            }
        },
    });

    const complete = createCompleteClient({
        WebSocketImpl: globalThis.WebSocket,
        onStatus: (detail) => flash(detail),
    });

    // The client of MCP: the editor asks the server of the bus over the route `/mcp`.
    const mcp = createMcpClient({
        onStatus: (detail) => flash(detail),
    });

    /**
     * The transport of the Agent Client Protocol.
     *
     * The second way to talk to the agent of the house: the agent is a child process of
     * the editor and the protocol is the standard one. The panel speaks the same
     * vocabulary either way, so the switch is a setting and nothing else.
     */
    const acp = createAcpClient({
        command: settingsOf().command || 'ai-serve',
        args: ['acp'],
        cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(),
        // The environment of the machine — the keys of the house live in it, and the temp
        // of the house is in it too: the agent of the ACP writes its temporary files into
        // the RAM disk of the machine.
        env: await spawnEnv(process.env, settingsOf()),
        // The file system of the editor: the agent asks the **client** for the file, so
        // the model sees the unsaved buffer and not the file on the disk.
        readTextFile: async (path) => {
            const io = workspaceIo(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '');
            const result = await executeProcessing({ name: 'read_file', args: { path } }, io);
            if (result?.error) {
                throw new Error(result.error);
            }
            return result?.output ?? '';
        },
        writeTextFile: async (path, content) => {
            const io = workspaceIo(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '');
            const result = await executeProcessing({ name: 'write_file', args: { path, content } }, io);
            if (result?.error) {
                throw new Error(result.error);
            }
            // A file that was written: the panel shows what changed in it.
            publishDiff(result);
        },
        onMessage: (message) => post(message),
        onStatus: (detail) => {
            post({ type: 'status', state: 'ready', detail: String(detail ?? '') });
        },
    });

    /** The sentence about a server on another machine that is not configured well. */
    let remoteProblem = null;

    const currentEndpoint = async () => {
        const settings = settingsOf();
        // A machine named by the user is not this one: its address and its token come from
        // the settings, and `serve.json` of this machine says nothing about it.
        if (settings.host) {
            const remote = resolveRemoteEndpoint(settings);
            remoteProblem = remote.error ?? null;
            return remote.error ? null : remote;
        }
        remoteProblem = null;
        const record = await loadFirstServeRecord(vscode, homeDirectories());
        const alive = record ? pidAlive(record.pid) : false;
        return resolveEndpoint({
            record,
            settings: { port: settings.port, token: settings.token },
            ownPid,
            alive,
        });
    };

    const output = vscode.window.createOutputChannel('U2RE Agent');
    context.subscriptions.push(output);

    /**
     * The trace of the run.
     *
     * The panel shows the life of the run, but the panel is a picture: when the agent
     * keeps asking the same thing, the user needs to know **what** it asked and **what**
     * it got back. So every event of the run goes to the channel of the output — the
     * log of the editor keeps it, and the run can be read after the fact.
     *
     * @param {string} text
     * @returns {void}
     */
    const trace = (text) => {
        try {
            output.appendLine(text);
        } catch {
            /* the channel is gone */
        }
    };

    /** The trace of the messages of the panel: the tools, the answers and the errors. */
    const traceMessage = (message) => {
        if (!message || typeof message.type !== 'string') {
            return;
        }
        if (message.type === 'tool') {
            if (message.phase === 'done') {
                trace(`tool ${message.name} ${message.ok ? 'ok' : 'FAILED'} — ${message.summary ?? ''}`);
                if (message.error) {
                    trace(`  the error: ${message.error}`);
                }
                const text = String(message.output ?? '');
                if (text.trim()) {
                    trace(`  the output: ${text.slice(0, 500).replace(/\n/g, ' | ')}`);
                }
            } else if (message.phase === 'start') {
                trace(`tool ${message.name} — the call`);
            }
            return;
        }
        if (message.type === 'textDone') {
            trace(`the answer: ${String(message.text ?? '').slice(0, 300).replace(/\n/g, ' | ')}`);
            return;
        }
        if (message.type === 'log') {
            trace(`log(${message.level ?? 'info'}): ${String(message.text ?? '').slice(0, 300)}`);
            return;
        }
        if (message.type === 'write') {
            // The write gate and the back request: the trace keeps the line of every phase
            // so the channel of the output reads like the log of the work.
            if (message.phase === 'ready') {
                trace(`write gate open${message.purpose ? `: ${message.purpose}` : ''}${message.maxOutputTokens ? ` (budget ${message.maxOutputTokens})` : ''}`);
            } else if (message.phase === 'request') {
                trace(`back request ${message.mode ?? 'whole'} ${message.path ?? ''}${message.model ? ` by ${message.model}${message.escalated ? ' (stronger)' : ''}` : ''}${message.maxOutputTokens ? ` (max ${message.maxOutputTokens} tokens)` : ''}: ${String(message.prompt ?? '').slice(0, 200)}`);
            } else if (message.phase === 'result') {
                trace(`write ${message.ok ? 'ok' : 'FAILED'} ${message.path ?? ''} (${message.bytes ?? 0} bytes)${message.model ? ` by ${message.model}${message.escalated ? ' (stronger)' : ''}` : ''}${message.error ? ` — ${message.error}` : ''}`);
                if (message.state) {
                    trace(`  the state: ${String(message.state).slice(0, 300).replace(/\n/g, ' | ')}`);
                }
            }
            return;
        }
        if (message.type === 'diff') {
            // The change of a file: the trace keeps the short view of it, so the channel
            // of the output reads like the log of the work.
            trace(`diff ${message.op} ${message.path}: +${message.added} −${message.removed}`);
            for (const row of Array.isArray(message.rows) ? message.rows : []) {
                const mark = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ';
                trace(`  ${mark} ${String(row.text ?? '').slice(0, 300)}`);
            }
            if (message.more) {
                trace(`  … and ${message.more} rows more`);
            }
            return;
        }
        if (message.type === 'status') {
            trace(`status ${message.state ?? ''}: ${String(message.detail ?? '')}`);
        }
        if (message.type === 'reasoning') {
            // The thinking streams: the output channel keeps the pieces, so the reasoning
            // of the run is visible in the log of the editor too.
            const piece = String(message.text ?? '');
            if (piece) {
                trace(`  thinking: ${piece.replace(/\n/g, ' | ')}`);
            }
        }
        if (message.type === 'reasoningDone') {
            trace(`the thinking: ${String(message.text ?? '').slice(0, 8000).replace(/\n/g, ' | ')}`);
        }
        if (message.type === 'plan' && message.plan) {
            // The plan and the progress: the output channel reads like the plan of the work.
            const plan = message.plan;
            trace(`plan (${plan.order === 'graph' ? 'dependencies' : 'sequential'})${plan.explanation ? `: ${plan.explanation}` : ''}`);
            for (const step of Array.isArray(plan.steps) ? plan.steps : []) {
                const mark = step.id === plan.activeId ? '>' : (step.status === 'done' ? 'x' : (step.status === 'failed' ? '!' : ' '));
                trace(`  [${mark}] ${step.id}: ${step.title} (${step.status})${step.note ? ` — ${step.note}` : ''}`);
            }
        }
    };

    /**
     * The catalog of the models, read from the server.
     *
     * The list is the one of the house: the MCP server of the package publishes its
     * configuration, and the models, the groups and the families are in it. So the panel
     * never shows a model that the server does not know.
     *
     * @returns {Promise<{ agent: object[], completion: object[], model: string|null }>}
     */
    const modelCatalog = async () => {
        const next = endpoint ?? await currentEndpoint();
        if (!next?.mcp) {
            return { agent: [], completion: [], model: null };
        }
        mcp.connect({ url: next.mcp, token: next.token });
        return await readModelCatalog(mcp);
    };

    /**
     * The attachments of the question.
     *
     * The files come from the disk, so they may be anywhere: the user may attach a file
     * of the workspace and a file from anywhere else. The type of every one of them is
     * decided by the bytes.
     *
     * @param {string[]} paths the paths of the files
     * @returns {Promise<{ added: object[], refused: string[] }>}
     */
    const readAttachments = async (paths) => {
        const added = [];
        const refused = [];
        for (const path of Array.isArray(paths) ? paths : []) {
            const attachment = await readAttachment(vscode, path);
            if (!attachment) {
                refused.push(String(path ?? ''));
                continue;
            }
            if (attachment.bytes > ATTACHMENT_LIMIT) {
                refused.push(attachment.name);
                continue;
            }
            added.push(attachment);
        }
        return { added, refused };
    };

    /**
     * Show the tools of the server and call one of them.
     *
     * The list comes from the MCP server of the package: it holds the tools of the
     * package and the tools of the clients of the bus.
     *
     * @returns {Promise<void>}
     */
    const showServerTools = async () => {
        const next = endpoint ?? await currentEndpoint();
        if (!next?.mcp) {
            vscode.window.showWarningMessage('Сервер агента не запущен.');
            return;
        }
        mcp.connect({ url: next.mcp, token: next.token });
        const tools = await mcp.listTools();
        if (!tools.length) {
            vscode.window.showInformationMessage('У сервера нет инструментов.');
            return;
        }
        const picked = await vscode.window.showQuickPick(tools.map((tool) => ({
            label: tool.name,
            description: typeof tool.description === 'string' ? tool.description : '',
            tool,
        })), { placeHolder: 'Инструменты сервера' });
        if (!picked) {
            return;
        }
        const required = Array.isArray(picked.tool?.inputSchema?.required) ? picked.tool.inputSchema.required : [];
        let args = {};
        if (required.length) {
            const text = await vscode.window.showInputBox({
                prompt: `Аргументы ${picked.label} (JSON)`,
                value: '{}',
            });
            if (text === undefined) {
                return;
            }
            try {
                args = JSON.parse(text || '{}');
            } catch {
                vscode.window.showErrorMessage('Аргументы должны быть JSON.');
                return;
            }
        }
        const answer = await mcp.callTool(picked.label, args);
        output.appendLine(`\n## ${picked.label}`);
        output.appendLine(answer.text || '(пусто)');
        output.show(true);
    };

    /**
     * The sessions of the agent.
     *
     * The Agent Client Protocol keeps the conversations on the disk: `session/list`
     * names them, and `session/load` brings one back with its history. The list is
     * shown as a quick pick, and the chosen session is loaded.
     *
     * @returns {Promise<void>}
     */
    const showSessions = async () => {
        if (settingsOf().transport !== 'acp') {
            vscode.window.showInformationMessage('Сессии агента доступны в режиме ACP (vext.agent.transport).');
            return;
        }
        await ensureTransport();
        const list = await acp.sessions();
        if (!list.length) {
            vscode.window.showInformationMessage('У агента нет сессий.');
            return;
        }
        const picked = await vscode.window.showQuickPick(list.map((session) => ({
            label: session.title || session.sessionId,
            description: session.cwd || '',
            detail: session.updatedAt || '',
            session,
        })), { placeHolder: 'Сессии агента' });
        if (!picked) {
            return;
        }
        output.appendLine(`\n## Сессия ${picked.label}`);
        output.appendLine(picked.description || '');
        output.show(true);
    };

    /**
     * The theme of the panel: the user switches it without the settings.
     *
     * The order is the order of the schemes: `native` first — the theme of the editor
     * itself — and the fixed ones after it.
     *
     * @returns {Promise<void>}
     */
    const toggleTheme = async () => {
        const order = ['native', 'dark', 'light', 'oled'];
        const current = settingsOf().theme;
        const next = order[(order.indexOf(current) + 1) % order.length] ?? 'native';
        await vscode.workspace.getConfiguration('vext').update('agent.panel.theme', next, vscode.ConfigurationTarget.Global);
        post({ type: 'status', state: 'idle', detail: `тема панели: ${next}` });
    };

    /**
     * The configuration of the stdio server of MCP of the editor.
     *
     * Another AI system takes the tools of the editor through this server: the program
     * of it speaks the protocol over the standard input and the standard output. The
     * snippet names the program of the bundle and the home of the agent server, so the
     * client of MCP finds the server of the bus.
     *
     * @returns {object}
     */
    const mcpConfiguration = () => mcpServerConfiguration({
        execPath: process.execPath,
        serverPath: vscode.Uri.joinPath(context.extensionUri, 'dist', 'agent-mcp.mjs').fsPath,
        env: process.env,
        // The temp of the house: the program of MCP writes its temporary files into the
        // RAM disk of the machine.
        tempDir: settingsOf().tempDir,
    });

    /**
     * Show the configuration of the stdio server of MCP and put it into the clipboard.
     *
     * @returns {Promise<void>}
     */
    const showMcpConfiguration = async () => {
        const config = mcpConfiguration();
        const text = JSON.stringify(config, null, 2);
        output.appendLine('\n## MCP configuration');
        output.appendLine(text);
        output.show(true);
        try {
            await vscode.env.clipboard.writeText(text);
            vscode.window.showInformationMessage('Конфигурация MCP скопирована в буфер обмена.');
        } catch {
            vscode.window.showWarningMessage('Конфигурация MCP показана в канале вывода.');
        }
    };

    const releaseLaunch = async (proc, killFilePid) => {
        if (spawnWatch) {
            spawnWatch.on = false;
        }
        if (proc) {
            killHandle(proc);
            if (child === proc) {
                child = null;
            }
        }
        if (!killFilePid) {
            return;
        }
        const record = await loadFirstServeRecord(vscode, homeDirectories());
        const spawnedPid = positivePid(proc?.pid);
        if (record && pidAlive(record.pid) && shouldKillSpawnedPid({
            ownPid: spawnedPid,
            livePid: record.pid,
        })) {
            await endPid(vscode, record.pid);
        }
    };

    const spawnAndWait = async () => {
        const token = ++launchToken;
        const cancelled = () => token !== launchToken;
        let spawnError = null;
        let wakeWait = () => {};
        const woken = new Promise((resolve) => {
            wakeWait = resolve;
        });
        wakeLaunch = wakeWait;
        const watch = { on: true };
        spawnWatch = watch;
        const settings = settingsOf();
        // The programs to try: the package first, the monolith after.
        const candidates = serverCommands(settings);
        let lock = null;
        let proc = null;
        let found = null;
        try {
            if (!cancelled()) {
                try {
                    lock = await takeLaunchLock(vscode);
                } catch (error) {
                    spawnError = error;
                }
            }
            if (lock && !spawnError && !cancelled()) {
                // The environment of the server is the environment of the machine: the
                // keys of the house live in it, and the server names them in its config.
                // An empty base took them away — and the server answered with `401`.
                const env = await spawnEnv(process.env, settings);
                const options = Object.keys(env).length > 0 ? { env } : undefined;
                for (const command of candidates) {
                    if (cancelled()) {
                        break;
                    }
                    const attempt = { error: null, done: false };
                    let attemptProc = null;
                    try {
                        attemptProc = await runTask(
                            vscode,
                            'serve',
                            new vscode.ShellExecution(command, spawnArgs(settings), options),
                            (pid) => {
                                if (ownPid === null && watch.on) {
                                    ownPid = pid;
                                    showStop();
                                }
                            },
                            (code) => {
                                if (attempt.done || !watch.on || attempt.error || code === 0 || code === undefined || code === null) {
                                    return;
                                }
                                attempt.error = new Error(`${command} exited with code ${code}`);
                                wakeWait();
                            },
                        );
                    } catch (error) {
                        attempt.error = error;
                        wakeWait();
                    }
                    attempt.done = true;
                    child = attemptProc;
                    const spawnedNow = positivePid(attemptProc?.pid);
                    if (spawnedNow !== null && ownPid === null) {
                        ownPid = spawnedNow;
                    }
                    const deadline = Date.now() + 10000;
                    while (Date.now() < deadline && !cancelled() && !attempt.error) {
                        const record = await loadFirstServeRecord(vscode, homeDirectories());
                        if (cancelled() || attempt.error) {
                            break;
                        }
                        if (record && pidAlive(record.pid)) {
                            found = record;
                            break;
                        }
                        await Promise.race([sleep(200), woken]);
                    }
                    if (found) {
                        proc = attemptProc;
                        break;
                    }
                    // The program did not answer: the next one gets a turn.
                    await releaseLaunch(attemptProc, attemptProc !== null);
                    child = null;
                    ownPid = null;
                    if (attempt.error) {
                        spawnError = attempt.error;
                    }
                }
            }
            const pending = launchOutcome({ cancelled: cancelled(), spawnError, found });
            if (pending === 'adopt') {
                watch.on = false;
                if (proc) {
                    child = proc;
                    const filePid = positivePid(found.pid);
                    if (filePid !== null) {
                        ownPid = filePid;
                    }
                } else {
                    child = null;
                    ownPid = null;
                }
                showStop();
                return;
            }
            await releaseLaunch(proc, proc !== null && pending !== 'spawn-error');
            ownPid = null;
            showStop();
            const outcome = launchOutcome({ cancelled: cancelled(), spawnError, found });
            if (outcome === 'spawn-error') {
                const tried = candidates.length > 1 ? ` (пробовали: ${candidates.join(', ')})` : '';
                const message = `${spawnError.message || String(spawnError)}${tried}`;
                vscode.window.showErrorMessage(message);
                post({ type: 'status', state: 'error', detail: message });
                return;
            }
            if (outcome !== 'timeout') {
                return;
            }
            const message = 'serve.json не появился за 10 с';
            vscode.window.showErrorMessage(message);
            post({ type: 'status', state: 'error', detail: message });
        } finally {
            await releaseLaunchLock(vscode, lock);
            if (wakeLaunch === wakeWait) {
                wakeLaunch = null;
            }
            if (spawnWatch === watch) {
                spawnWatch = null;
            }
        }
    };

    const ensureServer = async (allowLaunch) => {
        const tokenAtStart = launchToken;
        endpoint = await currentEndpoint();
        const tokenMoved = () => tokenAtStart !== launchToken;
        if (endpoint || !allowLaunch) {
            if (tokenMoved()) {
                return null;
            }
            return endpoint;
        }
        // The server lives on another machine: this one must not start a server of its
        // own — it would answer with a token the user never named.
        if (settingsOf().host) {
            post({ type: 'status', state: 'error', detail: remoteProblem ?? 'сервер на другой машине не настроен' });
            return null;
        }
        if (tokenMoved() && !launchTask) {
            return null;
        }
        if (!launchTask) {
            launchTask = spawnAndWait().finally(() => {
                launchTask = null;
            });
        }
        const launchedAs = launchToken;
        await launchTask;
        if (launchedAs !== launchToken) {
            return null;
        }
        endpoint = await currentEndpoint();
        if (launchedAs !== launchToken) {
            return null;
        }
        return endpoint;
    };

    const ensureBus = async (allowLaunch) => {
        if (typeof globalThis.WebSocket !== 'function') {
            post({ type: 'status', state: 'error', detail: 'WebSocket недоступен в этом хосте.' });
            return;
        }
        const seen = launchToken;
        const next = await ensureServer(allowLaunch);
        if (seen !== launchToken && (!next || launchToken !== seen + 1)) {
            return;
        }
        if (!next) {
            post({ type: 'status', state: 'disconnected', detail: 'агент не запущен' });
            return;
        }
        mcp.connect({ url: next.mcp, token: next.token });
        bus.connect(next);
    };

    /**
     * The transport of the panel: the bus of the server or the Agent Client Protocol.
     *
     * The setting decides: `bus` is the way of the house — the editor holds the tools of
     * the run and the commands go into the terminal of the editor. `acp` is the standard
     * protocol: the agent is a child process of the editor and the session comes back
     * from the disk.
     *
     * @returns {Promise<void>}
     */
    const ensureTransport = async () => {
        const settings = settingsOf();
        // The ACP starts the agent on **this** machine; a server named by the host of the
        // settings lives on another one, and the bus is the way to it.
        if (settings.transport === 'acp' && !settings.host) {
            post({ type: 'status', state: 'connecting', detail: 'запуск агента…' });
            await acp.connect();
            return;
        }
        await ensureBus(settings.launch);
    };

    const reportSubmit = (result) => {
        if (!result) {
            return;
        }
        if (result.error === 'no-workspace') {
            post({ type: 'status', state: 'error', detail: 'нет папки workspace' });
        } else if (result.error === 'empty') {
            post({ type: 'status', state: 'error', detail: 'пустой промпт' });
        } else if (result.error === 'disconnected') {
            post({ type: 'status', state: 'disconnected', detail: 'агент не запущен' });
        }
    };

    const ensureComplete = async () => {
        if (typeof globalThis.WebSocket !== 'function') {
            flash('WebSocket недоступен в этом хосте.');
            return;
        }
        const next = await currentEndpoint();
        if (!next) {
            if (settingsOf().completionEnabled && !completionOffline) {
                completionOffline = true;
                flash(remoteProblem ?? 'агент не запущен');
            }
            return;
        }
        completionOffline = false;
        endpoint = next;
        if (completeUrl !== next.completeWs || !complete.isOpen()) {
            completeUrl = next.completeWs;
            complete.connect(next);
        }
    };

    const session = {
        vscode,
        /**
         * The theme of the panel: the setting of the user, or `native` — the theme of the
         * editor itself.
         *
         * @returns {string}
         */
        theme() {
            return settingsOf().theme;
        },
        attach(webview) {
            views.add(webview);
            showStop();
        },
        detach(webview) {
            views.delete(webview);
        },
        async onWebview(message) {
            if (!message || typeof message.type !== 'string') {
                return;
            }
            if (message.type === 'ready') {
                showStop();
                await ensureTransport();
                // The catalog of the models: the panel shows the list of the house.
                const catalog = await modelCatalog();
                // The quick settings of the panel: the choice of the user of the last
                // time is the choice of this time.
                const quick = store.quick();
                post({
                    type: 'models',
                    agent: catalog.agent,
                    completion: catalog.completion,
                    // The choices of the user: the quick settings come first, and the
                    // settings of the extension after them.
                    selected: {
                        agent: quick.model || settingsOf().model,
                        completion: quick.completionModel || settingsOf().completionModel,
                    },
                    // The mode of the work: the choice of the user of the last time.
                    mode: quick.mode || 'auto',
                    // The effort of the thinking: the choice of the user of the last time.
                    effort: quick.effort || '',
                });
                // The dialogs of the past.
                post({ type: 'dialogs', dialogs: store.dialogs() });
                return;
            }
            if (message.type === 'models') {
                // The panel asks for the list again: the server may know more now. The
                // choice of the panel stays: the quick settings come first, and the
                // settings of the extension after them.
                const catalog = await modelCatalog();
                const quick = store.quick();
                post({
                    type: 'models',
                    agent: catalog.agent,
                    completion: catalog.completion,
                    selected: {
                        agent: quick.model || settingsOf().model,
                        completion: quick.completionModel || settingsOf().completionModel,
                    },
                    effort: quick.effort || '',
                });
                return;
            }
            if (message.type === 'user') {
                // The question of the user begins the dialog: it is what the panel
                // shows, and what the memory keeps.
                beginDialog(message.text);
                return;
            }
            if (message.type === 'diffFull') {
                // The panel asks for the whole patch of a change. It travels only when it
                // is asked for: a patch of a big file is heavy, and most of them are never
                // opened. A patch that is gone (the store is bounded) answers with nothing,
                // and the panel says that the whole difference is no longer there.
                const id = String(message.id ?? '');
                const patch = patches.get(id);
                post({
                    type: 'diffFull',
                    id,
                    rows: patch ? patch.rows : null,
                    coarse: patch?.coarse === true,
                    truncated: patch?.truncated === true,
                });
                return;
            }
            if (message.type === 'quick') {
                // The quick settings of the panel: the model, the mode and the scheme.
                await store.saveQuick(message.value);
                // **The model of a run that is going on changes with the panel.** The user
                // picks another model while the agent works: the run keeps everything it
                // has — the conversation, the files, the rights, the memory — and the next
                // turn is answered by the new model.
                const picked = typeof message.value?.model === 'string' ? message.value.model.trim() : '';
                if (picked) {
                    if (settingsOf().transport === 'acp') {
                        await acp.setModel(picked);
                    } else {
                        bus.model(picked);
                    }
                }
                return;
            }
            if (message.type === 'dialogs') {
                // The dialogs of the past: the panel shows the list of them.
                post({ type: 'dialogs', dialogs: store.dialogs() });
                return;
            }
            if (message.type === 'dialog') {
                // One dialog of the past: the panel shows it again.
                const wanted = String(message.id ?? '');
                const found = store.dialogs().find((item) => item.id === wanted) ?? null;
                post({ type: 'dialog', dialog: found });
                return;
            }
            if (message.type === 'forget') {
                await store.removeDialog(message.id);
                post({ type: 'dialogs', dialogs: store.dialogs() });
                return;
            }
            if (message.type === 'attach') {
                // The dialog is a native one, so it opens in the host of the editor: the
                // files may be anywhere — the workspace is the usual place, but not the
                // only one.
                const picked = await vscode.window.showOpenDialog({
                    canSelectMany: true,
                    openLabel: 'Приложить',
                    title: 'Файлы для агента',
                });
                const paths = Array.isArray(picked) ? picked.map((uri) => uri.fsPath) : [];
                if (!paths.length) {
                    return;
                }
                // The files are read, and their type is decided by the bytes.
                const { added, refused } = await readAttachments(paths);
                post({ type: 'attached', attachments: added, refused });
                return;
            }
            if (message.type === 'reconnect') {
                bus.close();
                complete.close();
                mcp.close();
                endpoint = null;
                completeUrl = '';
                await ensureTransport();
                return;
            }
            if (message.type === 'stop') {
                launchToken += 1;
                const wake = wakeLaunch;
                wakeLaunch = null;
                if (wake) {
                    wake();
                }
                if (spawnWatch) {
                    spawnWatch.on = false;
                }
                const proc = child;
                child = null;
                try {
                    const record = await loadFirstServeRecord(vscode, homeDirectories());
                    const livePid = record && pidAlive(record.pid) ? record.pid : null;
                    // The server is stopped whatever started it. The extension stops the
                    // process of its own by its handle; a server that someone else
                    // started is stopped by its pid — the record of `serve.json` names it.
                    if (livePid !== null) {
                        await endPid(vscode, livePid);
                    }
                    if (proc) {
                        const childPid = positivePid(proc.pid);
                        const killingLive = childPid !== null && childPid === livePid;
                        if (!killingLive) {
                            killHandle(proc);
                        }
                    }
                } finally {
                    ownPid = null;
                    child = null;
                    bus.resetPhase();
                    bus.close();
                    complete.close();
                    mcp.close();
                    endpoint = null;
                    completeUrl = '';
                    showStop();
                    post({ type: 'status', state: 'disconnected', detail: 'агент не запущен' });
                }
                return;
            }
            if (message.type === 'start') {
                // **The model of the run is the one the panel shows.** The picker of the
                // panel keeps its choice in the quick settings, and the setting of the
                // extension is only the default: a picker that does not change the model is
                // a picker that misleads.
                const chosen = typeof message.model === 'string' && message.model.trim()
                    ? message.model.trim()
                    : (store.quick().model || settingsOf().model);
                if (settingsOf().transport === 'acp') {
                    await ensureTransport();
                    // The mode of the work: the protocol has its own modes, and the
                    // mode carries its own budget of the turns.
                    const wanted = typeof message.mode === 'string' ? message.mode.trim() : '';
                    if (wanted) {
                        await acp.setMode(wanted);
                    }
                    // The model of the session: the same choice of the panel.
                    if (chosen) {
                        await acp.setModel(chosen);
                    }
                    await acp.prompt(message.prompt);
                    return;
                }
                await ensureBus(true);
                const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
                // The trace of the start of the run: what was asked, with what model
                // and with what budget of the turns.
                trace(`the run starts: the command ${message.command}, the model ${chosen || '(the house)'}, the budget ${budgetOfTurns(message.maxTurns, settingsOf().maxTurns) ?? '(the house)'}`);
                trace(`the question: ${String(message.prompt ?? '').slice(0, 300)}`);
                // The shell of the commands: the model writes the commands of the shell
                // it knows, and the trace says which one it is.
                trace(`the shell of the commands: ${workspaceIo(cwd).shell}`);
                // The code of the project goes into the memory before the run: the tools
                // of the editor answer from it, and the work does not wait for the disk.
                await runFileSystem(cwd, true);
                const result = bus.submit({
                    command: message.command,
                    prompt: message.prompt,
                    cwd,
                    approve: settingsOf().approve,
                    // The model the user chose for this run: the panel names it, and the
                    // setting of the extension is the default.
                    model: chosen,
                    // The attachments of the question: the pictures and the files.
                    attachments: Array.isArray(message.attachments) ? message.attachments : [],
                    // The budget of the turns of the run: the mode of the panel knows
                    // how much the work needs, and the server has one budget for
                    // every run. The setting is the budget: the user knows his
                    // project better than the house does.
                    maxTurns: budgetOfTurns(message.maxTurns, settingsOf().maxTurns),
                    // The run that this one continues: the server keeps the
                    // conversation of a run that stopped, so the work continues from
                    // the point where it stopped.
                    continue: continuesRun(message.prompt, bus.lastRun().runId),
                    // The effort of the thinking: the choice of the panel for this run.
                    // The bus transport takes it; the protocol of the agent has its own
                    // modes and no effort.
                    effort: typeof message.effort === 'string' ? message.effort : '',
                });
                if (result && typeof result.then === 'function') {
                    reportSubmit(await result);
                    return;
                }
                reportSubmit(result);
                return;
            }
            if (message.type === 'cancel') {
                if (settingsOf().transport === 'acp') {
                    await acp.cancel();
                    return;
                }
                bus.cancel();
                return;
            }
            if (message.type === 'approve') {
                // The question of the rights of a tool that the **editor** holds: the
                // answer goes to the gate, not to the bus.
                const waiter = rightsWaiters.get(message.requestId);
                if (waiter) {
                    rightsWaiters.delete(message.requestId);
                    trace(`the rights are answered: ${message.name ?? ''} — ${message.decision}`);
                    waiter(message.decision);
                    return;
                }
                // The question of the editor lives on its own ids (`vext-…`): the server
                // has never heard of them. A card that is answered after its question was
                // settled (a timeout, the end of the run) must not go to the bus — the
                // server would refuse the unknown id and the panel would flash an error.
                if (String(message.requestId ?? '').startsWith('vext-')) {
                    return;
                }
                // The question of the server: it runs a tool itself and asks the owner
                // of the run.
                if (acp.permit(message.requestId, message.optionId ?? message.decision)) {
                    return;
                }
                bus.approve(message.requestId, message.decision);
                return;
            }
            if (message.type === 'answer') {
                const waiter = rightsWaiters.get(message.requestId);
                if (waiter) {
                    rightsWaiters.delete(message.requestId);
                    waiter(message.text);
                    return;
                }
                if (String(message.requestId ?? '').startsWith('vext-')) {
                    return;
                }
                bus.answer(message.requestId, message.text);
            }
        },
    };

    const provider = new AgentViewProvider(context.extensionUri, session);
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(AgentViewProvider.viewType, provider, {
        webviewOptions: { retainContextWhenHidden: true },
    }));
    context.subscriptions.push(registerAgentCompletion(vscode, {
        request: async (body, token) => {
            await ensureComplete();
            return complete.request(body, token);
        },
        // **The model of the Tab is the one of the panel.** The picker of the panel keeps
        // its choice in the quick settings, and the setting of the extension is only the
        // default: a picker that does not change the model is a picker that misleads.
        settings: () => {
            const base = settingsOf();
            const quick = store.quick();
            return { ...base, completionModel: quick.completionModel || base.completionModel };
        },
    }, settingsOf, flash));
    context.subscriptions.push(vscode.commands.registerCommand('vext.agent.start', () => ensureTransport()));
    context.subscriptions.push(vscode.commands.registerCommand('vext.agent.stop', () => session.onWebview({ type: 'stop' })));
    context.subscriptions.push(vscode.commands.registerCommand('vext.agent.reconnect', () => session.onWebview({ type: 'reconnect' })));
    context.subscriptions.push(vscode.commands.registerCommand('vext.agent.tools', () => showServerTools()));
    context.subscriptions.push(vscode.commands.registerCommand('vext.agent.mcp', () => showMcpConfiguration()));
    context.subscriptions.push(vscode.commands.registerCommand('vext.agent.sessions', () => showSessions()));
    context.subscriptions.push(vscode.commands.registerCommand('vext.agent.theme', () => toggleTheme()));
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
        if (!shouldReconnectAgent((section) => event.affectsConfiguration(section))) {
            return;
        }
        bus.close();
        complete.close();
        mcp.close();
        endpoint = null;
        completeUrl = '';
        const launch = settingsOf().launch;
        if (views.size > 0 || launch) {
            void ensureTransport().catch(() => {});
        }
    }));
    if (settingsOf().launch) {
        void ensureServer(true).then(() => {
            if (settingsOf().completionEnabled) {
                void ensureComplete().catch(() => {});
            }
        }).catch(() => {});
    }
    context.subscriptions.push({
        dispose: () => {
            bus.close();
            complete.close();
            mcp.close();
            void acp.close();
            // **The server of the house goes down with the editor.** The extension
            // started it — through the shell of the machine — and a server that lives after
            // the editor is a server that nobody stops: it holds the port of the bus, it
            // holds the file of the record, and the next editor meets the old one.
            //
            // The kill is **synchronous**: the editor is going down, and nothing may be
            // awaited here. The tree goes with the child — the server is a script of
            // PowerShell, and the script has a node of its own.
            try {
                const pid = ownPid ?? positivePid(child?.pid);
                if (pid) { killTreeByPid(pid); }
                if (child) {
                    killTree(child);
                    killHandle(child);
                    child = null;
                }
                ownPid = null;
            } catch {
                /* the editor is going down anyway */
            }
        },
    });
}
