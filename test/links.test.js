/**
 * @file test/links.test.js
 * @module test/links
 * @purpose The links of the root: the projects of the house live behind them.
 *
 *   The house keeps its projects beside the workspace and links to them: the root of the
 *   run holds a link to every project of the house (`submodules -> ..\submodules`). A link
 *   of the root is therefore **part of the project** — and the tools have to reach it.
 *
 *   Before this, the search of the editor stopped at the link, and the guard of the paths
 *   refused the path through it: the agent could not find anything in the projects of the
 *   house, and it had no way to say why.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, agent, links, submodules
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

suite('The links of the root are the project', () => {
    let root = '';
    let link = '';

    suiteSetup(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-links-'));
        // The project of the house, **beside** the workspace — the same way the house keeps
        // its projects.
        const beside = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-beside-'));
        const project = path.join(beside, 'the-project');
        fs.mkdirSync(path.join(project, 'src'), { recursive: true });
        fs.writeFileSync(path.join(project, 'src', 'mcp.js'), 'export const marker = "the-mcp-marker";\n');
        // The link of the root: the workspace points to the project of the house.
        link = path.join(root, 'projects');
        try {
            fs.symlinkSync(beside, link, 'junction');
        } catch {
            link = '';
        }
    });

    suiteTeardown(() => {
        if (root) { fs.rmSync(root, { recursive: true, force: true }); }
        const beside = path.join(os.tmpdir());
        for (const name of fs.readdirSync(beside)) {
            if (name.startsWith('vext-beside-')) {
                try { fs.rmSync(path.join(beside, name), { recursive: true, force: true }); } catch { /* gone */ }
            }
        }
    });

    test('the list of the root goes into the link', async () => {
        if (!link) { return; } // the machine does not allow the links
        const io = createWorkspaceIo(vscode, root);
        const result = await executeProcessing({ name: 'list_files', args: { path: '.' } }, io);
        const output = String(result?.output ?? '');
        assert.match(output, /projects/, `the list must name the link: ${output}`);
        assert.match(output, /the-project/, `the list must go into the link: ${output}`);
    });

    test('the search reaches the files behind the link', async () => {
        if (!link) { return; }
        const io = createWorkspaceIo(vscode, root);
        const result = await executeProcessing({
            name: 'search_files',
            args: { query: 'the-mcp-marker', path: '.' },
        }, io);
        const output = String(result?.output ?? '');
        assert.match(output, /the-mcp-marker/, `the search must find the file behind the link: ${output}`);
        assert.match(output, /projects/, `the search must name the path of the link: ${output}`);
    });

    test('the file behind the link is read', async () => {
        if (!link) { return; }
        const io = createWorkspaceIo(vscode, root);
        const result = await executeProcessing({
            name: 'read_file',
            args: { path: 'projects/the-project/src/mcp.js' },
        }, io);
        assert.ok(!result?.error, `the reading must not fail: ${result?.error}`);
        assert.match(String(result?.output ?? ''), /the-mcp-marker/);
    });
});

suite('The links of the real workspace', () => {
    test('the search of the editor reaches the projects behind the link', async function () {
        // The walk now goes into the projects of the house: the search of the whole
        // workspace is not instant, and the test has to wait for it.
        this.timeout(60000);
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder, 'the tests need a workspace folder');
        const entries = await vscode.workspace.fs.readDirectory(folder.uri);
        const links = entries.filter(
            ([, type]) => (type & vscode.FileType.SymbolicLink) === vscode.FileType.SymbolicLink,
        );
        if (!links.length) {
            return; // the workspace has no links: there is nothing to prove here
        }

        const io = createWorkspaceIo(vscode, folder.uri.fsPath);
        const result = await executeProcessing({
            name: 'search_files',
            args: { query: 'mcp-adapter-default-server', path: '.' },
        }, io);
        const output = String(result?.output ?? '');
        assert.match(output, /проекты|projects|submodules/, `the search must reach the projects: ${output}`);
        assert.match(output, /mcp-adapter-default-server/, `the search must find the text: ${output}`);
    });
});
