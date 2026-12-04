/**
 * @file src/agent/inputs.mjs
 * @module agent/inputs
 * @purpose The input of the panel: the files of a question that arrive by drop or paste.
 *
 *   The panel takes the files of a question three ways:
 *
 *   1. the **dialog** of the editor — the paths of the files come from the host;
 *   2. the **drop** — a file dragged into the panel;
 *   3. the **paste** — the clipboard of the user.
 *
 *   The second and the third happen in the page of the webview: the editor does not see
 *   them, and the page owns the bytes. So the helpers of this module run **in the page** —
 *   they are pure DOM work, and they are tested without a browser.
 *
 *   The paste has three faces, and all three are answers:
 *
 *   | what the user pastes | what happens |
 *   |---|---|
 *   | a picture or a file (the items of the clipboard) | it becomes an attachment |
 *   | a **data URL** (`data:image/png;base64,…`) | it becomes an attachment — the picture itself |
 *   | a **base64 URL** (the bare data of a picture) | it becomes an attachment too |
 *
 *   The last one is the awkward one: the bare base64 of a picture is a long line of
 *   letters, and it looks like a word. So the reader has to tell a picture from a word —
 *   and the **bytes** decide: the picture of a PNG begins with its signature.
 *
 *   The module is **universal**: it uses the APIs of the platform and nothing else — no
 *   Node.js, no browser. So the same code runs in the page of the webview and in the host
 *   of the editor, and the two never disagree about what a file is.
 *
 * @depends none
 * @usedBy icons/agent.mjs
 * @exports dataUrlToBytes, base64UrlToBytes, filesFromDataTransfer, filesFromClipboard,
 *          textAttachments, detectKind, bytesToBase64, bytesToText
 * @ai.tags inputs, drop, paste, clipboard
 * @ai.hint pure
 */

/**
 * The signatures of the pictures: the bytes every picture of a kind begins with.
 *
 * The list is the one of `agent/attachments.mjs` — the same rule on both sides of the
 * wire: the **bytes** decide what a file is.
 */
const PICTURES = Object.freeze([
    { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
    { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
    { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
    { mime: 'image/bmp', bytes: [0x42, 0x4d] },
]);

const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

const startsWith = (bytes, signature) => {
    if (bytes.length < signature.length) {
        return false;
    }
    return signature.every((byte, index) => bytes[index] === byte);
};

const isAscii = (bytes) => {
    const sample = bytes.subarray(0, 4096);
    for (const byte of sample) {
        if (byte === 0x09 || byte === 0x0a || byte === 0x0d) {
            continue;
        }
        if (byte < 0x20 || byte === 0x7f) {
            return false;
        }
    }
    return true;
};

/**
 * The bytes of a base64 text.
 *
 * `atob` is the way of the platform: it is in every browser and in every Node.js since
 * the sixteenth. So the module needs nothing of its own.
 *
 * @param {string} payload
 * @returns {Uint8Array|null}
 */
export function base64ToBytes(payload) {
    const text = String(payload ?? '').trim().replace(/\s+/g, '');
    if (!text) {
        return null;
    }
    try {
        const binary = atob(text);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
    } catch {
        return null;
    }
}

/**
 * The bytes as the base64 of them.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBase64(bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    let binary = '';
    // The chunks: a long string at once is slow in a browser.
    const chunk = 0x8000;
    for (let index = 0; index < data.length; index += chunk) {
        binary += String.fromCharCode.apply(null, data.subarray(index, index + chunk));
    }
    return btoa(binary);
}

/**
 * The bytes as the text of them.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToText(bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    return new TextDecoder('utf-8').decode(data);
}

/**
 * What the bytes of a file are.
 *
 * The name of the file is only a hint: the bytes are the fact. So a picture that came as
 * `application/octet-stream` is a picture, and a binary that came as `text/plain` is a
 * file.
 *
 * @param {Uint8Array} bytes
 * @param {string} [hint] the type the caller named
 * @returns {{ mime: string, kind: 'image'|'text'|'file', text: string|null }}
 */
export function detectKind(bytes, hint = '') {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    const claimed = String(hint ?? '').toLowerCase();
    for (const picture of PICTURES) {
        if (startsWith(data, picture.bytes)) {
            return { mime: picture.mime, kind: 'image', text: null };
        }
    }
    if (startsWith(data, RIFF) && data.length >= 12) {
        const brand = data.subarray(8, 12);
        if (brand[0] === WEBP[0] && brand[1] === WEBP[1] && brand[2] === WEBP[2] && brand[3] === WEBP[3]) {
            return { mime: 'image/webp', kind: 'image', text: null };
        }
    }
    if (isAscii(data)) {
        const text = bytesToText(data);
        const head = text.trimStart().slice(0, 64).toLowerCase();
        if (head.startsWith('<svg') || (head.startsWith('<?xml') && text.includes('<svg'))) {
            return { mime: 'image/svg+xml', kind: 'text', text };
        }
        if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
            return { mime: 'text/html', kind: 'text', text };
        }
        if ((head.startsWith('{') || head.startsWith('[')) && (() => {
            try {
                JSON.parse(text);
                return true;
            } catch {
                return false;
            }
        })()) {
            return { mime: 'application/json', kind: 'text', text };
        }
        return { mime: claimed.startsWith('text/') ? claimed : 'text/plain', kind: 'text', text };
    }
    return { mime: claimed || 'application/octet-stream', kind: 'file', text: null };
}

/**
 * A data URL becomes the bytes of a file.
 *
 * @param {string} url the data URL
 * @returns {{ bytes: Uint8Array, mime: string }|null}
 */
export function dataUrlToBytes(url) {
    const text = String(url ?? '').trim();
    const match = /^data:([^;,]*)((?:;[^;,=]+=[^;,]*)*)(;base64)?,(.*)$/is.exec(text);
    if (!match) {
        return null;
    }
    const mime = String(match[1] ?? '').trim() || 'text/plain';
    const isBase64 = Boolean(match[3]);
    const payload = String(match[4] ?? '').trim();
    if (!payload) {
        return null;
    }
    if (isBase64) {
        const bytes = base64ToBytes(payload);
        return bytes && bytes.length ? { bytes, mime } : null;
    }
    try {
        const bytes = new TextEncoder().encode(decodeURIComponent(payload));
        return bytes.length ? { bytes, mime } : null;
    } catch {
        return null;
    }
}

/**
 * The bare base64 of a picture becomes the bytes of a file.
 *
 * The user pastes the data of a picture without the prefix — a long line of letters. It
 * looks like a word, so the reader has to tell a picture from a word: the **bytes**
 * decide, and the signature of a picture is the proof.
 *
 * @param {string} text the pasted text
 * @returns {{ bytes: Uint8Array, mime: string }|null}
 */
export function base64UrlToBytes(text) {
    const payload = String(text ?? '').trim().replace(/\s+/g, '');
    if (!payload || payload.length < 16) {
        return null;
    }
    // The base64 of a picture: the letters, the digits, the two marks and the padding.
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
        return null;
    }
    const bytes = base64ToBytes(payload);
    if (!bytes || !bytes.length) {
        return null;
    }
    // The base64 must survive the round trip: otherwise the payload is not base64.
    if (bytesToBase64(bytes).replace(/=+$/, '') !== payload.replace(/=+$/, '')) {
        return null;
    }
    const detected = detectKind(bytes, '');
    if (detected.kind !== 'image') {
        return null;
    }
    return { bytes, mime: detected.mime };
}

/**
 * The attachment of the bytes of a file.
 *
 * @param {Uint8Array} bytes
 * @param {string} name
 * @param {string} [hint]
 * @returns {{ name: string, mime: string, kind: string, data: string, bytes: number }}
 */
const attachmentOf = (bytes, name, hint = '') => {
    const detected = detectKind(bytes, hint);
    return {
        name,
        mime: detected.mime,
        kind: detected.kind,
        data: bytesToBase64(bytes),
        bytes: bytes.length,
    };
};

/**
 * The list of the items of a transfer.
 *
 * `DataTransferItemList` is **not** an array: it is array-like, and `Array.isArray` says
 * no about it. So the list is built with `Array.from`, and a missing list is an empty
 * one.
 *
 * @param {DataTransfer|null} transfer
 * @returns {DataTransferItem[]}
 */
function itemsOf(transfer) {
    const items = transfer?.items;
    if (!items || typeof items.length !== 'number') {
        return [];
    }
    return Array.from(items);
}

/**
 * The list of the files of a transfer.
 *
 * `FileList` is array-like too, for the same reason.
 *
 * @param {DataTransfer|null} transfer
 * @returns {File[]}
 */
function filesOf(transfer) {
    const files = transfer?.files;
    if (!files || typeof files.length !== 'number') {
        return [];
    }
    return Array.from(files);
}

/**
 * The files of a drop become the attachments.
 *
 * The `drop` event of the page carries the files in `dataTransfer.files` — and the items
 * of it, which know how to give a file. The items come first: they are the ones the
 * browser gives for a file from **outside** the page.
 *
 * @param {DataTransfer|null} transfer
 * @returns {Promise<object[]>}
 */
export async function filesFromDataTransfer(transfer) {
    if (!transfer) {
        return [];
    }
    const out = [];
    const seen = new Set();
    for (const item of itemsOf(transfer)) {
        if (!item || item.kind !== 'file') {
            continue;
        }
        const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        if (file) {
            await appendFile(out, seen, file);
        }
    }
    if (!out.length) {
        for (const file of filesOf(transfer)) {
            await appendFile(out, seen, file);
        }
    }
    return out;
}

/**
 * One file of a drop or of a paste becomes an attachment.
 *
 * @param {object[]} out
 * @param {Set<string>} seen
 * @param {File} file
 * @returns {Promise<void>}
 */
async function appendFile(out, seen, file) {
    const name = String(file?.name ?? 'файл');
    if (seen.has(name)) {
        return;
    }
    const bytes = await bytesOf(file);
    if (!bytes || !bytes.length) {
        return;
    }
    seen.add(name);
    out.push(attachmentOf(bytes, name, file?.type ?? ''));
}

/**
 * The bytes of a file of the clipboard or of a drop.
 *
 * @param {File} file
 * @returns {Promise<Uint8Array|null>}
 */
async function bytesOf(file) {
    if (!file) {
        return null;
    }
    try {
        if (typeof file.arrayBuffer === 'function') {
            const buffer = await file.arrayBuffer();
            return new Uint8Array(buffer);
        }
        if (typeof file.text === 'function') {
            const text = await file.text();
            return new TextEncoder().encode(text);
        }
    } catch {
        return null;
    }
    return null;
}

/**
 * The files of the clipboard become the attachments.
 *
 * The paste of a picture gives an item of the clipboard with a file in it. The name of
 * the file is often empty — the picture of the clipboard has no name — so it gets one.
 *
 * @param {DataTransfer|null} transfer
 * @returns {Promise<object[]>}
 */
export async function filesFromClipboard(transfer) {
    if (!transfer) {
        return [];
    }
    const out = [];
    const seen = new Set();
    for (const item of itemsOf(transfer)) {
        if (!item || item.kind !== 'file') {
            continue;
        }
        const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        if (!file) {
            continue;
        }
        const name = String(file.name ?? '').trim() || 'вставленная картинка';
        const bytes = await bytesOf(file);
        if (!bytes || !bytes.length) {
            continue;
        }
        seen.add(name);
        out.push(attachmentOf(bytes, name, file.type ?? ''));
    }
    if (!out.length) {
        for (const file of filesOf(transfer)) {
            await appendFile(out, seen, file);
        }
    }
    return out;
}

/**
 * The text of a paste may carry a picture.
 *
 * Two forms are answers: the data URL (`data:image/png;base64,…`) and the bare base64 of
 * a picture. The second one is the awkward one — it looks like a word, and the bytes
 * decide.
 *
 * @param {string} text
 * @returns {object[]}
 */
export function textAttachments(text) {
    const body = String(text ?? '').trim();
    if (!body) {
        return [];
    }
    const url = dataUrlToBytes(body);
    if (url) {
        const detected = detectKind(url.bytes, url.mime);
        return [attachmentOf(url.bytes, 'вставленная картинка', detected.mime)];
    }
    const bare = base64UrlToBytes(body);
    if (bare) {
        return [attachmentOf(bare.bytes, 'вставленная картинка', bare.mime)];
    }
    return [];
}
