/**
 * @file test/agent-store.test.js
 * @module test/agent-store
 * @purpose The memory of the panel: the dialogs of the past and the quick settings.
 *
 *   The state of the extension is a file on the disk, and a file may be old or broken.
 *   So the test checks two things — that the panel keeps what it should, and that it
 *   survives a state that makes no sense.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, store, state
 */

import assert from 'assert';

import { createStore, DIALOGS_KEY, DIALOG_LIMIT, readDialog, readQuick, SETTINGS_KEY } from '../src/agent/store.mjs';

/** The state of the extension: a map that remembers. */
function fakeMemento(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        map,
        get(key) {
            return map.get(key);
        },
        update(key, value) {
            map.set(key, value);
            return Promise.resolve();
        },
    };
}

suite('agent store', () => {
    test('the quick settings are kept and read back', async () => {
        const memento = fakeMemento();
        const store = createStore(memento);
        assert.deepStrictEqual(store.quick(), {
            model: '',
            completionModel: '',
            mode: 'auto',
            theme: 'native',
            effort: '',
        });
        await store.saveQuick({
            model: 'deepseek/deepseek-v4.1-flash',
            completionModel: 'minimax/minimax-m3.1-flash',
            mode: 'code',
            theme: 'light',
            effort: 'high',
        });
        assert.deepStrictEqual(store.quick(), {
            model: 'deepseek/deepseek-v4.1-flash',
            completionModel: 'minimax/minimax-m3.1-flash',
            mode: 'code',
            theme: 'light',
            effort: 'high',
        });
        assert.ok(memento.map.has(SETTINGS_KEY));
    });

    test('a broken state does not break the panel', () => {
        // The state of the extension is a file: it may be old, empty or broken.
        assert.deepStrictEqual(readQuick(null), {
            model: '',
            completionModel: '',
            mode: 'auto',
            theme: 'native',
            effort: '',
        });
        assert.deepStrictEqual(readQuick('nonsense'), {
            model: '',
            completionModel: '',
            mode: 'auto',
            theme: 'native',
            effort: '',
        });
        assert.deepStrictEqual(readQuick({ mode: 42, model: '   ' }), {
            model: '',
            completionModel: '',
            mode: 'auto',
            theme: 'native',
            effort: '',
        });
        // An effort the server does not know is not an effort: the house keeps its own.
        assert.strictEqual(readQuick({ effort: 'nonsense' }).effort, '');
        assert.strictEqual(readQuick({ effort: ' xhigh ' }).effort, 'xhigh');
        assert.strictEqual(readDialog(null), null);
        assert.strictEqual(readDialog({}), null);
        assert.strictEqual(readDialog({ id: '', parts: [] }), null);
    });

    test('the thinking of a turn is kept with the dialog, and bounded', () => {
        const dialog = readDialog({
            id: 'one',
            parts: [
                { kind: 'reasoning', text: 'сначала читаю правила' },
                { kind: 'reasoning', text: '' },
                { kind: 'reasoning', text: 'x'.repeat(9000) },
            ],
        });
        assert.strictEqual(dialog.parts.length, 2, 'an empty thinking is not a part');
        assert.strictEqual(dialog.parts[0].text, 'сначала читаю правила');
        assert.strictEqual(dialog.parts[1].text.length, 8000, 'the thinking of a dialog is short');
    });

    test('the dialogs of the past are kept, the newest first', async () => {
        const store = createStore(fakeMemento());
        await store.addDialog({
            id: 'one',
            title: 'Первый',
            at: '2026-12-05T09:00:00.000Z',
            parts: [{ kind: 'user', text: 'вопрос' }, { kind: 'agent', text: 'ответ' }],
        });
        await store.addDialog({
            id: 'two',
            title: 'Второй',
            at: '2026-12-05T10:00:00.000Z',
            parts: [{ kind: 'user', text: 'ещё вопрос' }],
        });
        const list = store.dialogs();
        assert.strictEqual(list.length, 2);
        // The newest is the first.
        assert.strictEqual(list[0].id, 'two');
        assert.strictEqual(list[1].id, 'one');
        assert.strictEqual(list[1].parts.length, 2);
        assert.strictEqual(list[1].parts[0].kind, 'user');
        assert.strictEqual(list[1].parts[1].kind, 'agent');
    });

    test('the dialogs are bounded', async () => {
        const store = createStore(fakeMemento());
        for (let index = 0; index < DIALOG_LIMIT + 10; index += 1) {
            await store.addDialog({
                id: `d${index}`,
                title: `Диалог ${index}`,
                at: '2026-12-05T09:00:00.000Z',
                parts: [{ kind: 'user', text: 'вопрос' }],
            });
        }
        const list = store.dialogs();
        assert.strictEqual(list.length, DIALOG_LIMIT);
        // The newest are the ones that are kept.
        assert.strictEqual(list[0].id, `d${DIALOG_LIMIT + 9}`);
    });

    test('a dialog may be forgotten', async () => {
        const store = createStore(fakeMemento());
        await store.addDialog({ id: 'one', title: 'Первый', at: '', parts: [{ kind: 'user', text: 'x' }] });
        await store.addDialog({ id: 'two', title: 'Второй', at: '', parts: [{ kind: 'user', text: 'y' }] });
        await store.removeDialog('one');
        const list = store.dialogs();
        assert.strictEqual(list.length, 1);
        assert.strictEqual(list[0].id, 'two');
    });

    test('the parts of a dialog are the ones the panel knows', () => {
        const dialog = readDialog({
            id: 'one',
            title: 'Диалог',
            at: '',
            parts: [
                { kind: 'user', text: 'вопрос' },
                { kind: 'agent', text: 'ответ' },
                { kind: 'line', level: 'warn', text: 'предупреждение' },
                { kind: 'tool', name: 'write_file', label: 'запись', summary: 'ok', ok: true, changes: [{ op: 'edit', path: 'a.js' }] },
                { kind: 'nonsense' },
                { kind: 'user' },
                null,
            ],
        });
        assert.strictEqual(dialog.parts.length, 4);
        assert.deepStrictEqual(dialog.parts.map((part) => part.kind), ['user', 'agent', 'line', 'tool']);
        assert.strictEqual(dialog.parts[2].level, 'warn');
        assert.strictEqual(dialog.parts[3].name, 'write_file');
        assert.strictEqual(dialog.parts[3].changes.length, 1);
    });

    test('the write gate result is kept with the dialog, with its edits and state', () => {
        const dialog = readDialog({
            id: 'one',
            title: 'Диалог',
            at: '',
            parts: [
                { kind: 'user', text: 'вопрос' },
                {
                    kind: 'write',
                    callId: 'w1',
                    path: 'src/a.js',
                    ok: true,
                    bytes: 42,
                    mode: 'patch',
                    edits: [{ from: 4, to: 4 }, { from: 'bad', to: 1 }],
                    state: 'state text',
                    error: 'ignored when ok',
                },
                { kind: 'write', callId: 'w2', path: '', ok: true },
            ],
        });
        assert.deepStrictEqual(dialog.parts.map((part) => part.kind), ['user', 'write']);
        const part = dialog.parts[1];
        assert.strictEqual(part.path, 'src/a.js');
        assert.strictEqual(part.ok, true);
        assert.strictEqual(part.bytes, 42);
        assert.strictEqual(part.mode, 'patch');
        assert.deepStrictEqual(part.edits, [{ from: 4, to: 4 }]);
        assert.strictEqual(part.state, 'state text');
    });

    test('the state of the extension is written whole', async () => {
        const memento = fakeMemento();
        const store = createStore(memento);
        await store.addDialog({ id: 'one', title: 'Первый', at: '', parts: [{ kind: 'user', text: 'x' }] });
        // The key of the dialogs is there, and it holds the list.
        assert.ok(memento.map.has(DIALOGS_KEY));
        assert.strictEqual(memento.map.get(DIALOGS_KEY).length, 1);
    });
});
