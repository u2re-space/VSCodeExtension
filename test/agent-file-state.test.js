/**
 * @file test/agent-file-state.test.js
 * @module test/agent-file-state
 * @purpose The state of a file in the context of the model — the extension's side.
 *
 *          Запись файла — самая дорогая часть работы агента, и самая обидная: после неё
 *          модель **не знает**, что в файле. Старая строка «Перезаписан X (N байт)»
 *          говорит только, что запись случилась, — и следующая правка начинается с
 *          чтения, которое модель уже платила.
 *
 *          Теперь запись несёт **кусок файла**: после патча — изменённое место, после
 *          перезаписи — начало файла, а после провала — то, что там.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { suite, test } from 'node:test';

import { executeProcessing } from '../src/agent/processing.mjs';
import { toolResultFrame } from '../src/agent/protocol.mjs';

suite('the state of a file in the context of the model', () => {
    const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vext-state-'));
    const diskIo = (root) => {
        const fsp = fs.promises;
        return {
            root,
            async readFile(abs) {
                try {
                    return await fsp.readFile(abs);
                } catch (error) {
                    if (error?.code === 'ENOENT') {
                        return null;
                    }
                    throw error;
                }
            },
            async writeFile(abs, text) {
                await fsp.mkdir(path.dirname(abs), { recursive: true });
                await fsp.writeFile(abs, text, 'utf8');
            },
            async stat(abs) {
                try {
                    const info = await fsp.stat(abs);
                    return { isFile: info.isFile(), isDirectory: info.isDirectory(), isSymbolicLink: false, size: info.size };
                } catch (error) {
                    if (error?.code === 'ENOENT') {
                        return null;
                    }
                    throw error;
                }
            },
        };
    };

    test('the write of a file carries what became', async () => {
        const dir = temp();
        try {
            const io = diskIo(dir);
            const written = await executeProcessing({
                name: 'write_file', args: { path: 'a.js', content: 'const a = 1;\nconst b = 2;\n' },
            }, io);
            // The model sees the file: the head of it, with the numbers of the lines.
            assert.match(written.output, /Файл как он есть теперь — a\.js/);
            assert.match(written.output, /1\| const a = 1;/);
            assert.match(written.output, /2\| const b = 2;/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the patch of a file carries the changed place', async () => {
        const dir = temp();
        try {
            fs.writeFileSync(path.join(dir, 'a.js'), [
                'const a = 1;',
                'const b = 2;',
                'const c = 3;',
                'const d = 4;',
                'const e = 5;',
                'const f = 6;',
                'const g = 7;',
                'const h = 8;',
                'const i = 9;',
                'const j = 10;',
                'const k = 11;',
                'const l = 12;',
                'const m = 13;',
                'const n = 14;',
            ].join('\n'));
            const io = diskIo(dir);
            const patched = await executeProcessing({
                name: 'replace_text', args: { path: 'a.js', search: 'const g = 7;', replacement: 'const g = 77;', all: false },
            }, io);
            assert.match(patched.output, /Файл как он есть теперь — a\.js/);
            // The changed place is in the piece, with the lines around it.
            assert.match(patched.output, /7\| const g = 77;/);
            assert.match(patched.output, /6\| const f = 6;/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the failure of a write carries what is there', async () => {
        const dir = temp();
        try {
            fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
            const io = diskIo(dir);
            const blocked = await executeProcessing({
                name: 'write_file', args: { path: 'a.js', content: 'no', overwrite: false },
            }, io);
            assert.match(blocked.error, /overwrite=false/);
            // **Провал — с тем, что там.** Модель знает содержимое файла и повторяет
            // правку без чтения.
            assert.match(blocked.output, /Файл как он есть — a\.js/);
            assert.match(blocked.output, /1\| const a = 1;/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the failure of a patch carries what is there', async () => {
        const dir = temp();
        try {
            fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\nconst b = 2;\n');
            const io = diskIo(dir);
            const missed = await executeProcessing({
                name: 'replace_text', args: { path: 'a.js', search: 'const z = 9;', replacement: 'x', all: false },
            }, io);
            assert.match(missed.error, /не найден/);
            assert.match(missed.output, /Файл как он есть — a\.js/);
            assert.match(missed.output, /1\| const a = 1;/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the failure of a patch shows the place of the fragment and where it is ambiguous', async () => {
        const dir = temp();
        try {
            // The target line exists, the fragment around it does not: the output shows
            // the place instead of the head of the file.
            const lines = Array.from({ length: 60 }, (_, index) => `const line${index + 1} = '${'x'.repeat(130)}';`);
            lines[39] = `const target = 1; // ${'x'.repeat(130)}`;
            fs.writeFileSync(path.join(dir, 'a.js'), `${lines.join('\n')}\n`);
            const io = diskIo(dir);
            // The target line exists, the fragment around it does not: the output shows
            // the place instead of the head of the file.
            const missed = await executeProcessing({
                name: 'replace_text', args: { path: 'a.js', search: 'const target = 2;', replacement: 'const target = 3;', all: false },
            }, io);
            assert.match(missed.error, /Близкая строка 40: const target = 1;/);
            assert.match(missed.output, /40\| const target = 1;/);
            assert.doesNotMatch(missed.output, /^ ?4\| const line4/m);
            // An ambiguous fragment names the lines where it occurs.
            fs.writeFileSync(path.join(dir, 'b.js'), 'const value = 1;\nconst other = 2;\nconst value = 3;\n');
            const ambiguous = await executeProcessing({
                name: 'replace_text', args: { path: 'b.js', search: 'const ', replacement: 'let ', all: false },
            }, io);
            assert.match(ambiguous.error, /встречается 3 раз/);
            assert.match(ambiguous.error, /строки 1, 2, 3/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the frame of a failed tool carries its output', () => {
        const frame = toolResultFrame('r1', {
            error: 'the file is locked',
            output: '## Файл как он есть — a.js\n  1| const a = 1;',
        });
        assert.strictEqual(frame.error, 'the file is locked');
        // The output of the failed tool is not thrown away: the model reads it.
        assert.match(frame.output, /Файл как он есть/);
    });
});
