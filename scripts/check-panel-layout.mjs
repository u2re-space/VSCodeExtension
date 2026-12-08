/**
 * The check of the layout of the panel.
 *
 * The panel is a page of a webview, and the layout of it is the one thing a unit test
 * cannot see: the height of the body, the scroll of the log, the place of the buttons.
 *
 * The check drives a real browser over the DevTools protocol: it measures the elements of
 * the panel and reads the computed styles of them.
 *
 *   node scripts/check-panel-layout.mjs [chrome]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const CHROME = process.argv[2]
    || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'vext-layout-'));

const panel = await fs.readFile(path.join(root, 'dist', 'agent-panel.mjs'), 'utf8');
const css = await fs.readFile(path.join(root, 'icons', 'webview.css'), 'utf8');
const panelScript = panel.replace(
    /(var|const|let)\s+vscode\s*=\s*acquireVsCodeApi\(\)/,
    'var vscode = { postMessage: () => {} }',
);

// The styles of VS Code itself: the workbench injects them into the body of every
// webview (`_defaultStyles` of the preload of the webview). They come in a layer, so
// the styles of the extension win — but the **padding of the body** and the size of the
// html are what the panel lives in, and they are worth reproducing exactly.
const VSCODE_STYLES = `
@layer vscode-default {
    html {
        scrollbar-color: var(--vscode-scrollbarSlider-background) var(--vscode-editor-background);
    }
    body {
        overscroll-behavior-x: none;
        background-color: transparent;
        color: var(--vscode-editor-foreground);
        font-family: var(--vscode-font-family);
        font-weight: var(--vscode-font-weight);
        font-size: var(--vscode-font-size);
        margin: 0;
        padding: 0 20px;
    }
    img, video { max-width: 100%; max-height: 100%; }
    a, a code { color: var(--vscode-textLink-foreground); }
    p > a { text-decoration: var(--text-link-decoration); }
    a:hover { color: var(--vscode-textLink-activeForeground); }
    a:focus, input:focus, select:focus, textarea:focus {
        outline: 1px solid -webkit-focus-ring-color;
        outline-offset: -1px;
    }
}
`;

// The **real** page of the panel: the check measures what the extension really renders.
// A page written by hand would hide the very bugs it looks for.
const { agentHtml } = await import(pathToFileURL(path.join(root, 'src', 'agent', 'html.mjs')).href);
const realHtml = agentHtml({
    cssHref: 'webview.css',
    scriptHref: 'agent-panel.mjs',
    nonce: 'check',
    cspSource: 'https://vscode.local',
    theme: 'native',
});
// The body of the real page, without the script of it.
const body = realHtml
    .slice(realHtml.indexOf('<body'), realHtml.indexOf('</body>'))
    .replace(/<script[\s\S]*?<\/script>/g, '');

await fs.writeFile(path.join(work, 'index.html'), `<!doctype html>
<html lang="en" style="width: 100%; height: 100%;">
<head><meta charset="UTF-8" /><title>the layout of the panel</title>
<style>
    /* The host of the webview of VS Code: the body holds the frame, and the frame is
       absolute and as tall as the host. The panel lives in the frame. */
    html, body { margin: 0; overflow: hidden; width: 100%; height: 100%; overscroll-behavior-x: none; }
    #frame { display: block; margin: 0; overflow: hidden; position: absolute; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<iframe id="frame" src="content.html"></iframe>
</body>
</html>`, 'utf8');

// The content of the frame: the real page of the panel, with the styles of VS Code.
await fs.writeFile(path.join(work, 'content.html'), `<!doctype html>
<html data-theme="native" lang="ru">
<head><meta charset="UTF-8" /><title>the panel</title>
<style>${VSCODE_STYLES}</style>
<style>${css}</style>
</head>
${body}
<script>
// The errors of the page: a script that does not run is half of the bugs. The handler
// is here, before the script of the panel — the script of the panel is a module, and a
// module that throws says nothing to the page.
window.__errors = [];
window.__errorDetails = [];
window.addEventListener('error', (event) => {
    window.__errors.push(String(event.message ?? event.error ?? ''));
    window.__errorDetails.push({
        message: String(event.message ?? ''),
        line: event.lineno ?? 0,
        column: event.colno ?? 0,
        source: String(event.filename ?? ''),
    });
});
</script>
<script>${panelScript}</script>
<script type="module">
// A long conversation: the log must scroll, and the composer must stay where it is.
const log = document.getElementById('log');
for (let index = 0; index < 60; index += 1) {
    const row = document.createElement('div');
    row.className = 'agent-msg';
    row.dataset.role = 'agent';
    row.textContent = 'Строка разговора ' + index + '. '.repeat(6);
    log.appendChild(row);
}
// The cards of the tools: they are the part that gets squeezed when the content does
// not fit, so the check must have them.
for (let index = 0; index < 8; index += 1) {
    const card = document.createElement('div');
    card.className = 'agent-tool';
    card.dataset.kind = 'write';
    card.dataset.status = 'done';
    const head = document.createElement('div');
    head.className = 'agent-tool-head';
    const glyph = document.createElement('span');
    glyph.className = 'agent-tool-glyph';
    const name = document.createElement('span');
    name.className = 'agent-tool-name';
    name.textContent = 'запись файла';
    const summary = document.createElement('span');
    summary.className = 'agent-tool-summary';
    summary.textContent = '+ index.html';
    head.append(glyph, name, summary);
    const args = document.createElement('div');
    args.className = 'agent-tool-args';
    args.textContent = 'path: index.html\\ncontent: "(120 строк)"';
    card.append(head, args);
    log.appendChild(card);
}
// The attachment of a picture: the preview of it is a square.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABkmWSsAAAAT0lEQVR42u3OMQEAAAgDoJnc6BpjDyRgcqcCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4G0YZgAH2mQZjgAAAABJRU5ErkJggg==';
// The history of the dialogs: the host sends them.
window.postMessage({
    type: 'dialogs',
    dialogs: [{ id: 'd1', title: 'Диалог', at: '2026-12-05T09:14:00.000Z', parts: [] }],
}, '*');
const attachments = document.getElementById('attachments');
const chip = document.createElement('span');
chip.className = 'agent-attachment';
chip.dataset.kind = 'image';
const preview = document.createElement('span');
preview.className = 'agent-attachment-preview';
const picture = document.createElement('img');
picture.className = 'agent-attachment-image';
picture.src = 'data:image/png;base64,' + PNG;
picture.alt = 'картинка';
preview.appendChild(picture);
chip.appendChild(preview);
attachments.appendChild(chip);
attachments.hidden = false;
window.__ready = true;
</script>
</body>
</html>`, 'utf8');

const server = http.createServer(async (request, response) => {
    const name = path.basename(String(request.url ?? '/').split('?')[0]) || 'index.html';
    try {
        const body = await fs.readFile(path.join(work, name));
        response.writeHead(200, { 'Content-Type': name.endsWith('.html') ? 'text/html' : 'text/javascript' });
        response.end(body);
    } catch {
        response.writeHead(404);
        response.end('not found');
    }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const pageUrl = `http://127.0.0.1:${server.address().port}/`;

const port = 9733 + Math.floor(Math.random() * 200);
const chrome = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--window-size=760,900',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + path.join(work, 'profile'),
    'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    let list = [];
    for (let attempt = 0; attempt < 120; attempt += 1) {
        list = await (await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null))?.json() ?? [];
        if (list.length) {
            break;
        }
        await wait(250);
    }
    const page = list.find((item) => item.type === 'page') ?? list[0];
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('the socket did not open')), { once: true });
    });

    await command(socket, 1, 'Page.enable');
    await command(socket, 2, 'Emulation.setDeviceMetricsOverride', {
        width: 420, height: 700, deviceScaleFactor: 1, mobile: false,
    });
    await command(socket, 3, 'Page.navigate', { url: pageUrl });
    await wait(2000);

    // The errors of the frame: the message and where it happened.
    const errors = await command(socket, 5, 'Runtime.evaluate', {
        expression: `JSON.stringify(window.__errors ?? [])`,
        returnByValue: true,
    }).catch(() => null);
    if (errors?.result?.value && errors.result.value !== '[]') {
        console.log('the errors of the page:', errors.result.value);
    }
    const frameErrors = await command(socket, 6, 'Runtime.evaluate', {
        expression: `(() => {
            const frame = document.getElementById('frame');
            const win = frame.contentWindow;
            return JSON.stringify(win.__errorDetails ?? []);
        })()`,
        returnByValue: true,
    }).catch(() => null);
    if (frameErrors?.result?.value && frameErrors.result.value !== '[]') {
        console.log('the errors of the frame:', frameErrors.result.value);
    }

    const expression = `(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const frame = document.getElementById('frame');
        const until = Date.now() + 8000;
        while (Date.now() < until) {
            const probe = frame.contentDocument;
            if (probe && probe.getElementById('log') && frame.contentWindow.__ready) { break; }
            await wait(50);
        }
        const doc = frame.contentDocument;
        const win = frame.contentWindow;
        if (!doc) { return JSON.stringify({ error: 'no document', url: frame.src }); }
        const log = doc.getElementById('log');
        if (!log) { return JSON.stringify({ error: 'no log', html: doc.body ? doc.body.innerHTML.slice(0, 300) : 'no body' }); }
        // The scripts of the frame: a module that did not run leaves the page empty.
        const scripts = Array.from(doc.querySelectorAll('script')).map((node) => ({
            type: node.type || 'classic',
            head: (node.textContent || '').slice(0, 40),
        }));
        const frameErrors = Array.from(win.__errors ?? []);
        const body = doc.body;
        const composer = doc.getElementById('composer');
        const style = win.getComputedStyle(log);
        const bodyStyle = win.getComputedStyle(body);
        // The history: the button opens it, and the list of the dialogs is in it.
        doc.getElementById('history')?.click();
        await wait(300);
        const history = doc.getElementById('history-panel');
        const items = Array.from(doc.querySelectorAll('.agent-history-item')).map((node) => node.textContent);
        // The preview of a picture: the plate is a square and the picture fills it.
        const image = doc.querySelector('.agent-attachment-image');
        const plate = doc.querySelector('.agent-attachment-preview');
        const imageStyle = image ? win.getComputedStyle(image) : null;
        return JSON.stringify({
            logOverflowY: style.overflowY,
            logClientHeight: log.clientHeight,
            logScrollHeight: log.scrollHeight,
            logCanScroll: log.scrollHeight > log.clientHeight,
            // The cards of the tools must keep their height: a flex column squeezes them
            // when the content does not fit, and the card of a tool becomes a line.
            cardHeights: Array.from(doc.querySelectorAll('.agent-tool')).map((card) => Math.round(card.getBoundingClientRect().height)),
            cardCount: doc.querySelectorAll('.agent-tool').length,
            bodyHeight: body.getBoundingClientRect().height,
            bodyOverflowY: bodyStyle.overflowY,
            composerBottom: composer.getBoundingClientRect().bottom,
            windowHeight: win.innerHeight,
            // The page itself must not scroll: the conversation scrolls, the page does not.
            pageScrolls: doc.documentElement.scrollHeight > win.innerHeight + 2,
            pageScrollHeight: doc.documentElement.scrollHeight,
            stopHidden: doc.getElementById('stop').hidden,
            stopExists: Boolean(doc.getElementById('stop')),
            // The history of the dialogs.
            historyOpen: history ? !history.hidden : false,
            historyItems: items.length,
            // The preview of the picture.
            previewExists: Boolean(image),
            previewFit: imageStyle ? imageStyle.objectFit : '',
            previewPosition: imageStyle ? imageStyle.objectPosition : '',
            previewWidth: plate ? Math.round(plate.getBoundingClientRect().width) : 0,
            previewHeight: plate ? Math.round(plate.getBoundingClientRect().height) : 0,
        });
    })()`;

    const answer = await command(socket, 4, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
    });
    const payload = answer?.result?.value;
    if (!payload) {
        throw new Error(`the page did not answer: ${JSON.stringify(answer).slice(0, 600)}`);
    }
    const results = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (results.error) {
        throw new Error(`the frame did not load: ${JSON.stringify(results).slice(0, 600)}`);
    }

    console.log('the log can scroll   :', results.logCanScroll, `(${results.logClientHeight} < ${results.logScrollHeight})`);
    console.log('the overflow of the log:', results.logOverflowY);
    console.log('the height of the body :', results.bodyHeight, 'of', results.windowHeight);
    console.log('the composer ends at   :', results.composerBottom, 'of', results.windowHeight);
    console.log('the page scrolls      :', results.pageScrolls, `(${results.pageScrollHeight} of ${results.windowHeight})`);
    console.log('the cards of the tools:', results.cardCount, 'the heights:', JSON.stringify(results.cardHeights));
    console.log('the button of the stop :', results.stopExists ? 'there' : 'MISSING', `(hidden: ${results.stopHidden})`);
    console.log('the history            :', results.historyOpen ? 'open' : 'closed', 'with', results.historyItems, 'dialogs');
    console.log('the preview of the picture:', results.previewExists ? 'there' : 'MISSING',
        `(fit: ${results.previewFit}, position: ${results.previewPosition}, ${results.previewWidth}×${results.previewHeight})`);

    // Every card of a tool must be taller than a line: a card that is squeezed into a
    // line is a card that lost its content.
    const squeezed = (results.cardHeights ?? []).filter((height) => height < 24);
    const ok = results.logCanScroll
        && results.logOverflowY === 'auto'
        && results.bodyHeight <= results.windowHeight + 2
        && results.composerBottom <= results.windowHeight + 2
        && results.stopExists
        // The page itself must not scroll: the conversation scrolls, the page does not.
        && results.pageScrolls === false
        && squeezed.length === 0
        // The history opens and shows the dialogs.
        && results.historyOpen === true
        && results.historyItems >= 1
        // The preview of the picture: a square, filled and centred.
        && results.previewExists === true
        && results.previewFit === 'cover'
        // `center` is computed as `50% 50%`.
        && (results.previewPosition === 'center' || results.previewPosition === '50% 50%')
        && results.previewWidth === results.previewHeight
        && results.previewWidth > 0;
    if (!ok) {
        // The page is kept: a layout that is broken must be lookable.
        await fs.mkdir(path.join(root, 'artifacts'), { recursive: true });
        await fs.writeFile(path.join(root, 'artifacts', 'panel-layout.html'), await fs.readFile(path.join(work, 'content.html'), 'utf8'), 'utf8');
        console.log('the page of the check is in artifacts/panel-layout.html');
    }
    console.log(ok ? 'ok  the layout of the panel is right' : 'FAIL: the layout is broken.');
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
    await wait(500);
    await fs.rm(work, { recursive: true, force: true }).catch(() => { /* the temp is the temp */ });
}
