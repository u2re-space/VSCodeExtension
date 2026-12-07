/**
 * @file test/manager-scan.test.js
 * @module test/manager-scan
 * @purpose The scan of the modules of the Manager View, against the real workspace.
 *
 *   The house keeps its projects beside the workspace: `C:\Projects\submodules` holds
 *   them, and the workspace links to it with `submodules -> ..\submodules`. The search
 *   of the editor does **not** go into a folder that is a symbolic link — so the scan
 *   of the panel has to reach the projects behind the link by another way, and the row
 *   of the panel has to name a path the user can open.
 *
 *   The test runs the very scan of the panel — the same function, the same collector —
 *   and checks what it finds and how it names it.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, manager, scan
 */

import assert from 'assert';
import { createRequire } from 'module';

import * as managerModule from '../src/views/manager.ts';

const require = createRequire(import.meta.url);
// @ts-ignore
const vscode = require('vscode');

const FIND_EXCLUDE = '**/{node_modules,dist,out,build,coverage,target,.git,.turbo,.next,.nuxt,.cache,vendor,__pycache__,.pnpm-store,.vscode-test,.yarn}/**';
const FIND_PACKAGE_JSON = '**/package.json';

suite('Manager View scan of the real workspace', () => {
    test('the search of the editor reaches the link when it is named in the pattern', async () => {
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder, 'the tests need a workspace folder');
        const root = folder.uri;

        const entries = await vscode.workspace.fs.readDirectory(root);
        const links = entries.filter(
            ([, type]) => (type & vscode.FileType.SymbolicLink) === vscode.FileType.SymbolicLink,
        );
        if (!links.length) {
            // The workspace has no links: there is nothing to prove here.
            return;
        }

        // The search **with the link as the root** finds the projects behind it: that is
        // the way the scan reaches them. The search of the root may or may not go into
        // the link — the editor decides that by the state of its index — so the scan
        // cannot rely on it.
        let found = 0;
        for (const [name] of links) {
            const rooted = await vscode.workspace.findFiles(
                new vscode.RelativePattern(vscode.Uri.joinPath(root, name), FIND_PACKAGE_JSON),
                FIND_EXCLUDE,
                128,
            );
            found += rooted.length;
        }
        assert.ok(found >= 1, 'the search with the link as the root must find the projects');
    });

    test('the scan of the panel finds the projects behind the link', async () => {
        const helpers = managerModule.__managerTest;
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder, 'the tests need a workspace folder');
        const root = folder.uri;

        const entries = await vscode.workspace.fs.readDirectory(root);
        const links = entries.filter(
            ([, type]) => (type & vscode.FileType.SymbolicLink) === vscode.FileType.SymbolicLink,
        );
        if (!links.length) {
            return;
        }

        // The very scan of the panel.
        const modules = await helpers.runModuleScan(vscode, root, [], []);

        const behind = modules.filter((item) => item.includes('/submodules/'));
        assert.ok(behind.length >= 1, `the scan must find the projects behind the link: ${JSON.stringify(modules)}`);

        // Every path of the panel must be a path **inside** the workspace: the panel is
        // about the projects of the workspace, and the link is part of it.
        for (const item of behind) {
            assert.ok(!item.startsWith('..'), `the path must not leave the workspace: ${item}`);
            assert.ok(item.startsWith('./'), `the path must be the path of the link: ${item}`);
        }
    });

    test('the rows of the panel name the path the user can open', async () => {
        const helpers = managerModule.__managerTest;
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder, 'the tests need a workspace folder');
        const root = folder.uri;

        const modules = await helpers.runModuleScan(vscode, root, [], []);
        const behind = modules.filter((item) => item.includes('/submodules/'));
        if (!behind.length) {
            return;
        }

        // The rows of the panel: the name and the path.
        const views = await helpers.annotateModuleViews(vscode, root, behind);
        const rows = views.filter((view) => view.path !== './');
        assert.ok(rows.length >= 1, 'the panel must have a row for the project');
        for (const view of rows) {
            assert.ok(!view.label.startsWith('..'), `the name of the row must not leave the workspace: ${view.label}`);
            assert.ok(!view.path.startsWith('..'), `the path of the row must not leave the workspace: ${view.path}`);
            assert.match(view.label, /submodules/, `the name of the row must name the link: ${view.label}`);
            assert.match(view.path, /submodules/, `the path of the row must name the link: ${view.path}`);
        }
    });
});
