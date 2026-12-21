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
    clientToolsFor,
} from './protocol.mjs';

export function createBus({ WebSocketImpl, schedule = setTimeout, clearSchedule = clearTimeout, setIntervalImpl = setInterval, clearIntervalImpl = clearInterval, onMessage, onStatus, onToolRequest = null, onApproval = null, onRunEnded = null, shell = '' }) {
    /** How often the holder of a tool renews the wait of the server (`tool.progress`). */
    const PROGRESS_INTERVAL_MS = 30_000;
    let socket = null;
    let endpoint = null;
    let generation = 0;
    let unauthorized = false;
    let stopped = false;
    let delay = 0;
    let timer = null;
    let heartbeat = null;
    let heartbeatDeadline = null;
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
    /**
     * The run that is **going on** right now.
     *
     * The phase of the bus says where the run is (`starting`, `idle`), but the run that
     * is going on must be known even when the connection drops: the run waits for the
     * client on the server, and the client takes it back when it comes back.
     */
    let runningRunId = '';
    /**
     * The connection was dropped while a run was going on.
     *
     * The run waits for the client on the server, and the client takes it back when it
     * comes back. The flag says that the run is waiting — so the resume is sent only
     * when it is really needed.
     */
    let dropped = false;
    let toolsRefused = false;
    let protocol = '';
    /** The frames the client sent: the check of the server reads them. */
    const sentFrames = [];
    const runDirs = new Map();
    const inflight = new Set();
    const claimed = new Set();

    const clearHeartbeat = () => {
        clearTimeout(heartbeat);
        clearTimeout(heartbeatDeadline);
        heartbeat = null;
        heartbeatDeadline = null;
    };

    const startHeartbeat = (ws, gen) => {
        clearHeartbeat();
        const tick = () => {
            if (gen !== generation || socket !== ws || !hubReady) {return;}
            send({ type: 'ping', id: 'vext-heartbeat' });
            heartbeatDeadline = setTimeout(() => {
                if (gen !== generation || socket !== ws) {return;}
                ws.onclose?.({ code: 1006 });
                generation += 1;
                try { ws.close(); } catch { /* the socket is already gone */ }
            }, 15000);
            heartbeatDeadline?.unref?.();
        };
        heartbeat = setTimeout(tick, 30000);
        heartbeat?.unref?.();
    };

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
        // The wait of the server for the holder of a tool is renewed by `tool.progress`:
        // a command of minutes is not cut off at the first threshold of the wait, and
        // the late answer is not a stranger to the hub.
        const keepAlive = setIntervalImpl(() => {
            if (controller.signal.aborted || gen !== generation) {
                return;
            }
            send({ type: 'tool.progress', requestId: frame.requestId });
        }, PROGRESS_INTERVAL_MS);
        keepAlive?.unref?.();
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
            clearIntervalImpl(keepAlive);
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
        const keepAlive = setIntervalImpl(() => {
            if (controller.signal.aborted || gen !== generation) {
                return;
            }
            send({ type: 'tool.progress', requestId: request.requestId });
        }, PROGRESS_INTERVAL_MS);
        keepAlive?.unref?.();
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
            clearIntervalImpl(keepAlive);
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

    /**
     * The connection is gone: the bus opens a new one.
     *
     * The socket may die in the network and say nothing about it — so the bus is told
     * about the loss, and it opens a new socket by itself. The wait grows with every
     * try, so a server that is down does not turn into a storm.
     *
     * @param {string} [code] the code of the close
     * @returns {void}
     */
    const lost = (code) => {
        if (stopped || unauthorized || code === 1008) {
            if (code === 1008) {
                unauthorized = true;
                status('unauthorized', 'Неверный токен.');
            }
            return;
        }
        // The run that is going on waits for the client on the server: the client takes
        // it back when it comes back.
        if (runningRunId) {
            dropped = true;
        }
        delay = nextDelay(delay);
        status('disconnected', dropped ? 'нет связи — прогон ждёт' : 'нет связи');
        if (timer) {
            clearSchedule(timer);
        }
        timer = schedule(open, delay);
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
                startHeartbeat(ws, gen);
                // The server answers with the version of the protocol it speaks: the
                // panel shows it, so the user knows which server he talks to.
                protocol = typeof frame.protocol === 'string' ? frame.protocol : protocol;
                status('ready', endpoint.url);
                forgetRunIfAbsent(frame.runs);
                if (Array.isArray(frame.runs)) {
                    for (const run of frame.runs) {
                        rememberRun(run);
                        // The run of this client that **waits** for it: the connection
                        // dropped while the work was going on, and the server kept the
                        // run. The client takes it back — and the work continues from the
                        // point where it stopped.
                        if (dropped && run?.id === runningRunId && run.status === 'waiting') {
                            send({ type: 'resume', runId: run.id });
                            dropped = false;
                        }
                    }
                }
                for (const claim of claimFrames(frame.runs)) {
                    claimed.add(claim.runId);
                    send(claim);
                }
                // The tools of the editor go to the server: another system may call them
                // through the MCP server of the package.
                if (!toolsRefused) {
                    send(toolsRegisterFrame(clientToolsFor(shell)));
                }
                // The run that waited for this client: the connection dropped while the
                // work was going on, and the server kept the run. The client takes it
                // back — and the work continues from the point where it stopped.
                //
                // The `ready` frame of the server may come before the frame of the run
                // that waits — so the resume is sent here as well, and the server
                // refuses it if the run is not waiting after all.
                //
                // The claim is not the ownership: the run was claimed when it started,
                // and the claim of it says nothing about who owns it now.
                if (dropped && runningRunId) {
                    send({ type: 'resume', runId: runningRunId });
                    dropped = false;
                }
                flushPending();
            }
            if (frame.type === 'pong' && frame.id === 'vext-heartbeat') {
                startHeartbeat(ws, gen);
                return;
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
                // The id of the run is remembered **while it goes**: the connection may
                // drop in the middle of the work, and the run waits for the client. So
                // the client must know which run to take back.
                if (frame.run?.id) {
                    lastRunId = frame.run.id;
                    runningRunId = frame.run.id;
                }
                // The connection came back while the run was waiting: the run is taken
                // back now — the `ready` frame of the server may have come before the
                // frame of the run.
                if (dropped && runningRunId && hubReady) {
                    send({ type: 'resume', runId: runningRunId });
                    dropped = false;
                }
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
                dropped = false;
                if (runningRunId === frame.runId) {
                    runningRunId = '';
                }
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
            hubReady = false;
            clearHeartbeat();
            socket = null;
            clearStartingPhase();
            abortInflight();
            failPending();
            lost(Number(event?.code ?? 0));
        };
    };

    return {
        /**
         * The connection drops, the way the network drops it.
         *
         * The bus keeps its state: the id of the run, the tools, the phase. The socket
         * is closed — and the bus opens a new one by itself, and the run that waits for
         * the client is taken back.
         *
         * @returns {void}
         */
        socketDropped() {
            const current = socket;
            if (!current) {
                return;
            }
            generation += 1;
            socket = null;
            hubReady = false;
            clearHeartbeat();
            clearStartingPhase();
            abortInflight();
            failPending();
            // The connection is gone: the bus must notice it and open a new one. The
            // `onclose` of the socket may never come — a socket that died in the
            // network says nothing — so the bus is told here.
            lost(1006);
            try {
                current?.close(1001, 'the network blinked');
            } catch {
                /* the socket is gone */
            }
        },        connect(next) {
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
            clearHeartbeat();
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
            clearHeartbeat();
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
            return { runId: lastRunId, status: lastRunStatus, running: runningRunId, dropped };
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
                // The thinking of the run: the effort the user chose in the panel.
                effort: input.effort,
                summary: input.summary,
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
        /**
         * Change the model of the run that is going on.
         *
         * The server keeps everything the run has — the conversation with the calls of the
         * tools, the files that were written, the rights, the memory — and answers the next
         * turn with the new model. The work does not begin again.
         *
         * @param {string} model the model from now on
         * @returns {boolean} whether the frame went out
         */
        model(model) {
            if (!hubReady || !phase || typeof phase !== 'object' || !phase.runId) {
                return false;
            }
            const wanted = typeof model === 'string' ? model.trim() : '';
            if (!wanted) {
                return false;
            }
            return send({ type: 'model', runId: phase.runId, model: wanted });
        },
    };
}
