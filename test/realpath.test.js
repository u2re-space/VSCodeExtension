import assert from 'assert';
import fs from 'fs';
import path from 'path';

import { resolveRealPath, resolveRealPathOrSelf } from '../src/fs/realpath.ts';

suite('The real name of a path', () => {
    test('the volume answers first', () => {
        // The native realpath is exact and fast: it is the first answer of the house.
        const resolved = resolveRealPath('/repo/app', {
            native: (p) => path.resolve(p),
            walk: () => { throw new Error('the walk must not be asked'); },
        });
        assert.strictEqual(resolved, path.resolve('/repo/app'));
    });

    test('the walk of Node.js answers when the volume cannot', () => {
        // A RAM disk does not know the files of the volume the way NTFS knows them, and
        // it says `EISDIR` about a file that is plainly there. The walk answers for it.
        const resolved = resolveRealPath('R:\\Temp', {
            native: () => { const error = new Error('EISDIR'); error.code = 'EISDIR'; throw error; },
            walk: (p) => path.resolve(p),
        });
        assert.strictEqual(resolved, path.resolve('R:\\Temp'));
    });

    test('a path that is not there is not there on any volume', () => {
        const resolved = resolveRealPath('/repo/gone', {
            native: () => { const error = new Error('ENOENT'); error.code = 'ENOENT'; throw error; },
            walk: () => { const error = new Error('ENOENT'); error.code = 'ENOENT'; throw error; },
        });
        assert.strictEqual(resolved, undefined);
    });

    test('the anchor of a link falls back to the path as it is written', () => {
        const anchor = resolveRealPathOrSelf('R:\\Temp', {
            native: () => { const error = new Error('EISDIR'); error.code = 'EISDIR'; throw error; },
            walk: () => { const error = new Error('ENOENT'); error.code = 'ENOENT'; throw error; },
        });
        assert.strictEqual(anchor, path.resolve('R:\\Temp'));
    });

    test('an empty path has no real name', () => {
        assert.strictEqual(resolveRealPath(''), undefined);
    });

    test('the real RAM disk of the machine is resolved by the walk', () => {
        // The machine may have no RAM disk: the test of the volume is skipped then.
        if (!fs.existsSync('R:\\Temp')) { return; }
        let nativeFailed = false;
        try {
            fs.realpathSync.native('R:\\Temp');
        } catch {
            nativeFailed = true;
        }
        const resolved = resolveRealPath('R:\\Temp');
        // The volume may keep the name in another case (`R:\TEMP`): on Windows it is the
        // same path, and the helper answers with the name the volume has.
        const wanted = path.resolve('R:\\Temp');
        const same = process.platform === 'win32'
            ? String(resolved ?? '').toLowerCase() === wanted.toLowerCase()
            : resolved === wanted;
        assert.ok(same, `the real name of R:\\Temp is ${resolved}`);
        // The native realpath of the volume may answer or not — the answer of the house
        // is the same either way.
        assert.ok(nativeFailed || same);
    });
});
