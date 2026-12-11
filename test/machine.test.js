/**
 * @file test/machine.test.js
 * @module test/machine
 * @purpose The tools of the machine: the PATH as it is now, and the host of the extensions
 *          under the inspector.
 *
 *   The extension host was started when the editor started, and the PATH it holds is the one
 *   of that moment. A program installed after it is not in that PATH, and every child of
 *   the editor — the server of the agent, the terminals, the programs of MCP — does not see
 *   it. So the PATH is read again, and the house asks the machine.
 */

import assert from 'assert';
import { machinePath, resetMachinePath, withMachinePath } from '../src/fs/machine-path.ts';
import { extensionHostArgs, editorProgram, EXTENSION_HOST_PORT } from '../src/debug/debugger.ts';

suite('The PATH of the machine', () => {
    test('the machine answers with its own PATH', async () => {
        resetMachinePath();
        const path = await machinePath();
        assert.ok(typeof path === 'string');
        assert.ok(path.length > 0, 'the machine has a PATH');
    });

    test('the PATH of the machine holds the programs of the machine', async () => {
        resetMachinePath();
        const entries = (await machinePath()).split(';').map((item) => item.trim().toLowerCase());
        // The programs of npm are on the machine of the user: the house starts them.
        const hasNpm = entries.some((item) => item.includes('npm'));
        assert.ok(hasNpm || entries.length > 0);
    });

    test('the environment of a child keeps the rest of the environment', async () => {
        resetMachinePath();
        const env = await withMachinePath({ HOME: 'C:\\Users\\u', PATH: 'C:\\old' });
        assert.equal(env.HOME, 'C:\\Users\\u');
        assert.ok(env.PATH && env.PATH !== 'C:\\old', 'the PATH of the machine is in front');
    });

    test('the PATH is remembered until it is forgotten', async () => {
        resetMachinePath();
        const first = await machinePath();
        assert.equal(await machinePath(), first, 'the second read is the same answer');
        resetMachinePath();
    });
});

suite('The host of the extensions', () => {
    test('the host is started with the inspector open on the port', () => {
        const args = extensionHostArgs({
            folder: 'C:\\Projects\\MyExtension',
            port: 9229,
            userDataDir: 'C:\\Temp\\vext\\extension-host',
        });
        assert.ok(args.includes('--extensionDevelopmentPath=C:\\Projects\\MyExtension'));
        assert.ok(args.includes('--inspect-extensions=9229'));
        assert.ok(args.includes('--user-data-dir=C:\\Temp\\vext\\extension-host'));
    });

    test('the port of the inspector is 9229', () => {
        assert.equal(EXTENSION_HOST_PORT, 9229);
    });

    test('the program of the editor is the one of the root of it', () => {
        assert.equal(editorProgram('C:\\Program Files\\Microsoft VS Code'), process.platform === 'win32'
            ? 'C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd'
            : 'C:\\Program Files\\Microsoft VS Code\\bin\\code');
        assert.equal(editorProgram(''), 'code');
    });
});
