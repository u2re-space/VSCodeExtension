import { acceptCompletion, completionRequest } from './protocol.mjs';

/**
 * The line of the caret over this size is not sent to the model.
 *
 * The limit is the one of the bridge of the server (`MAX_LINE_BYTES` of
 * `agent/autocomplete.js`): the editor asks before the server refuses.
 */
const MAX_LINE_BYTES = 512 * 1024;

/**
 * The pause before the question of the completion.
 *
 * The pause lets the typing of the user settle: every keystroke cancels the question
 * that is on its way. A pause of nothing is no pause at all — the timer would delay the
 * answer by a whole tick of the event loop for nothing.
 *
 * @param {number} ms
 * @param {{ isCancellationRequested?: boolean, onCancellationRequested?: Function }|undefined} token
 * @returns {Promise<boolean>} whether the wait was cancelled
 */
function wait(ms, token) {
    if (token?.isCancellationRequested) {
        return Promise.resolve(true);
    }
    if (!(ms > 0)) {
        return Promise.resolve(false);
    }
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), ms);
        const cancel = () => {
            clearTimeout(timer);
            resolve(true);
        };
        token?.onCancellationRequested?.(cancel);
    });
}

export function createCompleteClient({ WebSocketImpl, onStatus, fetchImpl = globalThis.fetch }) {
    let socket = null;
    let endpoint = null;
    let generation = 0;
    let resolveOpened = () => {};
    let opened = Promise.resolve();
    const waiters = new Map();
    // The ids of the requests the server refused: the HTTP way must not repeat them.
    const refused = new Set();

    const failAll = () => {
        for (const [id, waiter] of waiters) {
            waiter(null);
            waiters.delete(id);
        }
    };

    const settleOpened = () => {
        resolveOpened();
    };

    const open = () => {
        if (!endpoint?.completeWs) {
            return;
        }
        const gen = ++generation;
        const ws = new WebSocketImpl(endpoint.completeWs);
        socket = ws;
        let resolveThis = () => {};
        opened = new Promise((resolve) => {
            resolveThis = resolve;
            resolveOpened = resolve;
        });
        ws.onopen = () => {
            if (gen !== generation) {
                return;
            }
            resolveThis();
        };
        ws.onmessage = (event) => {
            if (gen !== generation) {
                return;
            }
            let message;
            try {
                message = JSON.parse(event.data);
            } catch {
                return;
            }
            if (message?.type === 'error') {
                onStatus?.(String(message.message ?? 'Ошибка дополнения.'));
                const waiter = waiters.get(message.id);
                if (waiter) {
                    refused.add(message.id);
                    waiter(null);
                    waiters.delete(message.id);
                }
                return;
            }
            const waiter = waiters.get(message?.id);
            if (!waiter) {
                return;
            }
            waiter(acceptCompletion(message.id, message));
            waiters.delete(message.id);
        };
        ws.onclose = () => {
            if (gen !== generation) {
                return;
            }
            socket = null;
            settleOpened();
            failAll();
        };
    };

    const dropSocket = () => {
        generation += 1;
        const current = socket;
        socket = null;
        settleOpened();
        failAll();
        try {
            current?.close(1000);
        } catch { /* already closed */ }
    };

    /**
     * The way of the HTTP: the route `/v1/complete` of the server.
     *
     * The WebSocket is the fast way, but a server may have no bridge of the completion
     * on it: the HTTP route is the way back. The token of the server goes in the header.
     *
     * @param {object} body
     * @param {{ isCancellationRequested?: boolean, onCancellationRequested?: Function }|undefined} signal
     * @param {number} gen
     * @returns {Promise<string|null>}
     */
    const askHttp = async (body, signal, gen) => {
        const url = typeof endpoint?.complete === 'string' ? endpoint.complete : '';
        if (!url || typeof fetchImpl !== 'function') {
            return null;
        }
        if (signal?.isCancellationRequested || gen !== generation) {
            return null;
        }
        const controller = new AbortController();
        const cancel = () => controller.abort();
        signal?.onCancellationRequested?.(cancel);
        try {
            const response = await fetchImpl(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${typeof endpoint.token === 'string' ? endpoint.token : ''}`,
                },
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (!response?.ok) {
                onStatus?.(`Дополнение по HTTP: ${response?.status ?? 'ошибка'}.`);
                return null;
            }
            const answer = await response.json();
            const text = typeof answer?.text === 'string' ? answer.text : '';
            return text ? text : null;
        } catch (error) {
            if (error?.name !== 'AbortError') {
                onStatus?.(error?.message || String(error));
            }
            return null;
        }
    };

    return {
        connect(next) {
            dropSocket();
            endpoint = next;
            refused.clear();
            open();
        },
        close() {
            dropSocket();
        },
        request(body, signal) {
            const gen = generation;
            const sendNow = () => new Promise((resolve) => {
                if (gen !== generation || !socket || socket.readyState !== 1) {
                    resolve(null);
                    return;
                }
                const finish = (value) => resolve(value);
                waiters.set(body.id, finish);
                const cancel = () => {
                    if (waiters.get(body.id) !== finish) {
                        return;
                    }
                    waiters.delete(body.id);
                    // **The server stops the request.** The user typed on, and the answer of
                    // a text that is no longer there is paid for and never used.
                    try {
                        if (socket && socket.readyState === 1) {
                            socket.send(JSON.stringify({ type: 'cancel', id: body.id }));
                        }
                    } catch { /* the socket is gone */ }
                    finish(null);
                };
                if (signal?.isCancellationRequested) {
                    cancel();
                    return;
                }
                signal?.onCancellationRequested?.(cancel);
                socket.send(JSON.stringify(body));
            });
            const ask = async () => {
                const text = await sendNow();
                if (text !== null) {
                    return text;
                }
                // The question is stale — the user typed on, or the socket is another one
                // now. No other way must ask it again: it would be the same paid question.
                if (signal?.isCancellationRequested || gen !== generation) {
                    return null;
                }
                // The server refused the request: the HTTP way would only repeat it.
                const wasRefused = refused.has(body.id);
                refused.delete(body.id);
                if (wasRefused) {
                    return null;
                }
                return askHttp(body, signal, gen);
            };
            if (socket && socket.readyState === 1) {
                return ask();
            }
            if (signal?.isCancellationRequested) {
                return Promise.resolve(null);
            }
            return opened.then(ask);
        },
        isOpen() {
            return Boolean(socket && socket.readyState === 1);
        },
    };
}

function offsetIn(text, position) {
    const lines = String(text ?? '').split('\n');
    const line = Math.min(Math.max(position?.line ?? 0, 0), Math.max(0, lines.length - 1));
    let offset = 0;
    for (let i = 0; i < line; i++) {offset += lines[i].length + 1;}
    const character = Math.min(Math.max(position?.character ?? 0, 0), lines[line].length);
    return offset + character;
}

function sameDocument(left, right) {
    if (!left || !right) {return false;}
    if (left === right) {return true;}
    const key = (doc) => {
        const uri = doc.uri;
        if (!uri) {return '';}
        if (typeof uri.toString === 'function' && uri.toString !== Object.prototype.toString) {
            const text = uri.toString();
            if (text && text !== '[object Object]') {return text;}
        }
        return uri.fsPath || uri.path || '';
    };
    const a = key(left);
    const b = key(right);
    return Boolean(a) && a === b;
}

/**
 * Ghost text that still belongs at the live cursor. Null when the buffer changed into something else.
 * insertText is only the characters the user has not typed. The range is that cursor, so the editor inserts instead of replacing the line.
 * @param {{ insertText: string, snapshot: string, anchor: { line: number, character: number }, liveText: string, liveCursor: { line: number, character: number } }} input
 * @returns {{ insertText: string, start: { line: number, character: number }, end: { line: number, character: number } }|null}
 */
export function liveInsertion({ insertText, snapshot, anchor, liveText, liveCursor }) {
    const insertion = String(insertText ?? '');
    if (!insertion || !anchor || !liveCursor) {return null;}
    if (liveCursor.line !== anchor.line || liveCursor.character < anchor.character) {return null;}
    const source = String(snapshot ?? '');
    const live = String(liveText ?? '');
    const origin = offsetIn(source, anchor);
    const head = source.slice(0, origin);
    const tail = source.slice(origin);
    if (!live.startsWith(head) || !live.endsWith(tail)) {return null;}
    const typed = live.slice(head.length, live.length - tail.length);
    if (typed.includes('\n') || typed.length !== liveCursor.character - anchor.character) {return null;}
    if (!insertion.startsWith(typed) || typed.length === insertion.length) {return null;}
    // The editor paints ghost text only for a pure insertion. The range is the cursor,
    // and insertText is the part the user has not typed yet.
    return {
        insertText: insertion.slice(typed.length),
        start: { line: liveCursor.line, character: liveCursor.character },
        end: { line: liveCursor.line, character: liveCursor.character },
    };
}

function cursorNow(vscode, document, anchor, version) {
    const editor = vscode.window?.activeTextEditor;
    const active = editor?.selection?.active;
    if (editor && active && sameDocument(editor.document, document)) {
        return { line: active.line, character: active.character };
    }
    if (document.version === version) {return anchor;}
    return null;
}

/**
 * The guard of the size of the document.
 *
 * The bridge of the server refuses a line of the caret that is longer than half a
 * megabyte (`MAX_LINE_BYTES` of `agent/autocomplete.js`). The editor asks before the
 * server does: a refusal of the server is an error in the panel, and the user would see
 * nothing at all.
 *
 * @param {string} text
 * @param {{ line: number, character: number }} cursor
 * @returns {boolean} whether the document may be sent
 */
export function completionFits(text, cursor) {
    const lines = String(text ?? '').split('\n');
    const line = Math.min(Math.max(cursor?.line ?? 0, 0), Math.max(0, lines.length - 1));
    return Buffer.byteLength(lines[line] ?? '', 'utf8') <= MAX_LINE_BYTES;
}

/**
 * Whether the place is worth a question.
 *
 * A completion is asked on every pause of the typing, and a place where there is nothing
 * to continue is a place where the model invents something nobody asked for — and the house
 * pays for the invention. The editor does not even send the frame there.
 *
 * The cursor must stand **after** something: after a letter, a bracket, a quote, a dot or
 * a space. A cursor at the very start of a line under blank lines is not a place where
 * anything can be completed.
 *
 * @param {any} document the document of the editor
 * @param {{ line: number, character: number }} position the caret
 * @returns {boolean}
 */
export function worthAsking(document, position) {
    // The editor API is the only way to know what is above the cursor. A document that
    // does not give it is not a reason to refuse: the house asks.
    if (typeof document?.lineAt !== 'function') {
        return true;
    }
    const line = String(document.lineAt(position?.line ?? 0)?.text ?? '');
    const head = line.slice(0, position?.character ?? 0);
    if (head.trim()) {
        return true;
    }
    // A new line under code is a place where a completion is expected — the closing brace,
    // the next statement. Only a place with nothing above it is not asked about.
    for (let index = (position?.line ?? 0) - 1; index >= 0 && index >= (position?.line ?? 0) - 2; index -= 1) {
        if (String(document.lineAt(index)?.text ?? '').trim()) {
            return true;
        }
    }
    return false;
}

/**
 * The provider of the ghost text.
 *
 * `client.request` takes the frame and answers with the text. The **model** is named by the
 * `settings` of the caller: the panel keeps its own choice, and the setting of the
 * extension is only the default.
 *
 * @param {any} vscode the API of the editor
 * @param {{ request: Function, settings?: Function }} client the client of the completion
 * @param {Function} [getSettings] the settings of the extension (the fallback)
 * @param {Function} [onError] the reporter of the errors
 * @returns {object} the registration
 */
export function registerAgentCompletion(vscode, client, getSettings, onError) {
    let seq = 0;
    let ticket = 0;
    const settingsOf = typeof client?.settings === 'function' ? client.settings : getSettings;
    return vscode.languages.registerInlineCompletionItemProvider(
        [{ scheme: 'file' }, { scheme: 'untitled' }],
        {
            async provideInlineCompletionItems(document, position, _context, token) {
                const settings = settingsOf();
                if (!settings.completionEnabled) {
                    return { items: [] };
                }
                const mine = ++ticket;
                const cancelled = await wait(settings.debounceMs, token);
                if (cancelled || token?.isCancellationRequested || mine !== ticket) {
                    return undefined;
                }
                const anchor = { line: position.line, character: position.character };
                const snapshot = document.getText();
                const version = document.version;
                try {
                    const id = String(++seq);
                    const filePath = document.uri.scheme === 'file' ? document.uri.fsPath : undefined;
                    if (!completionFits(snapshot, anchor)) {
                        return { items: [] };
                    }
                    // Nothing to continue: the frame is not even sent.
                    if (!worthAsking(document, position)) {
                        return { items: [] };
                    }
                    // The bridge of the server takes the **whole** document and cuts the
                    // window around the caret itself. So the frame carries the file as it
                    // is, and the caret is the place of it in the file.
                    //
                    // The model of the completion is the one of the user: it is separate
                    // from the model of the agent, and the frame names it.
                    const body = completionRequest({
                        id,
                        language: document.languageId,
                        path: filePath,
                        content: snapshot,
                        cursor: anchor,
                        model: settings.completionModel,
                    });
                    if (!body) {
                        return { items: [] };
                    }
                    if (mine !== ticket || token?.isCancellationRequested) {
                        return undefined;
                    }
                    const text = await client.request(body, token);
                    if (!getSettings().completionEnabled) {
                        return { items: [] };
                    }
                    if (mine !== ticket || token?.isCancellationRequested) {
                        return undefined;
                    }
                    if (!text) {
                        return undefined;
                    }
                    const liveCursor = cursorNow(vscode, document, anchor, version);
                    // The answer of the server is already the text to insert: it cut the
                    // fence and the echo of the buffer itself (`fitInsertion`). A second
                    // trim here would eat the indentation of the insertion.
                    const placed = liveCursor && liveInsertion({
                        insertText: text,
                        snapshot,
                        anchor,
                        liveText: document.getText(),
                        liveCursor,
                    });
                    if (!placed) {
                        return undefined;
                    }
                    // Without a range, the editor replaces the current word through the end of the line
                    // and then hides the item unless that text is a prefix of the insertion.
                    const range = new vscode.Range(placed.start.line, placed.start.character, placed.end.line, placed.end.character);
                    return {
                        items: [{
                            insertText: placed.insertText,
                            filterText: placed.insertText,
                            range,
                        }],
                    };
                } catch (error) {
                    if (mine !== ticket || token?.isCancellationRequested) {
                        return undefined;
                    }
                    onError?.(error?.message || 'Ошибка дополнения.');
                    return { items: [] };
                }
            },
        },
    );
}
