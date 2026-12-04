/**
 * The check of the extension against the real server.
 *
 * The check connects to the bus of a running `ai-serve` over a real WebSocket and does
 * what the extension does:
 *
 *   1. says `hello` with the name of the editor and the version of the protocol;
 *   2. publishes the tools of the editor — the server must show them under the name
 *      with the prefix of the client (`vscode__read_file`);
 *   3. starts a run with the list of the tools the editor holds — the server checks
 *      every name of the list, and a name it does not know is an error;
 *   4. claims the run of itself.
 *
 *   It is the proof that the frames of the extension are the frames of the server.
 *
 *   node scripts/check-server.mjs [url] [token]
 */
import { createBus } from '../src/agent/bus.mjs';
import { PROCESSABLE } from '../src/agent/protocol.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';
const httpURL = url.replace(/^ws:/, 'http:').replace(/\/$/, '');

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
console.log(`    the protocol of the server: ${bus.protocol() || '(none)'}`);

const frames = bus.sent();
const hello = frames.find((frame) => frame.type === 'hello');
if (!hello || hello.name !== 'vscode' || !hello.protocol) {
    fail(`the greeting is wrong: ${JSON.stringify(hello)}`);
}
console.log('ok  the greeting names the editor and the protocol');

const register = frames.find((frame) => frame.type === 'tools.register');
if (!register || !register.tools.length) {
    fail('the tools of the editor did not go out');
}
console.log(`ok  the tools of the editor went out: ${register.tools.length}`);

// The server shows the tools of the client under the name with the prefix of it.
const listed = await fetch(`${httpURL}/v1/tools`, { headers: { Authorization: `Bearer ${token}` } })
    .then((response) => response.json())
    .catch(() => null);
const mine = (listed?.tools ?? []).filter((tool) => String(tool.name).startsWith('vscode__'));
if (!mine.length) {
    fail('the server does not show the tools of the editor');
}
console.log(`ok  the server shows them: ${mine.map((tool) => tool.name).join(', ')}`);

// The run: the server checks every name of the list of the tools the editor holds.
const started = bus.submit({
    command: 'ask',
    prompt: 'the check of the extension',
    cwd: process.cwd(),
    approve: 'all',
});
const result = started && typeof started.then === 'function' ? await started : started;
if (result?.error) {
    fail(`the server refused the run: ${result.error}`);
}
const start = bus.sent().find((frame) => frame.type === 'start');
console.log(`ok  the run started with ${start.processing.length} tools held`);

const refused = await until(() => messages.some((message) => message.type === 'status' && message.state === 'error'), 3000);
if (refused) {
    fail(`the server refused something: ${JSON.stringify(messages.filter((message) => message.type === 'status'))}`);
}
console.log('ok  the server refused nothing');

bus.close();
process.exit(0);
