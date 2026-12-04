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
<script>${panelScript}</script>
<script>
// A long conversation: the log must scroll, and the composer must stay where it is.
const log = document.getElementById('log');
for (let index = 0; index < 60; index += 1) {
    const row = document.createElement('div');
    row.className = 'agent-msg';
    row.dataset.role = 'agent';
    row.textContent = 'Строка разговора ' + index + '. '.repeat(6);
    log.appendChild(row);
}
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
    for (let attempt = 0; attempt < 40; attempt += 1) {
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
        const body = doc.body;
        const composer = doc.getElementById('composer');
        const header = doc.querySelector('.agent-header');
        const style = win.getComputedStyle(log);
        const bodyStyle = win.getComputedStyle(body);
        return JSON.stringify({
            logOverflowY: style.overflowY,
            logOverflowX: style.overflowX,
            logClientHeight: log.clientHeight,
            logScrollHeight: log.scrollHeight,
            logCanScroll: log.scrollHeight > log.clientHeight,
            bodyHeight: body.getBoundingClientRect().height,
            bodyScrollHeight: body.scrollHeight,
            bodyOverflowY: bodyStyle.overflowY,
            bodyOverflowX: bodyStyle.overflowX,
            bodyMinHeight: bodyStyle.minHeight,
            bodyBlockSize: bodyStyle.blockSize,
            htmlHeight: win.getComputedStyle(doc.documentElement).height,
            htmlMinHeight: win.getComputedStyle(doc.documentElement).minHeight,
            shellHeight: doc.querySelector('.agent-shell').getBoundingClientRect().height,
            shellFlex: win.getComputedStyle(doc.querySelector('.agent-shell')).flex,
            logFlex: style.flex,
            composerBottom: composer.getBoundingClientRect().bottom,
            headerBottom: header.getBoundingClientRect().bottom,
            windowHeight: win.innerHeight,
            // The page itself must not scroll: the conversation scrolls, the page does not.
            pageScrolls: doc.documentElement.scrollHeight > win.innerHeight + 2,
            pageScrollHeight: doc.documentElement.scrollHeight,
            stopHidden: doc.getElementById('stop').hidden,
            stopExists: Boolean(doc.getElementById('stop')),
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
    console.log('the overflow of the log:', results.logOverflowY, '/', results.logOverflowX);
    console.log('the height of the body :', results.bodyHeight, 'of', results.windowHeight, `(block-size: ${results.bodyBlockSize})`);
    console.log('the height of the html :', results.htmlHeight, `(min: ${results.htmlMinHeight})`);
    console.log('the height of the shell:', results.shellHeight, `(flex: ${results.shellFlex})`);
    console.log('the composer ends at   :', results.composerBottom, 'of', results.windowHeight);
    console.log('the page scrolls      :', results.pageScrolls, `(${results.pageScrollHeight} of ${results.windowHeight})`);
    console.log('the button of the stop :', results.stopExists ? 'there' : 'MISSING', `(hidden: ${results.stopHidden})`);

    const ok = results.logCanScroll
        && results.logOverflowY === 'auto'
        && results.bodyHeight <= results.windowHeight + 2
        && results.composerBottom <= results.windowHeight + 2
        && results.stopExists
        // The page itself must not scroll: the conversation scrolls, the page does not.
        && results.pageScrolls === false;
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
