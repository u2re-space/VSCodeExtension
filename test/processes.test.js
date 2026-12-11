/**
 * @file test/processes.test.js
 * @module test/processes
 * @purpose The processes of the house go down with the editor.
 *
 *   The extension starts the server of the agent — through the shell of the machine, and
 *   the shell starts it through a script of PowerShell, and the script has a node of its
 *   own. A server that lives after the editor is a server that nobody stops: it holds the
 *   port of the bus, it holds the file of the record, and the next editor meets the old
 *   one.
 *
 *   So the tree is killed as a tree, and the kill is **synchronous**: the editor is going
 *   down, and nothing may be awaited there.
 */

import assert from 'assert';
import { spawn, spawnSync } from 'child_process';
import os from 'os';
import path from 'path';

import { killTree, killTreeByPid } from '../src/fs/killtree.ts';

const IS_WINDOWS = process.platform === 'win32';

suite('The processes of the house', () => {
    test('the tree is killed as a tree', () => {
        // The child: a node that writes its own pid down and lives for ever.
        const dir = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
        assert.ok(dir.stdout.trim().length > 0, 'the child must answer its pid');

        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        const pid = child.pid;
        assert.ok(pid, 'the child must have a pid');

        try {
            killTree(child);
            // The child is gone: on Windows the tree is killed with `taskkill /T`.
            const deadline = Date.now() + 8000;
            let alive = true;
            while (alive && Date.now() < deadline) {
                try {
                    process.kill(pid, 0);
                    alive = true;
                } catch {
                    alive = false;
                }
                if (alive) {
                    spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 100)']);
                }
            }
            assert.equal(alive, false, `the child must die with the tree (pid ${pid})`);
        } finally {
            try { process.kill(pid, 'SIGKILL'); } catch { /* the child is gone */ }
        }
    });

    test('the kill of a process without a pid does not throw', () => {
        assert.doesNotThrow(() => killTree(null));
        assert.doesNotThrow(() => killTree({}));
        assert.doesNotThrow(() => killTreeByPid(0));
    });
});
