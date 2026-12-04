/**
 * The check of the drop and the paste in a real browser.
 *
 * The drop and the paste happen in the page of the webview, and the page is the only
 * place where they can be tried. So the check drives a real Chrome over the DevTools
 * protocol: it drops a file into the page, pastes a picture into it, and reads what the
 * panel made of it.
 *
 * It is the proof that the browser gives the files of a drop and the items of a
 * clipboard to the page — the thing that no unit test can show.
 *
 *   node scripts/check-drop-paste.mjs [chrome]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const CHROME = process.argv[2]
    || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'vext-drop-'));
await fs.copyFile(path.join(root, 'src', 'agent', 'inputs.mjs'), path.join(work, 'inputs.mjs'));

// The page: the helpers of the panel, and the two calls the check makes.
await fs.writeFile(path.join(work, 'page.html'), `<!doctype html>
<html lang="ru"><head><meta charset="UTF-8" /><title>drop and paste</title></head>
<body><script type="module">
import { filesFromClipboard, filesFromDataTransfer, textAttachments } from './inputs.mjs';

window.__results = {};

// The drop: the files of the transfer of the page.
window.__drop = async (transfer) => {
    const files = await filesFromDataTransfer(transfer);
    window.__results.drop = files.map((file) => ({ name: file.name, kind: file.kind, mime: file.mime, bytes: file.bytes }));
    return window.__results.drop;
};

// The paste: the items of the clipboard.
window.__paste = async (transfer) => {
    const files = await filesFromClipboard(transfer);
    window.__results.paste = files.map((file) => ({ name: file.name, kind: file.kind, mime: file.mime, bytes: file.bytes }));
    return window.__results.paste;
};

// The text of a paste: a data URL and the bare base64 of a picture.
window.__results.url = textAttachments('data:image/png;base64,${PNG_BASE64}').map((file) => ({ kind: file.kind, mime: file.mime }));
window.__results.bare = textAttachments('${PNG_BASE64}').map((file) => ({ kind: file.kind, mime: file.mime }));
window.__results.word = textAttachments('just a question').length;

window.__ready = true;
</script></body></html>`, 'utf8');

// The page is served over HTTP: the modules of a `file://` page are refused by the
// browser (the origin of them is opaque), and the helpers of the panel are a module.
const http = await import('node:http');

const server = http.createServer(async (request, response) => {
    const name = String(request.url ?? '/').replace(/^\//, '') || 'page.html';
    try {
        const body = await fs.readFile(path.join(work, path.basename(name)));
        response.writeHead(200, { 'Content-Type': name.endsWith('.mjs') ? 'text/javascript' : 'text/html' });
        response.end(body);
    } catch {
        response.writeHead(404);
        response.end('not found');
    }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const httpPort = server.address().port;
const pageUrl = `http://127.0.0.1:${httpPort}/page.html`;
const port = 9333 + Math.floor(Math.random() * 200);
// The chrome with the remote debugging: the check speaks the protocol of it.
const chrome = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + path.join(work, 'profile'),
    'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The list of the targets of the browser. */
const targets = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null);
    return response ? await response.json() : [];
};

/** The answer of the protocol of the browser. */
const command = (socket, id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the browser did not answer ${method}`)), 30000);
    const onMessage = (event) => {
        let message;
        try {
            message = JSON.parse(event.data);
        } catch {
            return;
        }
        if (message.id !== id) {
            return;
        }
        clearTimeout(timer);
        socket.removeEventListener('message', onMessage);
        if (message.error) {
            reject(new Error(message.error.message ?? 'the browser refused the command'));
            return;
        }
        resolve(message.result);
    };
    socket.addEventListener('message', onMessage);
    socket.send(JSON.stringify({ id, method, params }));
});

let socket = null;
try {
    // The browser needs a moment to open the port of the debugging.
    let list = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
        list = await targets();
        if (list.length) {
            break;
        }
        await wait(250);
    }
    const page = list.find((item) => item.type === 'page') ?? list[0];
    if (!page?.webSocketDebuggerUrl) {
        throw new Error('the browser did not open the debugging port');
    }

    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('the socket of the browser did not open')), { once: true });
    });

    await command(socket, 1, 'Page.enable');
    await command(socket, 2, 'Page.navigate', { url: pageUrl });
    await wait(1500);

    // The answer of the page: the helpers of the panel, and the two calls. The page is
    // the one of the check itself — the helpers live in it.
    const expression = `(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const until = Date.now() + 8000;
        while (!window.__ready && Date.now() < until) { await wait(50); }
        const PNG = '${PNG_BASE64}';
        const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
        const dropTransfer = new DataTransfer();
        dropTransfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
        const dropped = await window.__drop(dropTransfer);
        const pasteTransfer = new DataTransfer();
        pasteTransfer.items.add(new File([bytes], '', { type: 'image/png' }));
        const pasted = await window.__paste(pasteTransfer);
        // What the browser gives: the items and the files of the transfer.
        const probe = {
            itemKinds: Array.from(dropTransfer.items || []).map((item) => item.kind),
            itemTypes: Array.from(dropTransfer.items || []).map((item) => item.type),
            getAsFile: dropTransfer.items && dropTransfer.items.length
                ? typeof dropTransfer.items[0].getAsFile
                : 'no items',
            hasFile: typeof dropTransfer.items?.[0]?.getAsFile === 'function'
                ? Boolean(dropTransfer.items[0].getAsFile())
                : false,
            filesLength: dropTransfer.files ? dropTransfer.files.length : 'no files',
            pasteItemKinds: Array.from(pasteTransfer.items || []).map((item) => item.kind),
        };
        return JSON.stringify({ dropped, pasted, probe, results: window.__results });
    })()`;

    const answer = await command(socket, 3, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
    });

    const payload = answer?.result?.value;
    if (!payload) {
        throw new Error(`the page did not answer: ${JSON.stringify(answer).slice(0, 400)}`);
    }

    // The answer of the page is a JSON text, or the object itself when the browser
    // parsed it.
    const results = typeof payload === 'string' ? JSON.parse(payload) : payload;
    console.log('the drop  :', JSON.stringify(results.dropped));
    console.log('the paste :', JSON.stringify(results.pasted));
    console.log('the probe :', JSON.stringify(results.probe));
    console.log('a data URL:', JSON.stringify(results.results?.url));
    console.log('a bare base64:', JSON.stringify(results.results?.bare));
    console.log('a plain word:', results.results?.word, '(the attachments of it)');

    const ok = results.dropped?.length === 1
        && results.dropped[0].kind === 'image'
        && results.pasted?.length === 1
        && results.pasted[0].kind === 'image'
        && results.results?.url?.length === 1
        && results.results?.bare?.length === 1
        && results.results?.word === 0;
    console.log(ok ? 'ok  the drop and the paste work in the browser' : 'FAIL: something did not work.');
    process.exitCode = ok ? 0 : 1;
} catch (error) {
    console.error(`FAIL: ${error?.message ?? String(error)}`);
    process.exitCode = 1;
} finally {
    try {
        socket?.close();
    } catch { /* the browser is gone */ }
    chrome.kill();
    server.close();
    // The profile of the browser holds a file that is locked for a moment after the
    // browser goes: the cleaning waits for it.
    await wait(500);
    await fs.rm(work, { recursive: true, force: true }).catch(() => { /* the temp is the temp */ });
}
