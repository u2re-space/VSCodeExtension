/**
 * The probe of the context of a run.
 *
 * The probe runs a task and counts the **bytes** the model got: the output of every
 * tool is the context of the next turn, and a context of hundreds of kilobytes leaves
 * the model no room to think. The probe says the size of the context and the number of
 * the turns, so the two are seen together.
 *
 *   node scripts/probe-context.mjs <prompt> [maxTurns] [url] [token] [cwd]
 */
import fs from 'node:fs';
import path from 'node:path';

import { createBus } from '../src/agent/bus.mjs';
import { createWorkspaceIo, executeProcessing } from '../src/agent/processing.mjs';

const prompt = process.argv[2] || 'Посчитай файлы в папке src.';
const budget = Number(process.argv[3]) || 120;
const url = process.argv[4] || 'ws://127.0.0.1:8765';
const token = process.argv[5] || '';
const cwd = process.argv[6] || process.cwd();

const statuses = [];
const calls = [];
let bytes = 0;

const vscode = {
    Uri: {
        file: (p) => ({ fsPath: p, scheme: 'file', path: p.replace(/\\/g, '/') }),
        joinPath: (base, ...parts) => ({
            fsPath: path.join(base.fsPath, ...parts),
            scheme: base.scheme,
            path: path.join(base.fsPath, ...parts).replace(/\\/g, '/'),
        }),
    },
    workspace: {
        workspaceFolders: [{ uri: { fsPath: cwd, scheme: 'file' } }],
        textDocuments: [],
        fs: {
            async stat(uri) {
                const st = fs.statSync(uri.fsPath);
                return { type: st.isDirectory() ? 2 : 1, size: st.size, ctime: 0, mtime: 0 };
            },
            async readDirectory(uri) {
                return fs.readdirSync(uri.fsPath, { withFileTypes: true })
                    .map((entry) => {
                        let type = 0;
                        try {
                            const st = fs.lstatSync(path.join(uri.fsPath, entry.name));
                            type = st.isSymbolicLink() ? 64 : (st.isDirectory() ? 2 : 1);
                        } catch {
                            type = 0;
                        }
                        return [entry.name, type];
                    });
            },
            async readFile(uri) {
                return fs.readFileSync(uri.fsPath);
            },
        },
    },
};

const io = createWorkspaceIo(vscode, cwd);

const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    onMessage: (message) => {
        if (message.type === 'tool' && message.phase === 'done') {
            const text = String(message.output ?? '');
            bytes += Buffer.byteLength(text, 'utf8');
            calls.push({ name: message.name, bytes: Buffer.byteLength(text, 'utf8') });
        }
    },
    onStatus: (message) => statuses.push(message),
    onToolRequest: async (frame) => await executeProcessing(frame, io),
});

const until = async (check, timeoutMs = 300_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check()) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
    }
    return false;
};

bus.connect({ url, token });
if (!await until(() => statuses.some((s) => s.state === 'ready'), 15000)) {
    console.error('FAIL: the server did not answer');
    process.exit(1);
}

const started = bus.submit({
    command: 'run',
    prompt,
    cwd,
    approve: 'all',
    maxTurns: budget,
});
const result = started && typeof started.then === 'function' ? await started : started;
if (result?.error) {
    console.error(`FAIL: the run was refused: ${result.error}`);
    process.exit(1);
}

await until(
    () => statuses.some((s) => s.state === 'idle' && s.detail !== ''),
    600_000,
);

const byName = new Map();
for (const call of calls) {
    const item = byName.get(call.name) ?? { count: 0, bytes: 0 };
    item.count += 1;
    item.bytes += call.bytes;
    byName.set(call.name, item);
}

console.log('');
console.log('=== the context of the run ===');
console.log(`the tool calls: ${calls.length}`);
console.log(`the bytes of the context: ${(bytes / 1024).toFixed(1)} KiB`);
console.log('');
for (const [name, item] of [...byName.entries()].sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(`  ${name.padEnd(16)} ${String(item.count).padStart(3)} calls  ${(item.bytes / 1024).toFixed(1).padStart(8)} KiB`);
}

bus.close();
process.exit(0);
