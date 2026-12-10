import assert from 'assert';
import path from 'path';

import { RAMDISK_TEMP, TEMP_DIR_SETTING, readTempDir, resolveTempDir, tempEnv } from '../src/fs/ramdisk.ts';

suite('The temp of the house', () => {
    test('the setting of the user wins', () => {
        const dir = resolveTempDir('  D:\\Temp\\house  ', { exists: () => true });
        assert.strictEqual(dir, path.resolve('D:\\Temp\\house'));
    });

    test('an empty setting means the RAM disk of the machine', () => {
        const dir = resolveTempDir('', { exists: () => true });
        assert.strictEqual(dir, RAMDISK_TEMP);
    });

    test('a machine without a RAM disk keeps the temp of the system', () => {
        const dir = resolveTempDir('', { exists: () => false });
        assert.strictEqual(dir, '');
        assert.deepStrictEqual(tempEnv(dir), {});
    });

    test('the RAM disk is used only when it is really there', () => {
        const seen = [];
        const dir = resolveTempDir(undefined, { exists: (p) => { seen.push(p); return false; } });
        assert.strictEqual(dir, '');
        assert.deepStrictEqual(seen, [RAMDISK_TEMP]);
    });

    test('the environment of a child names the temp of the house', () => {
        assert.deepStrictEqual(tempEnv('R:\\Temp'), { TEMP: 'R:\\Temp', TMP: 'R:\\Temp' });
        assert.deepStrictEqual(tempEnv(''), {});
        assert.deepStrictEqual(tempEnv(undefined), {});
    });

    test('the setting of the house is read by its name', () => {
        const asked = [];
        const dir = readTempDir((key) => { asked.push(key); return 'D:\\Temp'; });
        assert.deepStrictEqual(asked, [TEMP_DIR_SETTING]);
        assert.strictEqual(dir, path.resolve('D:\\Temp'));
    });
});
