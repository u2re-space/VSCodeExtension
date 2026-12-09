/**
 * The probe of the continuation.
 *
 * The probe starts a run with a small budget of the turns — so it stops at the limit —
 * and then continues it with a second run. The second run must **see** the conversation
 * of the first one: the model continues the work from the point where it stopped, and
 * it does not begin from nothing.
 *
 *   node scripts/probe-continue.mjs [url] [token] [cwd]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { createBus } from '../src/agent/bus.mjs';
import { createWorkspaceIo, executeProcessing } from '../src/agent/processing.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:34072';
const token = process.argv[3] || '';
const cwd = process.argv[4] || process.cwd();

const statuses = [];
const messages = [];
const names = [];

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
            async writeFile(uri, bytes) {
                await fs.promises.writeFile(uri.fsPath, bytes);
            },
        },
    },
};

const io = createWorkspaceIo(vscode, cwd);

const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    onMessage: (message) => {
        messages.push(message);
        if (message.type === 'tool' && message.phase === 'done') {
            names.push(message.name);
            console.log(`  tool ${message.name} — ${message.summary ?? ''}`);
        }
        if (message.type === 'textDone') {
            console.log(`the answer: ${String(message.text ?? '').slice(0, 260).replace(/\n/g, ' | ')}`);
        }
        if (message.type === 'log' && /limit of the turns/i.test(String(message.text ?? ''))) {
            console.log(`  ** ${message.text}`);
        }
    },
    onStatus: (message) => statuses.push(message),
    onApproval: async () => true,
    onToolRequest: async (frame) => await executeProcessing(frame, io),
});

const until = async (check, timeoutMs = 300_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check()) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
};

bus.connect({ url, token });
if (!await until(() => statuses.some((s) => s.state === 'ready'), 20_000)) {
    console.error('FAIL: the server did not answer the greeting');
    process.exit(1);
}

// The first run: a tiny budget of the turns, so it stops at the limit.
console.log('=== the first run ===');
const first = bus.submit({
    command: 'run',
    prompt: 'Прочитай файл package.json и назови его имя.',
    cwd,
    approve: 'all',
    maxTurns: 1,
});
const firstResult = first && typeof first.then === 'function' ? await first : first;
if (firstResult?.error) {
    console.error(`FAIL: the run was refused: ${firstResult.error}`);
    process.exit(1);
}
await until(
    () => messages.some((m) => m.type === 'log' && /limit of the turns/i.test(String(m.text ?? ''))),
    300_000,
);
console.log(`the run ended: ${JSON.stringify(bus.lastRun())}`);

// The second run: it continues the first one.
console.log('');
console.log('=== the continuation ===');
messages.length = 0;
names.length = 0;
const second = bus.submit({
    command: 'run',
    prompt: 'Продолжи с того места, где остановился.',
    cwd,
    approve: 'all',
    maxTurns: 4,
    continue: bus.lastRun().runId,
});
const secondResult = second && typeof second.then === 'function' ? await second : second;
if (secondResult?.error) {
    console.error(`FAIL: the continuation was refused: ${secondResult.error}`);
    process.exit(1);
}
await until(
    () => messages.some((m) => m.type === 'textDone')
        || messages.some((m) => m.type === 'log' && /limit of the turns/i.test(String(m.text ?? ''))),
    300_000,
);
console.log(`the tools of the continuation: ${names.join(', ') || '(none)'}`);

bus.close();
process.exit(0);
