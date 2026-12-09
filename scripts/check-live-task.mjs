/**
 * The check of the live task: the real server, the real tools of the editor, the real
 * files of the project.
 *
 * The check does what the panel of the extension does:
 *
 *   1. says `hello` over the bus of a running `ai-serve`;
 *   2. publishes the tools of the editor — the server calls them back;
 *   3. starts a run with the task of the check;
 *   4. answers every request of a tool with the **real** work of the editor: the files
 *      are read, written and the commands are run in the shell of the machine.
 *
 * It is the proof that the whole chain lives: the model, the tools, the files of the
 * project and the answer that comes back.
 *
 *   node scripts/check-live-task.mjs <url> <token> <folder> [task]
 */
import { createBus } from '../src/agent/bus.mjs';
import { executeProcessing } from '../src/agent/processing.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';
const folder = process.argv[4] || process.cwd();
const task = process.argv[5] || 'Скажи «готово» и ничего не меняй.';

const messages = [];
const statuses = [];
const tools = [];
const started = Date.now();

/**
 * The status of the connection: only the last few are kept — the loop of the retries
 * would fill the memory of the check with the same line.
 * @param {object} message
 * @returns {void}
 */
const onStatus = (message) => {
    statuses.push(message);
    if (statuses.length > 20) {
        statuses.splice(0, statuses.length - 20);
    }
};

const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    shell: 'powershell',
    onToolRequest: async (frame, cwd, signal) => {
        const root = typeof cwd === 'string' && cwd.trim() ? cwd : folder;
        tools.push(frame?.name ?? '?');
        // The work of the editor: the real files of the project.
        const io = {
            root,
            suppressHistory: true,
            shell: 'powershell',
            terminalVisibility: 'hide',
            readMemory: new Map(),
            note: () => 'disk',
            async preload() {
                return { files: 0, bytes: 0, spilled: 0 };
            },
        };
        const result = await executeProcessing(frame, io, signal);
        if (result?.error) {
            console.log(`    the tool ${frame?.name} failed: ${result.error}`);
        }
        return result;
    },
    onMessage: (message) => messages.push(message),
    onStatus,
});

/**
 * The wait of a condition: the answer of the server comes when it comes.
 * @param {Function} check
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
const until = async (check, timeoutMs = 900_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check()) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return false;
};

const fail = (message) => {
    console.error(`FAIL: ${message}`);
    bus.close();
    process.exit(1);
};

bus.connect({ url, token });

if (!await until(() => statuses.some((status) => status.state === 'ready'), 15_000)) {
    fail(`the server did not answer the greeting: ${JSON.stringify(statuses)}`);
}
console.log('ok  the greeting is answered');

// The run of the task.
const result = await bus.submit({
    command: 'run',
    prompt: task,
    cwd: folder,
    approve: 'all',
    maxTurns: 40,
});
if (result?.error) {
    fail(`the run did not start: ${result.error}`);
}

const ended = messages.find((message) => message.type === 'run.ended');
if (!await until(() => messages.some((message) => message.type === 'run.ended'))) {
    fail('the run did not end in time');
}

const last = messages.filter((message) => message.type === 'run.ended').at(-1);
const answer = messages
    .filter((message) => message.type === 'text')
    .map((message) => message.text)
    .join('');

console.log('---- the run ----');
console.log('the status  :', last?.status);
console.log('the tools   :', tools.length, 'calls:', [...new Set(tools)].join(', '));
console.log('the time    :', Math.round((Date.now() - started) / 1000), 's');
console.log('---- the answer ----');
console.log(answer.slice(0, 2000));

const failed = last?.status && last.status !== 'completed';
if (failed) {
    fail(`the run ended as ${last?.status}`);
}
console.log('ok  the run is over');
bus.close();
process.exit(0);
