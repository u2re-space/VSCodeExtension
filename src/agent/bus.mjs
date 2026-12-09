import {
    answerFrame,
    approveFrame,
    claimFrames,
    helloFrame,
    isOwnRun,
    nextDelay,
    panelMessageFromHub,
    PROCESSABLE,
    submissionFrame,
    toolCallRequest,
    toolResultFrame,
    toolsRegisterFrame,
} from './protocol.mjs';

export function createBus({ WebSocketImpl, schedule = (cb)=>{
    return queueMicrotask?.(cb);
}, clearSchedule = clearTimeout, onMessage, onStatus, onToolRequest = null, onApproval = null, onRunEnded = null }) {
    let socket = null;
    let endpoint = null;
    let generation = 0;
    let unauthorized = false;
    let stopped = false;
    let delay = 0;
    let timer = null;
    let phase = 'idle';
    let hubReady = false;
    let pending = null;
    let submitted = null;
    /**
     * The last run of this client: its id and how it ended.
     *
     * The server keeps the conversation of a run that stopped, so the work may be
     * continued from the point where it stopped — and the editor names the run to
     * continue.
     */
    let lastRunId = '';
    let lastRunStatus = '';
    let toolsRefused = false;
    let protocol = '';
    /** The frames the client sent: the check of the server reads them. */
    const sentFrames = [];
    const runDirs = new Map();
    const inflight = new Set();
    const claimed = new Set();

    const abortInflight = (runId) => {
        for (const controller of inflight) {
            if (runId === undefined || controller.runId === runId) {
                controller.abort();
            }
        }
    };

    const rememberRun = (run) => {
        if (!run || typeof run.id !== 'string' || typeof run.cwd !== 'string') {
            return;
        }
        runDirs.set(run.id, run.cwd);
    };

    const answerTool = async (frame) => {
        if (!frame || typeof frame.requestId !== 'string' || frame.requestId === '') {
            return;
        }
        const gen = generation;
        const controller = new AbortController();
        controller.runId = typeof frame.runId === 'string' ? frame.runId : '';
        inflight.add(controller);
        try {
            const cwd = controller.runId ? (runDirs.get(controller.runId) ?? '') : '';
            // The rights of the tool: the server trusts the holder, so the holder asks
            // the user itself.
            if (onApproval) {
                const allowed = await onApproval({
                    name: String(frame.name ?? ''),
                    args: frame.args ?? {},
                    runId: controller.runId,
                });
                if (controller.signal.aborted || gen !== generation) {
                    return;
                }
                if (!allowed) {
                    send(toolResultFrame(frame.requestId, { error: 'Пользователь не разрешил инструмент.' }));
                    return;
                }
            }
            const result = onToolRequest
                ? await onToolRequest(frame, cwd, controller.signal)
                : { error: 'Обработка инструмента недоступна.' };
            if (controller.signal.aborted || gen !== generation) {
                return;
            }
            send(toolResultFrame(frame.requestId, result ?? { error: 'Ошибка инструмента.' }));
        } catch (error) {
            if (controller.signal.aborted || gen !== generation || error?.name === 'AbortError') {
                return;
            }
            send(toolResultFrame(frame.requestId, { error: error?.message || String(error) }));
        } finally {
            inflight.delete(controller);
        }
    };

    const answerToolCall = async (frame) => {
        const request = toolCallRequest(frame);
        if (!request) {
            return;
        }
        const gen = generation;
        const controller = new AbortController();
        controller.runId = '';
        inflight.add(controller);
        onMessage?.({ type: 'log', level: 'info', text: `инструмент редактора: ${request.name}` });
        try {
            // The call of a tool of the editor may come outside a run: the work folder
            // is the folder of the workspace.
            if (onApproval) {
                const allowed = await onApproval({
                    name: request.name,
                    args: request.args,
                    runId: '',
                });
                if (controller.signal.aborted || gen !== generation) {
                    return;
                }
                if (!allowed) {
                    send(toolResultFrame(request.requestId, { error: 'Пользователь не разрешил инструмент.' }));
                    return;
                }
            }
            const result = onToolRequest
                ? await onToolRequest({ name: request.name, args: request.args }, '', controller.signal)
                : { error: 'Обработка инструмента недоступна.' };
            if (controller.signal.aborted || gen !== generation) {
                return;
            }
            send(toolResultFrame(request.requestId, result ?? { error: 'Ошибка инструмента.' }));
        } catch (error) {
            if (controller.signal.aborted || gen !== generation || error?.name === 'AbortError') {
                return;
            }
            send(toolResultFrame(request.requestId, { error: error?.message || String(error) }));
        } finally {
            inflight.delete(controller);
        }
    };

    const clearStartingPhase = () => {
        if (phase === 'starting') {
            phase = 'idle';
        }
    };

    const status = (state, detail = '') => {
        onStatus?.({ type: 'status', state, detail });
    };

    const deliver = (frame) => {
        const message = panelMessageFromHub(frame);
        if (message) {
            onMessage?.(message);
        }
    };

    const failPending = () => {
        const queued = pending;
        pending = null;
        if (!queued) {
            return;
        }
        queued.resolve({ error: 'disconnected' });
    };

    const sameTarget = (next) => Boolean(
        next
        && endpoint
        && endpoint.url === next.url
        && endpoint.token === next.token,
    );

    const socketPendingOrOpen = () => Boolean(socket && (socket.readyState === 0 || socket.readyState === 1));

    const send = (frame) => {
        if (!hubReady || !socket || socket.readyState !== 1) {
            return false;
        }
        sentFrames.push(frame);
        socket.send(JSON.stringify(frame));
        return true;
    };

    const dispatch = (result) => {
        for (const frame of result.frames) {
            send(frame);
            if (frame.type === 'start') {
                submitted = {
                    command: typeof frame.command === 'string' ? frame.command : '',
                    prompt: typeof frame.prompt === 'string' ? frame.prompt : '',
                    cwd: typeof frame.cwd === 'string' ? frame.cwd : '',
                };
            }
        }
        if (result.frames.some((frame) => frame.type === 'start')) {
            phase = 'starting';
        }
        return result;
    };

    /**
     * Hold the tools of a run for the editor.
     *
     * The server asks the holder of a tool to run it. Every run of this client is
     * claimed once: the claim of the same run again is a mistake.
     *
     * @param {string} runId
     * @returns {boolean}
     */
    const sendClaim = (runId) => {
        if (typeof runId !== 'string' || runId === '' || claimed.has(runId)) {
            return false;
        }
        claimed.add(runId);
        return send({ type: 'processing.claim', runId, tools: PROCESSABLE.slice() });
    };

    const flushPending = () => {
        const queued = pending;
        pending = null;
        if (!queued) {
            return;
        }
        if (!hubReady || !socket || socket.readyState !== 1) {
            queued.resolve({ error: 'disconnected' });
            return;
        }
        const result = submissionFrame({ ...queued.input, phase });
        if (result.error === 'pending') {
            status('connecting', 'запуск…');
        }
        if (result.error) {
            queued.resolve(result);
            return;
        }
        queued.resolve(dispatch(result));
    };

    const forgetRunIfAbsent = (runs) => {
        if (!phase || typeof phase !== 'object' || !phase.runId) {
            return;
        }
        const list = Array.isArray(runs) ? runs : [];
        const present = list.some((run) => run && run.id === phase.runId);
        if (!present) {
            phase = 'idle';
            submitted = null;
        }
    };

    const open = () => {
        if (!endpoint || stopped || unauthorized) {
            return;
        }
        const gen = ++generation;
        hubReady = false;
        toolsRefused = false;
        status('connecting', endpoint.url);
        const ws = new WebSocketImpl(endpoint.url);
        socket = ws;
        ws.onopen = () => {
            if (gen !== generation) {
                return;
            }
            const hello = helloFrame(endpoint.token);
            sentFrames.push(hello);
            ws.send(JSON.stringify(hello));
        };
        ws.onmessage = (event) => {
            if (gen !== generation) {
                return;
            }
            let frame;
            try {
                frame = JSON.parse(event.data);
            } catch {
                return;
            }
            if (frame.type === 'ready') {
                delay = 0;
                hubReady = true;
                // The server answers with the version of the protocol it speaks: the
                // panel shows it, so the user knows which server he talks to.
                protocol = typeof frame.protocol === 'string' ? frame.protocol : protocol;
                status('ready', endpoint.url);
                forgetRunIfAbsent(frame.runs);
                if (Array.isArray(frame.runs)) {
                    for (const run of frame.runs) {
                        rememberRun(run);
                    }
                }
                for (const claim of claimFrames(frame.runs)) {
                    claimed.add(claim.runId);
                    send(claim);
                }
                // The tools of the editor go to the server: another system may call them
                // through the MCP server of the package.
                if (!toolsRefused) {
                    send(toolsRegisterFrame());
                }
                flushPending();
            }
            if (frame.type === 'error' && frame.code === 'unauthorized') {
                unauthorized = true;
            }
            if (frame.type === 'error' && frame.code === 'unknown_type' && !toolsRefused) {
                // The server does not know the frame of the tools: it is an old server.
                // The editor keeps working, it only has no tools in the MCP server.
                toolsRefused = true;
                return;
            }
            if (frame.type === 'error' && phase === 'starting') {
                phase = 'idle';
            }
            if (frame.type === 'run.started') {
                rememberRun(frame.run);
                if (frame.run && phase === 'starting') {
                    // The server of the package does not take the claim of the frame
                    // `start`, so the editor claims the run of its own here.
                    if (isOwnRun(frame.run, submitted)) {
                        sendClaim(frame.run.id);
                    }
                    phase = { runId: frame.run.id, command: frame.run.command };
                }
            }
            if (frame.type === 'run.ended') {
                abortInflight(frame.runId);
                if (typeof frame.runId === 'string') {
                    runDirs.delete(frame.runId);
                }
                if (phase && phase.runId === frame.runId) {
                    phase = 'idle';
                    submitted = null;
                }
                // The run is over, but the server **keeps its conversation** — so the work
                // may be continued from the point where it stopped. The editor remembers
                // the id of the run, so the next question may continue it.
                lastRunId = typeof frame.runId === 'string' ? frame.runId : lastRunId;
                lastRunStatus = String(frame.status ?? '');
                // The questions of the rights of the run are over: the server has
                // forgotten the ids of them.
                onRunEnded?.(frame.runId);
            }
            if (frame.type === 'tool.request') {
                void answerTool(frame);
            }
            if (frame.type === 'tool.call') {
                void answerToolCall(frame);
            }
            deliver(frame);
        };
        ws.onclose = (event) => {
            if (gen !== generation) {
                return;
            }
            clearStartingPhase();
            hubReady = false;
            socket = null;
            abortInflight();
            failPending();
            if (stopped || unauthorized || event?.code === 1008) {
                if (event?.code === 1008) {
                    unauthorized = true;
                    status('unauthorized', 'Неверный токен.');
                }
                return;
            }
            delay = nextDelay(delay);
            status('disconnected', 'нет связи');
            timer = schedule(open, delay);
        };
    };

    return {
        connect(next) {
            if (!stopped && !unauthorized && sameTarget(next) && socketPendingOrOpen()) {
                return;
            }
            clearStartingPhase();
            failPending();
            abortInflight();
            runDirs.clear();
            claimed.clear();
            submitted = null;
            hubReady = false;
            stopped = false;
            unauthorized = false;
            delay = 0;
            if (timer) {
                clearSchedule(timer);
                timer = null;
            }
            generation += 1;
            try {
                socket?.close(1000);
            } catch { /* already closed */ }
            socket = null;
            endpoint = next;
            open();
        },
        close() {
            clearStartingPhase();
            failPending();
            abortInflight();
            runDirs.clear();
            claimed.clear();
            submitted = null;
            hubReady = false;
            stopped = true;
            generation += 1;
            if (timer) {
                clearSchedule(timer);
                timer = null;
            }
            try {
                socket?.close(1000);
            } catch { /* already closed */ }
            socket = null;
        },
        resetPhase() {
            phase = 'idle';
        },
        /**
         * The version of the protocol the server speaks.
         *
         * @returns {string}
         */
        protocol() {
            return protocol;
        },
        /**
         * The frames the client sent.
         *
         * The check of the server reads them: the frames of the extension must be the
         * frames of the server, and the proof of it is the traffic itself.
         *
         * @returns {object[]}
         */
        sent() {
            return sentFrames;
        },
        /**
         * The last run of this client: its id and how it ended.
         *
         * The server keeps the conversation of a run that stopped, so the work may be
         * continued from the point where it stopped.
         *
         * @returns {{ runId: string, status: string }}
         */
        lastRun() {
            return { runId: lastRunId, status: lastRunStatus };
        },
        submit(input) {
            const stored = {
                command: input.command,
                prompt: input.prompt,
                cwd: input.cwd,
                approve: input.approve,
                // The model the user chose and the attachments of the question: they are
                // a part of the run, and a run that is continued keeps them.
                model: input.model,
                attachments: input.attachments,
                // The budget of the turns of the run: the work of the project needs
                // many of them, and the server has one budget for every run.
                maxTurns: input.maxTurns,
                // The run that this one continues: the server keeps its conversation, so
                // the work continues from the point where it stopped.
                continue: input.continue ?? '',
            };
            if (!hubReady) {
                const preview = submissionFrame({ ...stored, phase });
                if (preview.error === 'pending') {
                    status('connecting', 'запуск…');
                    return preview;
                }
                if (preview.error) {
                    return preview;
                }
                if (!socketPendingOrOpen() || stopped) {
                    return { error: 'disconnected' };
                }
                if (pending) {
                    return { error: 'pending' };
                }
                return new Promise((resolve) => {
                    pending = { input: stored, resolve };
                });
            }
            if (!socket || socket.readyState !== 1) {
                return { error: 'disconnected' };
            }
            const result = submissionFrame({ ...stored, phase });
            if (result.error === 'pending') {
                status('connecting', 'запуск…');
                return result;
            }
            if (result.error) {
                return result;
            }
            return dispatch(result);
        },
        approve(requestId, decision) {
            if (!hubReady) {
                return false;
            }
            return send(approveFrame(requestId, decision));
        },
        answer(requestId, text) {
            if (!hubReady) {
                return false;
            }
            return send(answerFrame(requestId, text));
        },
        cancel() {
            if (!hubReady || !phase || typeof phase !== 'object' || !phase.runId) {
                return false;
            }
            return send({ type: 'cancel', runId: phase.runId });
        },
    };
}
