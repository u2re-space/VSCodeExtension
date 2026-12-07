/**
 * @file test/manager-link.test.js
 * @module test/manager-link
 * @purpose The modules of a workspace whose projects are behind a symbolic link.
 *
 *   The house keeps its projects beside the workspace: `C:\Projects\submodules` holds
 *   them, and the workspace links to it with `submodules -> ..\submodules`. The Manager
 *   View has to show them — and the editor's own file service is the only thing that
 *   knows how the editor sees such a folder.
 *
 *   The test asks the editor:
 *
 *     1. what type it gives to the link itself;
 *     2. whether the entries of the folder behind the link are readable;
 *     3. whether the search of the editor finds the projects behind the link;
 *     4. what the panel would show for them.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, manager, symlink
 */

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createRequire } from 'module';

import * as managerModule from '../src/views/manager.ts';

// The host of Cursor cannot resolve the module `vscode` through an ESM import, so it is
// taken the way the tree takes it: through `require`.
const require = createRequire(import.meta.url);
// @ts-ignore
const vscode = require('vscode');

/** The type of a file, the way the editor gives it. */
const isDirectory = (type) => (type & vscode.FileType.Directory) === vscode.FileType.Directory;
const isSymbolicLink = (type) => (type & vscode.FileType.SymbolicLink) === vscode.FileType.SymbolicLink;

suite('Manager View and the projects behind a link', () => {
    /** The folder of the test: the projects live beside the workspace, like in the house. */
    let parent = '';
    let workspace = '';
    let real = '';
    let link = '';

    suiteSetup(() => {
        parent = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-link-'));
        workspace = path.join(parent, 'workspace');
        real = path.join(parent, 'submodules');
        fs.mkdirSync(workspace, { recursive: true });
        fs.mkdirSync(path.join(real, 'u2ai-server'), { recursive: true });
        fs.writeFileSync(
            path.join(real, 'u2ai-server', 'package.json'),
            JSON.stringify({ name: '@u2ai/serve', version: '0.3.0' }),
        );
        fs.symlinkSync(path.join('..', 'submodules'), path.join(workspace, 'submodules'), 'junction');
        link = path.join(workspace, 'submodules');
    });

    suiteTeardown(() => {
        if (parent) {
            fs.rmSync(parent, { recursive: true, force: true });
        }
    });

    test('the editor sees the link as a link, and the folder behind it as a folder', async () => {
        const linkUri = vscode.Uri.file(link);
        const stat = await vscode.workspace.fs.stat(linkUri);
        // The editor knows that the link is a link.
        assert.strictEqual(isSymbolicLink(stat.type), true, 'the link must be a symbolic link');
        // The entries of it are readable: the folder behind the link is a normal folder.
        const entries = await vscode.workspace.fs.readDirectory(linkUri);
        assert.ok(entries.length >= 1, 'the entries of the link must be readable');
        const server = entries.find(([name]) => name === 'u2ai-server');
        assert.ok(server, 'the project behind the link must be in the entries');
        assert.strictEqual(isDirectory(server[1]), true, 'the project behind the link must be a folder');
    });

    test('the search of the editor reaches the link when it is named in the pattern', async () => {
        const root = vscode.Uri.file(workspace);
        // The search **with the link as the root** finds the projects behind it: that is
        // the way the scan reaches them.
        const rooted = await vscode.workspace.findFiles(
            new vscode.RelativePattern(vscode.Uri.file(link), '**/package.json'),
            '**/{node_modules,dist,out,build,coverage,target,.git}/**',
            128,
        );
        assert.ok(rooted.length >= 1, 'the search with the link as the root must find the project');
        assert.ok(
            rooted[0].fsPath.replace(/\\/g, '/').includes('/workspace/submodules/'),
            `the path of the found file must go through the link: ${rooted[0].fsPath}`,
        );
    });

    test('the panel shows the project behind the link by its path in the workspace', async () => {
        const helpers = managerModule.__managerTest;
        assert.ok(helpers, 'expected manager test helpers to be exported');

        // The path of the link, the way the editor writes it.
        const linkUri = vscode.Uri.file(link);
        const projectUri = vscode.Uri.joinPath(linkUri, 'u2ai-server');

        // The path of the workspace, the way the editor writes it.
        const workspaceUri = vscode.Uri.file(workspace);
        const rel = helpers.moduleRelFromUri(workspaceUri, projectUri);
        assert.ok(rel, 'the project must have a path in the workspace');
        assert.match(rel, /submodules/, `the path must name the folder of the link: ${rel}`);

        // The project is alive: the editor sees it.
        const stat = await vscode.workspace.fs.stat(projectUri);
        assert.strictEqual(isDirectory(stat.type), true);
    });

    test('the label of the project is the path the user knows', () => {
        const helpers = managerModule.__managerTest;
        const rel = helpers.moduleRelFromUri(vscode.Uri.file(workspace), vscode.Uri.file(path.join(link, 'u2ai-server')));
        assert.ok(rel, 'the project must have a path in the workspace');

        // The label must be the path **inside** the workspace: `../submodules/u2ai-server`
        // points outside of it, and the panel shows a path the user can open.
        const label = helpers.moduleDisplayLabel(rel, path.join(real, 'u2ai-server'), workspace);
        assert.ok(!label.startsWith('..'), `the label must not leave the workspace: ${label}`);
        assert.match(label, /submodules/, `the label must name the folder of the link: ${label}`);
    });
});
