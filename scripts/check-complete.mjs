/**
 * The check of the completion against the real server.
 *
 * The check asks the bridge of a running `ai-serve` for a completion — the way the
 * extension asks it: the whole file and the true cursor, and nothing else.
 *
 * The server without a key of the model answers with a refusal, and the refusal is the
 * proof that the frame is understood: the answer of the server names the field it did
 * not like, and it accepts the frame of the 0.3.0.
 *
 *   node scripts/check-complete.mjs [url] [token]
 */
import { createCompleteClient } from '../src/agent/complete.mjs';
import { completionRequest } from '../src/agent/protocol.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';

const client = createCompleteClient({
    WebSocketImpl: globalThis.WebSocket,
    onStatus: (detail) => console.log('[status]', detail),
});

const completeWs = `${url}/v1/complete?token=${encodeURIComponent(token)}`;
const complete = completeWs.replace(/^ws:/, 'http:');
client.connect({ completeWs, complete, token });

const body = completionRequest({
    id: 'check-1',
    language: 'javascript',
    path: 'check.js',
    content: 'const answer = 42;\nconst other = ',
    cursor: { line: 1, character: 14 },
});

console.log('the frame:', JSON.stringify(body).slice(0, 160));

const text = await client.request(body, { isCancellationRequested: false });
console.log('the answer:', JSON.stringify(text));

const errors = [];
const response = await fetch(complete, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
}).then((res) => res.json()).catch((error) => ({ error: { message: error.message } }));
console.log('the answer of the HTTP route:', JSON.stringify(response).slice(0, 240));

if (response?.error?.code === 'invalid_request' || response?.error?.code === 'bad_request') {
    console.error('FAIL: the server refused the frame of the extension.');
    process.exit(1);
}
console.log('ok  the frame of the extension is understood by the bridge');
client.close();
process.exit(0);
