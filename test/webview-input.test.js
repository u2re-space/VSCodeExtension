/**
 * @file test/webview-input.test.js
 * @module test/webview-input
 * @purpose The input of the panel: the drop and the paste.
 *
 *   The panel takes the files of a question three ways: the dialog of the editor, the
 *   **drop** of a file into the panel, and the **paste** of the clipboard.
 *
 *   The drop and the paste happen in the page of the webview — the editor does not see
 *   them. So the parts of them that the page owns are tested here: the reading of the
 *   files of a drop, the reading of the clipboard of a paste, and the base64 URL that a
 *   user may paste as text.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, webview, input
 */

import assert from 'assert';

import {
    base64UrlToBytes,
    dataUrlToBytes,
    filesFromDataTransfer,
    filesFromClipboard,
    textAttachments,
} from '../src/agent/inputs.mjs';

suite('agent inputs', () => {
    test('a data URL becomes the bytes of a file', () => {
        const url = dataUrlToBytes('data:image/png;base64,iVBORw0KGgo=');
        assert.ok(url);
        assert.strictEqual(url.bytes.length, 8);
        assert.strictEqual(url.mime, 'image/png');
        assert.strictEqual(Buffer.from(url.bytes).toString('base64'), 'iVBORw0KGgo=');
        // The type of the URL is the type of the file.
        const typed = dataUrlToBytes('data:text/plain;base64,aGk=');
        assert.strictEqual(typed.mime, 'text/plain');
        assert.strictEqual(Buffer.from(typed.bytes).toString('utf8'), 'hi');
        // A broken URL is no file.
        assert.strictEqual(dataUrlToBytes('not a url'), null);
        assert.strictEqual(dataUrlToBytes('data:image/png;base64,!!!'), null);
        assert.strictEqual(dataUrlToBytes(''), null);
    });

    test('a base64 URL becomes the bytes of a file', () => {
        // The user pastes the data of a picture — a long base64 without the prefix.
        const url = base64UrlToBytes('iVBORw0KGgoAAAANSUhEUg==');
        assert.ok(url);
        assert.strictEqual(url.mime, 'image/png');
        assert.strictEqual(Buffer.from(url.bytes).toString('base64'), 'iVBORw0KGgoAAAANSUhEUg==');
        // A plain word is not a picture.
        assert.strictEqual(base64UrlToBytes('hello'), null);
        assert.strictEqual(base64UrlToBytes(''), null);
    });

    test('the files of a drop become the attachments', async () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const file = {
            name: 'a.png',
            type: 'image/png',
            arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length),
        };
        // The list of the items of a transfer is **array-like**, not an array: the
        // browser gives a `DataTransferItemList`. A reader that asks `Array.isArray`
        // about it says no — and reads nothing.
        const transfer = {
            items: { length: 1, 0: { kind: 'file', getAsFile: () => file } },
            files: { length: 1, 0: file },
        };
        const list = await filesFromDataTransfer(transfer);
        assert.strictEqual(list.length, 1);
        assert.strictEqual(list[0].name, 'a.png');
        // The bytes decide what the file is.
        assert.strictEqual(list[0].kind, 'image');
        assert.strictEqual(list[0].mime, 'image/png');
        assert.strictEqual(list[0].data, png.toString('base64'));
    });

    test('a plain array of items works too', async () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
        const file = {
            name: 'a.png',
            type: 'image/png',
            arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length),
        };
        const list = await filesFromDataTransfer({
            items: [{ kind: 'file', getAsFile: () => file }],
            files: [file],
        });
        assert.strictEqual(list.length, 1);
        assert.strictEqual(list[0].name, 'a.png');
    });

    test('a drop without files is nothing', async () => {
        assert.deepStrictEqual(await filesFromDataTransfer(null), []);
        assert.deepStrictEqual(await filesFromDataTransfer({ files: [] }), []);
    });

    test('the clipboard of a paste becomes the attachments', async () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const list = await filesFromClipboard({
            items: {
                length: 1,
                0: {
                    kind: 'file',
                    getAsFile: () => ({
                        name: '',
                        type: 'image/png',
                        arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length),
                    }),
                },
            },
        });
        assert.strictEqual(list.length, 1);
        // The picture of the clipboard has no name: it gets one.
        assert.strictEqual(list[0].name, 'вставленная картинка');
        assert.strictEqual(list[0].kind, 'image');
    });

    test('the text of a paste may carry a picture', () => {
        // The user pastes the data of a picture as text.
        const attachments = textAttachments('data:image/png;base64,iVBORw0KGgo=');
        assert.strictEqual(attachments.length, 1);
        assert.strictEqual(attachments[0].kind, 'image');
        assert.strictEqual(attachments[0].name, 'вставленная картинка');
        // A plain text is not an attachment: it is the text of the question.
        assert.deepStrictEqual(textAttachments('just a question'), []);
    });
});
