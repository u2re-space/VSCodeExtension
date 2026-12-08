/**
 * @file test/agent-tools.test.js
 * @module test/agent-tools
 * @purpose The tools of the editor against the real file service of the editor.
 *
 *   The model must see the files of the project. When the tools answer "0 записей" for
 *   every path, the model keeps asking — and the run dies at the limit of the turns.
 *   So the tools are run against the **real** file service of the editor, in a folder
 *   with files in it.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, agent, tools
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

suite('The tools of the editor against the real file service', () => {
    let folder = '';

    suiteSetup(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-tools-'));
        fs.mkdirSync(path.join(folder, 'src'));
        fs.writeFileSync(path.join(folder, 'src', 'index.js'), 'export const a = 1;\n');
        fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'demo' }));
    });

    suiteTeardown(() => {
        if (folder) {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    test('the list of the files of the folder is not empty', async () => {
        const io = createWorkspaceIo(vscode, folder);
        const result = await executeProcessing({ name: 'list_files', args: { path: '.' } }, io);
        assert.ok(!result?.error, `the list must not fail: ${result?.error}`);
        const output = String(result?.output ?? '');
        assert.match(output, /src/, `the list must name the folder of the project: ${output}`);
        assert.match(output, /package\.json/, `the list must name the file: ${output}`);
        assert.notStrictEqual(result?.summary, '0 записей', 'the list must not be empty');
    });

    test('the list of a folder inside the project is not empty', async () => {
        const io = createWorkspaceIo(vscode, folder);
        const result = await executeProcessing({ name: 'list_files', args: { path: 'src' } }, io);
        assert.ok(!result?.error, `the list must not fail: ${result?.error}`);
        const output = String(result?.output ?? '');
        assert.match(output, /index\.js/, `the list must name the file: ${output}`);
    });

    test('the search finds the file of the project', async () => {
        const io = createWorkspaceIo(vscode, folder);
        const result = await executeProcessing({
            name: 'search_files',
            args: { query: 'export const a', inContent: true },
        }, io);
        assert.ok(!result?.error, `the search must not fail: ${result?.error}`);
        assert.match(String(result?.output ?? ''), /index\.js/, 'the search must find the file');
    });

    test('the reading of a file returns its text', async () => {
        const io = createWorkspaceIo(vscode, folder);
        const result = await executeProcessing({ name: 'read_file', args: { path: 'src/index.js' } }, io);
        assert.ok(!result?.error, `the reading must not fail: ${result?.error}`);
        assert.match(String(result?.output ?? ''), /export const a/, 'the reading must return the text');
    });
});
