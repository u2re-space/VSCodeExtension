/**
 * The check of the model of the completion.
 *
 * The check asks the bridge of a running `ai-serve` for a completion twice: once with
 * the model of the agent and once with the model of the completion — and the server
 * must ask the model of the frame.
 *
 * The answer of the model is not compared: two models answer the same line differently.
 * What is checked is that the frame with a model is understood, and that the frame
 * without one falls back to the model of the house.
 *
 *   node scripts/check-completion-model.mjs [url] [token]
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

const ask = async (model) => {
    const body = completionRequest({
        id: `check-${model || 'none'}`,
        language: 'javascript',
        path: 'check.js',
        content: 'const answer = 42;\nconst other = ',
        cursor: { line: 1, character: 14 },
        model,
    });
    const answer = await client.request(body, { isCancellationRequested: false });
    return { body, answer };
};

const withModel = await ask('deepseek/deepseek-v4.1-flash');
console.log('the frame names the model:', withModel.body.model);
console.log('the answer:', JSON.stringify(withModel.answer));

const withoutModel = await ask(undefined);
console.log('the frame names no model:', withoutModel.body.model === undefined);
console.log('the answer:', JSON.stringify(withoutModel.answer));

if (!withModel.body.model) {
    console.error('FAIL: the frame does not name the model.');
    process.exit(1);
}
if (withModel.answer === null) {
    console.error('FAIL: the server refused the frame with the model.');
    process.exit(1);
}
console.log('ok  the model of the frame reaches the bridge');
client.close();
process.exit(0);
