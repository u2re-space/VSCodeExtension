/**
 * The check of the terminal of the agent against the real server.
 *
 * The editor holds the tool `run_command` for itself: the model asks for it, and the
 * editor runs it in the terminal of the editor — not in the process of the server.
 *
 * The check starts a run on the bus of a running `ai-serve` and waits for the call of
 * the tool `run_command`. The server asks the holder of the tool, and the holder is the
 * editor — so the frame `tool.request` must arrive, and it must name the tool and the
 * command.
 *
 *   node scripts/check-terminal.mjs [url] [token]
 */
import { createBus } from '../src/agent/bus.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';

/** The tool of the editor: it answers the call of the server with its own answer. */
const heldTools = ['run_command', 'read_file', 'write_file', 'list_files', 'search_files'];

const requests = [];
const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    onMessage: (message) => requests.push(message),
    onStatus: (message) => console.log('[status]', message.state, message.detail ?? ''),
    // The editor holds the tools of the run: the server asks the editor to run them.
    onToolRequest: async (frame) => {
        console.log('the server asks the editor to run:', frame.name, JSON.stringify(frame.args ?? {}));
        if (frame.name === 'run_command') {
            // The answer of the editor: the command ran in the terminal of the editor.
            return { output: 'status: exit code 0\n--- stdout ---\nhello from the terminal\n', summary: 'exit code 0' };
        }
        return { error: `the tool ${frame.name} is not run by this check` };
    },
});

const until = async (check, timeoutMs = 120000) => {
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
if (!await until(() => requests.some((message) => message.type === 'status' && message.state === 'ready'), 10000)) {
    console.error('FAIL: the server did not answer the greeting.');
    process.exit(1);
}
console.log('ok  the greeting is answered');

// The run: the model is asked to run a command in the terminal of the editor.
const started = bus.submit({
    command: 'run',
    prompt: 'Run the command "echo hello-from-the-terminal" with the tool run_command. Use only that tool.',
    cwd: process.cwd(),
    approve: 'all',
    model: 'minimax/minimax-m3.1-flash',
});
const result = started && typeof started.then === 'function' ? await started : started;
if (result?.error) {
    console.error(`FAIL: the server refused the run: ${result.error}`);
    process.exit(1);
}
console.log('ok  the run started');

// The server must ask the editor to run the command — not run it itself.
const asked = await until(() => requests.some((message) => message.type === 'tool'), 120000);
const toolRequest = requests.find((message) => message.type === 'tool');
if (!asked || !toolRequest) {
    console.error('FAIL: the server did not ask the editor to run the command.');
    console.error('the messages of the run:', JSON.stringify(requests.slice(-6)).slice(0, 600));
    process.exit(1);
}

console.log('ok  the server asked the editor to run the tool:', toolRequest.name);
console.log('    the arguments:', JSON.stringify(toolRequest.args ?? {}).slice(0, 200));

const words = requests.filter((message) => message.type === 'text').map((message) => message.text).join('');
console.log('    the words of the agent:', JSON.stringify(words.slice(0, 200)));

// The arguments of the call travel as a text of JSON.
let args = toolRequest.args ?? {};
if (typeof args === 'string') {
    try {
        args = JSON.parse(args);
    } catch {
        args = {};
    }
}
const command = String(args?.command ?? '');
console.log('    the command:', JSON.stringify(command));

// The name of the tool carries the prefix of the client: `vscode__run_command`. The
// editor finds its own implementation by the name **without** the prefix — and the
// server asks it by that name.
const localName = String(toolRequest.name ?? '').replace(/^vscode__/, '');
const ok = localName === 'run_command' && command.includes('hello-from-the-terminal');
console.log(ok ? 'ok  the command went through the terminal of the editor' : 'FAIL: the wrong tool was asked for.');

bus.close();
process.exit(ok ? 0 : 1);
