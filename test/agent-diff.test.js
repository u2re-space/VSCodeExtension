/**
 * @file test/agent-diff.test.js
 * @module test/agent-diff
 * @purpose The difference of two texts, as the panel shows it.
 *
 *   The panel shows what the agent wrote: the lines that were added are green, the lines
 *   that were removed are red, and the words of a line that changed are marked. The test
 *   checks the rows of the difference, the parts of a changed line, the context around a
 *   change and the caps of a big file.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, diff, panel
 */

import assert from 'assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BRIEF_ROWS, MAX_PART_PAIRS, MAX_PATCH_ROWS, MAX_ROW_CHARS, briefRows, buildPatch, diffLines, diffWords } from '../src/agent/diff.mjs';
import { executeProcessing } from '../src/agent/processing.mjs';
import { toolResultFrame } from '../src/agent/protocol.mjs';

suite('the difference of a changed file', () => {
    test('the lines that stayed are the context, the rest is marked', () => {
        const rows = diffLines('a\nb\nc\n', 'a\nB\nc\n');
        assert.deepStrictEqual(rows.map((row) => row.kind), ['ctx', 'del', 'add', 'ctx']);
        assert.deepStrictEqual(rows.map((row) => row.text), ['a', 'b', 'B', 'c']);
        // The numbers of the lines of both texts travel with the row.
        assert.strictEqual(rows[1].oldNo, 2);
        assert.strictEqual(rows[1].newNo, null);
        assert.strictEqual(rows[2].oldNo, null);
        assert.strictEqual(rows[2].newNo, 2);
    });

    test('a new file has only added lines', () => {
        const patch = buildPatch({ path: 'n.js', op: 'create', before: '', after: 'x\ny\n' });
        assert.strictEqual(patch.added, 2);
        assert.strictEqual(patch.removed, 0);
        assert.deepStrictEqual(patch.rows.map((row) => row.kind), ['add', 'add']);
    });

    test('a deleted file has only removed lines', () => {
        const patch = buildPatch({ path: 'd.js', op: 'delete', before: 'x\ny\n', after: '' });
        assert.strictEqual(patch.added, 0);
        assert.strictEqual(patch.removed, 2);
        assert.deepStrictEqual(patch.rows.map((row) => row.kind), ['del', 'del']);
    });

    test('the words of a changed line are the parts of it', () => {
        const parts = diffWords('const a = 1;', 'const a = 2;');
        assert.ok(parts, 'the lines have something in common');
        assert.deepStrictEqual(parts, [
            { kind: 'same', text: 'const a = ' },
            { kind: 'del', text: '1' },
            { kind: 'add', text: '2' },
            { kind: 'same', text: ';' },
        ]);
        // The removed line carries what was removed, the added one what was added — and
        // both carry the words that stayed.
        const patch = buildPatch({ path: 'a.js', before: 'const a = 1;\n', after: 'const a = 2;\n' });
        const removed = patch.rows.find((row) => row.kind === 'del');
        const added = patch.rows.find((row) => row.kind === 'add');
        assert.deepStrictEqual(removed.parts.map((part) => part.kind), ['same', 'del', 'same']);
        assert.deepStrictEqual(added.parts.map((part) => part.kind), ['same', 'add', 'same']);
        assert.strictEqual(removed.parts[1].text, '1');
        assert.strictEqual(added.parts[1].text, '2');
    });

    test('lines with nothing in common have no parts', () => {
        assert.strictEqual(diffWords('alpha', 'beta'), null);
        const patch = buildPatch({ path: 'a.js', before: 'alpha\n', after: 'beta\n' });
        assert.strictEqual(patch.rows.find((row) => row.kind === 'del').parts, undefined);
    });

    test('the context around a change is kept, the rest is a gap', () => {
        const before = Array.from({ length: 60 }, (_, index) => `line ${index}`).join('\n');
        const after = before.replace('line 30', 'line thirty');
        const patch = buildPatch({ path: 'big.js', before, after });
        const kinds = patch.rows.map((row) => row.kind);
        assert.ok(kinds.includes('gap'), 'the lines far from the change are a gap');
        assert.strictEqual(patch.rows.filter((row) => row.kind === 'ctx').length, 4);
        const gap = patch.rows.find((row) => row.kind === 'gap');
        assert.ok(gap.count > 0);
        // The numbers of the lines of the change are the numbers of the file.
        assert.strictEqual(patch.rows.find((row) => row.kind === 'del').oldNo, 31);
        assert.strictEqual(patch.rows.find((row) => row.kind === 'add').newNo, 31);
    });

    test('a file written as it was has no difference', () => {
        const patch = buildPatch({ path: 'same.js', before: 'a\nb\n', after: 'a\nb\n' });
        assert.strictEqual(patch.added, 0);
        assert.strictEqual(patch.removed, 0);
        assert.deepStrictEqual(briefRows(patch).rows, []);
    });

    test('a binary file has no rows', () => {
        const patch = buildPatch({ path: 'bin.dat', before: 'a\u0000b', after: 'c\u0000d' });
        assert.strictEqual(patch.binary, true);
        assert.deepStrictEqual(patch.rows, []);
    });

    test('the short view is bounded, and says how much it left out', () => {
        const before = Array.from({ length: 40 }, (_, index) => `old ${index}`).join('\n');
        const after = Array.from({ length: 40 }, (_, index) => `new ${index}`).join('\n');
        const patch = buildPatch({ path: 'many.js', before, after });
        const brief = briefRows(patch);
        assert.strictEqual(brief.rows.length, BRIEF_ROWS);
        assert.strictEqual(brief.more, 80 - BRIEF_ROWS);
        // The short view holds only the changed lines.
        assert.ok(brief.rows.every((row) => row.kind === 'add' || row.kind === 'del'));
    });

    test('a file too big for the table is compared by blocks', () => {
        const before = Array.from({ length: 3000 }, (_, index) => `a${index}`).join('\n');
        const after = Array.from({ length: 3000 }, (_, index) => `b${index}`).join('\n');
        const patch = buildPatch({ path: 'huge.js', before, after });
        assert.strictEqual(patch.coarse, true);
        assert.strictEqual(patch.added, 3000);
        assert.strictEqual(patch.removed, 3000);
        assert.strictEqual(patch.truncated, true);
        assert.ok(patch.rows.length <= MAX_PATCH_ROWS);
        // A block of lines has no words to mark: the parts are not counted there.
        assert.ok(patch.rows.every((row) => row.parts === undefined));
    });

    test('the words are marked for the first hundreds of changed lines only', () => {
        // Every second line changes, and the lines between them stay: the difference is
        // made of independent pairs, more of them than the budget of the parts.
        const count = MAX_PART_PAIRS + 50;
        const lines = Array.from({ length: count * 2 }, (_, index) => `line ${index}`);
        const before = lines.join('\n');
        const after = lines.map((line, index) => (index % 2 === 0 ? `${line} changed` : line)).join('\n');
        const patch = buildPatch({ path: 'many.js', before, after });
        assert.strictEqual(patch.added, count);
        // A pair is a removed line and the added line after it: both carry their parts.
        assert.strictEqual(patch.rows.filter((row) => Array.isArray(row.parts)).length, MAX_PART_PAIRS * 2);
    });

    test('a line too long for the panel is cut', () => {
        const long = 'x'.repeat(MAX_ROW_CHARS * 3);
        const patch = buildPatch({ path: 'long.js', before: '', after: long });
        assert.strictEqual(patch.rows.length, 1);
        assert.strictEqual(patch.rows[0].text.length, MAX_ROW_CHARS + 1);
        assert.ok(patch.rows[0].text.endsWith('…'));
    });
});

suite('the tools of the editor carry the difference', () => {
    /** The file system of a run on the disk: the same shape as the one of the editor. */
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
            async deleteFile(abs) {
                await fsp.rm(abs);
            },
        };
    };

    const withFolder = async (fn) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-diff-'));
        try {
            await fn(diskIo(dir), dir);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };

    test('a file that was written carries what was added', async () => {
        await withFolder(async (io) => {
            const written = await executeProcessing({
                name: 'write_file', args: { path: 'a.js', content: 'const a = 1;\nconst b = 2;\n' },
            }, io);
            assert.ok(!written.error, written.error);
            assert.strictEqual(written.diff.op, 'create');
            assert.strictEqual(written.diff.added, 2);
            assert.strictEqual(written.diff.removed, 0);
            // A file that was overwritten carries both sides.
            const again = await executeProcessing({
                name: 'write_file', args: { path: 'a.js', content: 'const a = 1;\nconst b = 3;\n' },
            }, io);
            assert.strictEqual(again.diff.op, 'overwrite');
            assert.strictEqual(again.diff.added, 1);
            assert.strictEqual(again.diff.removed, 1);
        });
    });

    test('a patched file carries the parts of the changed line', async () => {
        await withFolder(async (io, dir) => {
            fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\nconst b = 2;\n');
            const patched = await executeProcessing({
                name: 'replace_in_file', args: { path: 'a.js', search: 'const b = 2;', replacement: 'const b = 22;' },
            }, io);
            assert.ok(!patched.error, patched.error);
            assert.strictEqual(patched.diff.op, 'edit');
            const added = patched.diff.rows.find((row) => row.kind === 'add');
            assert.deepStrictEqual(added.parts.map((part) => part.kind), ['same', 'add', 'same']);
        });
    });

    test('a deleted file carries what was removed', async () => {
        await withFolder(async (io, dir) => {
            fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
            const deleted = await executeProcessing({ name: 'delete_file', args: { path: 'a.js' } }, io);
            assert.ok(!deleted.error, deleted.error);
            assert.strictEqual(deleted.diff.op, 'delete');
            assert.strictEqual(deleted.diff.removed, 1);
            assert.strictEqual(deleted.diff.added, 0);
        });
    });

    test('a write that did not happen carries no difference', async () => {
        await withFolder(async (io, dir) => {
            fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
            const blocked = await executeProcessing({
                name: 'write_file', args: { path: 'a.js', content: 'no', overwrite: false },
            }, io);
            assert.match(blocked.error, /overwrite=false/);
            assert.strictEqual(blocked.diff, undefined);
        });
    });

    test('the difference does not travel to the model', () => {
        // The answer of a tool goes to the server, and the server gives it to the model.
        // The difference is for the panel, so the frame must not carry it: the context of
        // the model is paid for by every token.
        const frame = toolResultFrame('r1', {
            output: 'Перезаписан a.js (12 байт).',
            summary: '~ a.js',
            changes: [{ op: 'overwrite', path: 'a.js' }],
            diff: buildPatch({ path: 'a.js', before: 'a\n', after: 'b\n' }),
        });
        assert.strictEqual('diff' in frame, false);
        assert.deepStrictEqual(Object.keys(frame).sort(), ['changes', 'output', 'requestId', 'summary', 'type']);
    });
});
