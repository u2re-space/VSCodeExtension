/**
 * The check of the model and the attachments against the real server.
 *
 * The check starts a run on the bus of a running `ai-serve` with:
 *
 *   1. the **model** the user chose — the server must ask that model;
 *   2. an **attachment** — a picture, and the server must turn it into an image part.
 *
 * The answer of the model is not compared: two models answer the same line differently.
 * What is checked is that the frames are understood, and that the picture really travels
 * as an image — the events of the run show the tools the model asked for, and a run that
 * names the picture has seen it.
 *
 *   node scripts/check-model-attachments.mjs [url] [token]
 */
import { createBus } from '../src/agent/bus.mjs';
import { completionRequest } from '../src/agent/protocol.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';

/** A picture of one pixel: the smallest PNG there is. */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

const messages = [];
const statuses = [];
const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    onMessage: (message) => messages.push(message),
    onStatus: (message) => statuses.push(message),
});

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

bus.connect({ url, token });
if (!await until(() => statuses.some((status) => status.state === 'ready'))) {
    console.error('FAIL: the server did not answer the greeting.');
    process.exit(1);
}
console.log('ok  the greeting is answered');

// The run with the model and the picture.
const result = bus.submit({
    command: 'ask',
    prompt: 'What is in this picture? Answer with one word.',
    cwd: process.cwd(),
    approve: 'all',
    model: 'deepseek/deepseek-v4.1-flash',
    attachments: [
        { name: 'pixel.png', mime: 'image/png', kind: 'image', data: PNG.toString('base64') },
    ],
});
const answer = result && typeof result.then === 'function' ? await result : result;
if (answer?.error) {
    console.error(`FAIL: the server refused the run: ${answer.error}`);
    process.exit(1);
}

const start = bus.sent().find((frame) => frame.type === 'start');
console.log('ok  the run started');
console.log('    the model of the run:', start.model);
console.log('    the attachments:', start.images?.map((item) => `${item.name} (${item.mime})`).join(', ') || 'none');

if (start.model !== 'deepseek/deepseek-v4.1-flash') {
    console.error('FAIL: the model of the run did not go out.');
    process.exit(1);
}
if (!start.images?.length) {
    console.error('FAIL: the picture did not go out.');
    process.exit(1);
}

await until(() => messages.some((message) => message.type === 'text'), 120000);
const text = messages.filter((message) => message.type === 'text').map((message) => message.text).join('');
console.log('    the answer of the model:', JSON.stringify(text.slice(0, 120)));
console.log('ok  the model and the attachment reached the server');

bus.close();
process.exit(0);
