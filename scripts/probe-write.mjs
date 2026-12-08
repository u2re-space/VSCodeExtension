/**
 * The probe of a run that writes.
 *
 * The probe starts a run on the bus of a running `ai-serve`, claims it, and grants the
 * rights of every tool — the way the panel does when the user says "always". Then it
 * prints every event of the run: the tools, their answers and the files that changed.
 *
 * The point of the probe: a run that says "I will implement it" must **change** the
 * files of the project. A run that only reads them has not done anything.
 *
 *   node scripts/probe-write.mjs <prompt> [maxTurns] [url] [token] [cwd]
 */
import fs from 'node:fs';
import path from 'node:path';

import { createBus } from '../src/agent/bus.mjs';
import { createWorkspaceIo, executeProcessing } from '../src/agent/processing.mjs';

const prompt = process.argv[2] || 'Добавь в README.md строку "Привет".';
const budget = Number(process.argv[3]) || 120;
const url = process.argv[4] || 'ws://127.0.0.1:8765';
const token = process.argv[5] || '';
const cwd = process.argv[6] || process.cwd();

const statuses = [];
const changes = [];
let calls = 0;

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
            async createDirectory(uri) {
                await fs.promises.mkdir(uri.fsPath, { recursive: true });
            },
        },
    },
};

const io = createWorkspaceIo(vscode, cwd);

const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    onMessage: (message) => {
        if (message.type === 'tool' && message.phase === 'done') {
            calls += 1;
            console.log(`${String(calls).padStart(3)}. tool ${message.name} ${message.ok ? 'ok' : 'FAILED'} — ${message.summary ?? ''}`);
            for (const change of message.changes ?? []) {
                changes.push(change);
                console.log(`     the change: ${change.op ?? ''} ${change.path ?? ''}`);
            }
            if (message.error) {
                console.log(`     the error: ${message.error}`);
            }
        }
        if (message.type === 'textDone') {
            console.log(`     the answer: ${String(message.text ?? '').slice(0, 240).replace(/\n/g, ' | ')}`);
        }
        if (message.type === 'log' && message.level !== 'info') {
            console.log(`     log(${message.level}): ${String(message.text ?? '').slice(0, 200)}`);
        }
    },
    onStatus: (message) => statuses.push(message),
    // The rights: everything goes — the user said "always".
    onApproval: async () => true,
    onToolRequest: async (frame) => await executeProcessing(frame, io),
});

const until = async (check, timeoutMs = 600_000) => {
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
if (!await until(() => statuses.some((s) => s.state === 'ready'), 15000)) {
    console.error('FAIL: the server did not answer');
    process.exit(1);
}
console.log('ok  the greeting is answered');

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

console.log('');
console.log(`the tool calls: ${calls}`);
console.log(`the changes: ${changes.length}`);
for (const change of changes) {
    console.log(`  ${change.op ?? ''} ${change.path ?? ''}`);
}

bus.close();
process.exit(changes.length ? 0 : 2);
