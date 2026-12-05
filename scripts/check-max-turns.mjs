/**
 * The check of the budget of the turns — the proof that the server **honours** it.
 *
 * The check connects to the bus of a running `ai-serve` over a real WebSocket and does
 * what the extension does when the panel starts a run:
 *
 *   1. says `hello` with the name of the editor and the version of the protocol;
 *   2. starts a run with a budget of the turns — the server must **accept** the field:
 *      the list of the fields of a `start` frame is closed, and a field the server does
 *      not know is an error, not a silence;
 *   3. waits for the run to hit the budget — the server says `The limit of the turns is
 *      reached: N.`, and the N must be the budget of the frame, not the flat 24 of the
 *      house.
 *
 *   It is the proof that the frames of the extension are the frames of the server, and
 *   that the budget of the mode of the panel really reaches the loop of the model.
 *
 *   node scripts/check-max-turns.mjs [url] [token]
 */
import { createBus } from '../src/agent/bus.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';

/** The budget of the check: it is small, so the check is quick. */
const BUDGET = 2;

const messages = [];
const statuses = [];
const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    onMessage: (message) => messages.push(message),
    onStatus: (message) => statuses.push(message),
});

/** The wait of a condition: the answer of the server comes when it comes. */
const until = async (check, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check()) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return false;
};

const fail = (message) => {
    console.error(`FAIL: ${message}`);
    bus.close();
    process.exit(1);
};

bus.connect({ url, token });

if (!await until(() => statuses.some((status) => status.state === 'ready'))) {
    fail(`the server did not answer the greeting: ${JSON.stringify(statuses)}`);
}
console.log('ok  the greeting is answered');

// The run: the budget goes in the frame, and the server must take it.
const before = bus.sent().length;
const started = bus.submit({
    command: 'run',
    prompt: 'the check of the budget of the turns: keep calling the tools of the editor',
    cwd: process.cwd(),
    approve: 'all',
    maxTurns: BUDGET,
});
const result = started && typeof started.then === 'function' ? await started : started;
if (result?.error) {
    fail(`the client refused the run: ${result.error}`);
}
const frame = bus.sent().slice(before).find((item) => item.type === 'start');
if (!frame) {
    fail('the frame of the run did not go out');
}
if (frame.maxTurns !== BUDGET) {
    fail(`the frame carries ${frame.maxTurns} and not ${BUDGET}`);
}
console.log(`ok  the frame of the run carries the budget: ${BUDGET}`);

// The server must not refuse the field: the list of the fields of a `start` frame is
// closed, and a field the server does not know is an error, not a silence.
const refused = await until(
    () => messages.some((message) => message.type === 'status' && message.state === 'error'),
    3000,
);
if (refused) {
    const detail = messages
        .filter((message) => message.type === 'status' && message.state === 'error')
        .map((message) => message.detail || message.text || '')
        .join('; ');
    fail(`the server refused the run: ${detail}`);
}
console.log('ok  the server refused nothing');

// The budget must reach the loop of the model: the warning of the server names it.
const warning = await until(
    () => messages.some((message) => message.type === 'log' && /the limit of the turns is reached/i.test(String(message.text ?? ''))),
    180_000,
);
if (!warning) {
    fail('the server did not reach the limit of the turns');
}
const said = messages
    .filter((message) => message.type === 'log')
    .map((message) => String(message.text ?? ''))
    .find((text) => /the limit of the turns is reached/i.test(text));
const named = Number(String(said).match(/reached:\s*(\d+)/)?.[1] ?? -1);
if (named !== BUDGET) {
    fail(`the server named the budget ${named} and not ${BUDGET}: ${said}`);
}
console.log(`ok  the server reached the budget of the frame: ${named}`);

bus.close();
process.exit(0);
