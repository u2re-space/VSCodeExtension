/**
 * @file test/agent-terminal.test.js
 * @module test/agent-terminal
 * @purpose The terminal of the agent against the real terminal of the editor.
 *
 *   The agent runs the commands of the model in the terminal of the editor, and the
 *   output of them comes back to the model. The integration of the shell is what makes
 *   it possible — and it is only there in the real editor.
 *
 *   So the test runs a real command: it must answer, and the answer must come back.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, agent, terminal
 */

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createRequire } from 'module';

import { createWorkspaceIo, executeProcessing } from '../src/agent/processing.mjs';

const require = createRequire(import.meta.url);
// @ts-ignore
const vscode = require('vscode');

suite('The terminal of the agent in the real editor', () => {
    let folder = '';

    suiteSetup(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-term-'));
    });

    suiteTeardown(async () => {
        if (!folder) {
            return;
        }
        // The terminal of the agent has the folder of the test as its working
        // directory, and a folder that is the working directory of a process cannot
        // be removed. So the terminal goes first.
        try {
            await vscode.window.terminals
                .filter((terminal) => String(terminal.name ?? '').includes('U2RE Agent'))
                .forEach((terminal) => terminal.dispose());
        } catch {
            /* there is no terminal */
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        try {
            fs.rmSync(folder, { recursive: true, force: true });
        } catch {
            /* the folder is busy */
        }
    });

    test('a command runs in the terminal and its answer comes back', async function () {
        // The integration of the shell must wake up first — so the test is slow.
        this.timeout(60_000);
        const io = createWorkspaceIo(vscode, folder);
        const result = await executeProcessing({
            name: 'run_command',
            args: { command: 'echo vext-terminal-probe', shell: 'cmd', cwd: null, timeout_seconds: 30, reason: 'the test' },
        }, io);
        assert.ok(!result?.error, `the command must not fail: ${result?.error}`);
        const output = String(result?.output ?? '');
        assert.match(
            output,
            /vext-terminal-probe/,
            `the answer of the command must come back: ${output.slice(0, 300)}`,
        );
    });

    test('the command runs in the shell of the machine', async function () {
        this.timeout(60_000);
        const io = createWorkspaceIo(vscode, folder);
        // The shell of the commands is the default of the machine of the user: the model
        // writes the commands of the shell it knows, and the terminal has its own.
        assert.ok(io.shell, 'the shell of the commands must be known');
        const result = await executeProcessing({
            name: 'run_command',
            args: { command: 'echo vext-shell-probe', shell: io.shell, cwd: null, timeout_seconds: 30, reason: 'the test' },
        }, io);
        assert.ok(!result?.error, `the command must not fail: ${result?.error}`);
        assert.match(String(result?.output ?? ''), /vext-shell-probe/, 'the answer of the command must come back');
    });

    test('the command runs in the folder of the workspace', async function () {
        this.timeout(60_000);
        const io = createWorkspaceIo(vscode, folder);
        const result = await executeProcessing({
            name: 'run_command',
            args: { command: 'cd', shell: 'cmd', cwd: null, timeout_seconds: 30, reason: 'the test' },
        }, io);
        assert.ok(!result?.error, `the command must not fail: ${result?.error}`);
        // The answer names the folder of the workspace: the command ran there.
        assert.match(
            String(result?.output ?? '').toLowerCase(),
            /vext-term-/,
            'the command must run in the folder of the workspace',
        );
    });
});
