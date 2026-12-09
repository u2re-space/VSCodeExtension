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
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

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

/**
 * The file system of the run: the real files of the project.
 *
 * @param {string} root the root of the project
 * @returns {object} the file system of the tools
 */
function diskIo(root) {
    return {
        root,
        suppressHistory: true,
        shell: 'powershell',
        terminalVisibility: 'hide',
        readMemory: new Map(),
        note: () => 'disk',
        async preload() {
            return { files: 0, bytes: 0, spilled: 0 };
        },
        async stat(abs) {
            try {
                const info = await fs.stat(abs);
                return {
                    isFile: info.isFile(),
                    isDirectory: info.isDirectory(),
                    isSymbolicLink: info.isSymbolicLink(),
                    size: info.size,
                };
            } catch (error) {
                if (error?.code === 'ENOENT') {
                    return null;
                }
                throw error;
            }
        },
        async readFile(abs) {
            try {
                return await fs.readFile(abs);
            } catch (error) {
                if (error?.code === 'ENOENT') {
                    return null;
                }
                throw error;
            }
        },
        async writeFile(abs, text) {
            await fs.mkdir(path.dirname(abs), { recursive: true });
            await fs.writeFile(abs, text);
        },
        async deleteFile(abs) {
            await fs.rm(abs, { force: true });
        },
        async readdir(abs) {
            try {
                const entries = await fs.readdir(abs, { withFileTypes: true });
                return entries.map((entry) => ({
                    name: entry.name,
                    isFile: entry.isFile(),
                    isDirectory: entry.isDirectory(),
                    isSymbolicLink: entry.isSymbolicLink(),
                }));
            } catch {
                return [];
            }
        },
        async copy(from, to, { isDirectory = false } = {}) {
            if (isDirectory) {
                await fs.cp(from, to, { recursive: true });
                return;
            }
            await fs.mkdir(path.dirname(to), { recursive: true });
            await fs.copyFile(from, to);
        },
        /**
         * The command of the agent: it runs in the shell of the machine.
         * @param {{ commandLine: string }} launch the launch of the program
         * @param {{ cwd: string, timeoutMs: number, signal?: AbortSignal|null }} options
         * @returns {Promise<object>}
         */
        async spawn({ commandLine }, { cwd, timeoutMs, signal }) {
            return await new Promise((resolve) => {
                const started = Date.now();
                const child = spawn(commandLine, {
                    cwd,
                    shell: true,
                    windowsHide: true,
                    signal,
                });
                let stdout = '';
                let stderr = '';
                let timedOut = false;
                const timer = setTimeout(() => {
                    timedOut = true;
                    child.kill();
                }, timeoutMs);
                child.stdout?.on('data', (chunk) => {
                    stdout += String(chunk);
                });
                child.stderr?.on('data', (chunk) => {
                    stderr += String(chunk);
                });
                child.on('error', (error) => {
                    clearTimeout(timer);
                    resolve({
                        exitCode: null,
                        stdout,
                        stderr,
                        error: error?.message ?? String(error),
                        durationMs: Date.now() - started,
                        timedOut,
                        cancelled: Boolean(signal?.aborted),
                        truncated: false,
                    });
                });
                child.on('close', (code) => {
                    clearTimeout(timer);
                    resolve({
                        exitCode: code,
                        stdout,
                        stderr,
                        error: null,
                        durationMs: Date.now() - started,
                        timedOut,
                        cancelled: Boolean(signal?.aborted),
                        truncated: false,
                    });
                });
            });
        },
    };
}

/**
 * The socket of the bus, with the trace of its life: the close of it — код и причина —
 * говорит, кто разорвал связь.
 */
class TracedSocket extends globalThis.WebSocket {
    constructor(url, protocols) {
        super(url, protocols);
        this.addEventListener('close', (event) => {
            console.log(`    the socket closed: code=${event.code} reason=${event.reason} clean=${event.wasClean}`);
        });
        this.addEventListener('error', () => {
            console.log('    the socket failed');
        });
    }
}

const bus = createBus({
    WebSocketImpl: TracedSocket,
    shell: 'powershell',
    onToolRequest: async (frame, cwd, signal) => {
        const root = typeof cwd === 'string' && cwd.trim() ? cwd : folder;
        tools.push(frame?.name ?? '?');
        // The work of the editor: the real files of the project.
        const result = await executeProcessing(frame, diskIo(root), signal);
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
    // The exit code, not the exit: the output is flushed before the process ends.
    process.exitCode = 1;
};

bus.connect({ url, token });

/**
 * The failure of the check: он говорит, что сломалось, и не молчит.
 * @param {unknown} error
 * @returns {void}
 */
const crash = (error) => {
    console.error(`FAIL: ${error?.message ?? String(error)}`);
    console.error(error?.stack ?? '');
    bus.close();
    process.exitCode = 1;
};

try {
    if (!await until(() => statuses.some((status) => status.state === 'ready'), 15_000)) {
        fail(`the server did not answer the greeting: ${JSON.stringify(statuses)}`);
    }
    console.log('ok  the greeting is answered');

    // The run of the task.
    console.log('---- the submit ----');
    const result = await bus.submit({
        command: 'run',
        prompt: task,
        cwd: folder,
        approve: 'all',
        maxTurns: 40,
    });
    console.log('the submit answered:', JSON.stringify(result ?? null).slice(0, 300));
    if (result?.error) {
        fail(`the run did not start: ${result.error}`);
    }

    const ended = messages.find((message) => message.type === 'run.ended');
    if (!await until(() => messages.some((message) => message.type === 'run.ended'), 600_000)) {
        // The run did not end: the check says what it saw — иначе он молчит.
        console.log('---- the messages ----');
        for (const message of messages.slice(-12)) {
            console.log('  ', JSON.stringify(message).slice(0, 300));
        }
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
} catch (error) {
    crash(error);
}
