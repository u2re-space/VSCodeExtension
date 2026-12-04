/**
 * @file src/agent/attachments.mjs
 * @module agent/attachments
 * @purpose The attachments of a question: the files the user attaches, and what they are.
 *
 *   A file is what its **bytes** say it is, not what its name says. So the type of every
 *   attachment is decided by the signature of the bytes:
 *
 *   | | what it is | what the model gets |
 *   |---|---|---|
 *   | a picture | PNG, JPEG, WebP, GIF | the image itself — the model sees it |
 *   | a text | SVG, HTML, JSON, any text | the document, in its own block of text |
 *   | a file | everything else | a note: the name, the type and the size |
 *
 *   The **SVG is a text**: it is XML, and a model cannot draw from an SVG given as an
 *   image — it has no raster there. The document itself is what the model needs.
 *
 *   The files come from the disk of the machine of the editor, so they may be anywhere:
 *   the workspace is the usual place, but the user may attach a file from anywhere.
 *
 * @depends none
 * @usedBy agent/index
 * @exports detectKind, readAttachment, ATTACHMENT_LIMIT
 * @ai.tags attachments, files, images
 * @ai.hint io
 */

/**
 * The largest attachment, in bytes.
 *
 * The house has the same cap for every asset: an asset over it is a note, not a payload.
 */
export const ATTACHMENT_LIMIT = 4 * 1024 * 1024;

/** The signatures of the pictures: the bytes every picture of a kind begins with. */
const PICTURES = Object.freeze([
    { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
    { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
    { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
    { mime: 'image/bmp', bytes: [0x42, 0x4d] },
    { mime: 'image/tiff', bytes: [0x49, 0x49, 0x2a, 0x00] },
    { mime: 'image/tiff', bytes: [0x4d, 0x4d, 0x00, 0x2a] },
]);

/** The bytes of a picture of the web: `RIFF....WEBP`. */
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

/** The container of the formats of the new: the brand is at the eighth byte. */
const FTYP = [0x66, 0x74, 0x79, 0x70];

const startsWith = (bytes, signature) => {
    if (bytes.length < signature.length) {
        return false;
    }
    return signature.every((byte, index) => bytes[index] === byte);
};

const isAscii = (bytes) => {
    const sample = bytes.subarray(0, 4096);
    for (const byte of sample) {
        // A byte of a text: the latin letters, the digits, the punctuation and the space.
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
        const brand = Array.from(data.subarray(8, 12));
        if (brand.every((byte, index) => byte === WEBP[index])) {
            return { mime: 'image/webp', kind: 'image', text: null };
        }
    }
    if (data.length >= 12 && startsWith(data.subarray(4, 8), FTYP)) {
        const brand = Buffer.from(data.subarray(8, 12)).toString('ascii').toLowerCase();
        if (brand.startsWith('avif') || brand.startsWith('mif1') || brand.startsWith('hei')) {
            return { mime: `image/${brand}`, kind: 'image', text: null };
        }
        if (brand.startsWith('mp4')) {
            return { mime: 'video/mp4', kind: 'file', text: null };
        }
    }
    if (isAscii(data)) {
        const text = Buffer.from(data).toString('utf8');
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
    // The binary that nobody named: the claim of the caller is the best that is left.
    return { mime: claimed || 'application/octet-stream', kind: 'file', text: null };
}

/**
 * Read a file and make it an attachment of a question.
 *
 * The file is read through the API of the editor, so a file of a remote workspace is read
 * on the machine of the workspace — and the bytes are the same wherever the file lives.
 *
 * @param {object} vscode the API of the editor
 * @param {string} fsPath the path of the file
 * @returns {Promise<{ name: string, mime: string, kind: string, data: string, bytes: number }|null>}
 */
export async function readAttachment(vscode, fsPath) {
    const path = String(fsPath ?? '').trim();
    if (!path) {
        return null;
    }
    let uri;
    try {
        uri = vscode.Uri.file(path);
    } catch {
        return null;
    }
    let bytes;
    try {
        bytes = await vscode.workspace.fs.readFile(uri);
    } catch {
        return null;
    }
    if (!bytes || !bytes.length) {
        return null;
    }
    const name = path.split(/[\\/]/).pop() || path;
    const detected = detectKind(bytes, '');
    return {
        name,
        mime: detected.mime,
        kind: detected.kind,
        data: Buffer.from(bytes).toString('base64'),
        bytes: bytes.length,
    };
}
