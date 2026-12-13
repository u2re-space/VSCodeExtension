/**
 * @file scripts/agent-run.mjs
 * @purpose Drive one run of the agent of the house (`ai-serve`) from the command line: the
 *          editor holds the tools, the agent works in the folder of the project, the script
 *          prints the life of the run and ends with it.
 *
 *   The script does what the panel of the extension does, without the panel:
 *
 *   1. connects to the bus of a running `ai-serve` (the address and the token come from the
 *      arguments or from `~/.ai-serve/serve.json`);
 *   2. publishes the tools of the editor — the server calls them back;
 *   3. starts a run with the task, in the folder of the project;
 *   4. answers every request of a tool with the **real** work: the files are read and
 *      written, the commands run in the shell of the machine.
 *
 *   The rights are given in advance (`--approve all`): the run is autonomous. The life of
 *   the run is printed as it comes — the thinking (short), the answer, the tools, the
 *   warnings — and the same lines go into the file of the log (`--log`).
 *
 *   node scripts/agent-run.mjs --cwd <folder> --task "<the task>" [--url ws://…] [--token …]
 *        [--turns 120] [--seconds 1800] [--effort high] [--approve all] [--log <file>]
 */
import { createBus } from '../src/agent/bus.mjs';
import { executeProcessing } from '../src/agent/processing.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** The options of the command line: `--key value`, a flag without a value is `true`. */
function options(argv) {
    const out = {};
    for (let index = 0; index < argv.length; index += 1) {
        const item = argv[index];
        if (!item.startsWith('--')) continue;
        const key = item.slice(2);
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--')) {
            out[key] = true;
            continue;
        }
        out[key] = next;
        index += 1;
    }
    return out;
}

const opts = options(process.argv.slice(2));
const folder = path.resolve(String(opts.cwd ?? process.cwd()));
const task = String(opts.task ?? 'Скажи «готово» и ничего не меняй.');
const turns = Math.max(1, Math.min(200, Number(opts.turns) || 120));
const budgetMs = Math.max(30, Number(opts.seconds) || 1800) * 1000;
const approve = String(opts.approve ?? 'all');
const logFile = opts.log ? path.resolve(String(opts.log)) : null;

/** The address and the token: the arguments, or the record of the running server. */
function endpointOf() {
    if (opts.url) {
        return { url: String(opts.url), token: String(opts.token ?? '') };
    }
    const home = process.env.AI_SERVE_HOME || path.join(os.homedir(), '.ai-serve');
    const record = JSON.parse(fs.readFileSync(path.join(home, 'serve.json'), 'utf8'));
    return { url: String(record.url), token: String(opts.token ?? record.token ?? '') };
}

const lines = [];
/** One line of the life of the run: the console and the file of the log. */
function say(text) {
    const line = `${new Date().toISOString().slice(11, 19)} ${text}`;
    lines.push(line);
    console.log(line);
    if (logFile) {
        fs.appendFileSync(logFile, `${line}\n`);
    }
}

/**
 * The file system of the run: the real files of the project and the shell of the machine.
 * @param {string} root
 * @returns {object}
 */
function diskIo(root) {
    return {
        root,
        suppressHistory: true,
        shell: String(opts.shell ?? 'powershell'),
        terminalVisibility: 'hide',
        readMemory: new Map(),
        note: () => 'disk',
        async preload() {
            return { files: 0, bytes: 0, spilled: 0 };
        },
        async stat(abs) {
            try {
                const info = await fsp.stat(abs);
                return { isFile: info.isFile(), isDirectory: info.isDirectory(), isSymbolicLink: info.isSymbolicLink(), size: info.size };
            } catch (error) {
                if (error?.code === 'ENOENT') return null;
                throw error;
            }
        },
        async readFile(abs) {
            try {
                return await fsp.readFile(abs);
            } catch (error) {
                if (error?.code === 'ENOENT') return null;
                throw error;
            }
        },
        async writeFile(abs, text) {
            await fsp.mkdir(path.dirname(abs), { recursive: true });
            await fsp.writeFile(abs, text);
        },
        async deleteFile(abs) {
            await fsp.rm(abs, { force: true });
        },
        async readdir(abs) {
            try {
                const entries = await fsp.readdir(abs, { withFileTypes: true });
                return entries.map((entry) => ({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory(), isSymbolicLink: entry.isSymbolicLink() }));
            } catch {
                return [];
            }
        },
        async copy(from, to, { isDirectory = false } = {}) {
            if (isDirectory) {
                await fsp.cp(from, to, { recursive: true });
                return;
            }
            await fsp.mkdir(path.dirname(to), { recursive: true });
            await fsp.copyFile(from, to);
        },
        /** The command of the agent: it runs in the shell of the machine. */
        async spawn({ commandLine }, { cwd, timeoutMs, signal }) {
            return await new Promise((resolve) => {
                const began = Date.now();
                // The line is the line of the shell of the io (`powershell … -Command
                // '<the command>'`, `bash -lc '<the command>'`): it is given to **that**
                // shell. `shell: true` would give it to cmd.exe, which takes a single
                // quote as a part of a word — and the command answers nothing.
                const shell = String(opts.shell ?? 'powershell').toLowerCase();
                const posix = shell === 'bash' || shell === 'sh' || shell === 'zsh';
                const program = posix ? shell : resolvePowerShell(shell === 'pwsh' ? 'pwsh' : 'powershell');
                const child = program
                    ? spawn(program, posix ? ['-lc', commandLine] : ['-NoProfile', '-NonInteractive', '-Command', commandLine], { cwd, windowsHide: true, signal })
                    : spawn(commandLine, { cwd, shell: true, windowsHide: true, signal });
                let stdout = '';
                let stderr = '';
                let timedOut = false;
                const timer = setTimeout(() => {
                    timedOut = true;
                    child.kill();
                }, timeoutMs);
                child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
                child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
                const done = (exitCode, error) => {
                    clearTimeout(timer);
                    resolve({ exitCode, stdout, stderr, error, durationMs: Date.now() - began, timedOut, cancelled: Boolean(signal?.aborted), truncated: false });
                };
                child.on('error', (error) => done(null, error?.message ?? String(error)));
                child.on('close', (code) => done(code, null));
            });
        },
    };
}

const tools = [];
const statuses = [];
let answer = '';
let thinking = 0;
let ended = null;

/** The PowerShell that answers on this machine: `powershell`, or `pwsh` when only it is there. */
let powerShell = null;
function resolvePowerShell(wanted) {
    if (powerShell) {
        return powerShell;
    }
    for (const name of wanted === 'pwsh' ? ['pwsh'] : ['powershell', 'pwsh']) {
        const probe = spawnSync(name, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { windowsHide: true });
        if (!probe.error) {
            powerShell = name;
            return name;
        }
    }
    return null;
}

const bus = createBus({
    WebSocketImpl: globalThis.WebSocket,
    shell: String(opts.shell ?? 'powershell'),
    onApproval: async () => true,
    onToolRequest: async (frame, cwd, signal) => {
        const root = typeof cwd === 'string' && cwd.trim() ? cwd : folder;
        const name = String(frame?.name ?? '?');
        tools.push(name);
        const result = await executeProcessing(frame, diskIo(root), signal);
        const summary = result?.error ? `ошибка: ${result.error}` : String(result?.summary ?? 'готово');
        // What exactly was asked: a command is a line of the shell, a file is a path.
        const asked = frame?.args ?? {};
        const what = name === 'run_command'
            ? ` ${String(asked.command ?? '').slice(0, 160)}`
            : (typeof asked.path === 'string' ? ` ${asked.path}` : '');
        say(`tool  ${name}${what} — ${summary.slice(0, 200)}`);
        return result;
    },
    onMessage: (message) => {
        if (message?.type === 'reasoning') {
            thinking += String(message.text ?? '').length;
            return;
        }
        if (message?.type === 'reasoningDone') {
            say(`think ${String(message.text ?? '').length} симв. (всего ${thinking})`);
            return;
        }
        if (message?.type === 'text') {
            answer += String(message.text ?? '');
            return;
        }
        if (message?.type === 'textDone') {
            say(`answer ${String(message.text ?? '').length} симв.`);
            return;
        }
        if (message?.type === 'log') {
            say(`log   [${message.level ?? 'info'}] ${String(message.text ?? '').slice(0, 300)}`);
            return;
        }
        if (message?.type === 'status') {
            say(`state ${message.state ?? ''} ${String(message.detail ?? '').slice(0, 200)}`);
            return;
        }
        if (message?.type === 'run' && message.status === 'ended') {
            ended = message;
        }
    },
    onStatus: (message) => {
        statuses.push(message);
        if (statuses.length > 20) statuses.splice(0, statuses.length - 20);
    },
});

const until = async (check, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check()) return true;
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
};

if (logFile) {
    fs.writeFileSync(logFile, '');
}

let endpoint;
try {
    endpoint = endpointOf();
} catch (error) {
    console.error(`The server is not running or its record is not readable: ${error?.message ?? error}`);
    process.exit(2);
}

say(`the server: ${endpoint.url}`);
say(`the folder: ${folder}`);
say(`the task:   ${task.slice(0, 300)}`);
bus.connect(endpoint);

const guard = setTimeout(() => {
    say(`FAIL: the run did not end in ${Math.round(budgetMs / 1000)} s`);
    console.log('---- the answer so far ----');
    console.log(answer.slice(0, 4000));
    bus.close();
    process.exit(1);
}, budgetMs);

if (!await until(() => statuses.some((status) => status.state === 'ready'), 20_000)) {
    say(`FAIL: the server did not answer the greeting: ${JSON.stringify(statuses.slice(-3))}`);
    bus.close();
    process.exit(1);
}
say('ok    the greeting is answered');

const result = await bus.submit({
    command: 'run',
    prompt: task,
    cwd: folder,
    approve,
    maxTurns: turns,
    ...(opts.effort ? { effort: String(opts.effort) } : {}),
    ...(opts.model ? { model: String(opts.model) } : {}),
    // The run this one continues: the server keeps the conversation of a stopped run.
    ...(opts.continue ? { continue: String(opts.continue) } : {}),
});
if (result?.error) {
    say(`FAIL: the run did not start: ${result.error}`);
    bus.close();
    process.exit(1);
}
say(`ok    the run started, the budget is ${turns} turns`);

await until(() => ended, budgetMs);
clearTimeout(guard);

say(`the run ended: ${ended?.result ?? '(не закончился)'}${ended?.exitCode ? ` (код ${ended.exitCode})` : ''}`);
say(`the tools: ${tools.length} calls — ${[...new Set(tools)].join(', ')}`);
const last = bus.lastRun();
say(`the run id: ${last?.runId ?? ''} — the log of it is in .ai/logs/${last?.runId ?? ''}/`);
console.log('---- the answer ----');
console.log(answer.slice(0, 6000));
bus.close();
process.exit(ended && ended.result === 'completed' ? 0 : 1);
