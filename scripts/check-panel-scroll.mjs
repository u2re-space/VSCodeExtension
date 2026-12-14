/**
 * The check of the scroll of the panel.
 *
 * The panel is a page of a webview, and the way it scrolls is the one thing a unit test
 * cannot see. The check drives a real browser over the DevTools protocol and plays the
 * two cases that matter:
 *
 *   1. the user is at the bottom — the conversation follows the new pieces;
 *   2. the user scrolled up — the log stands still, whatever the agent sends.
 *
 * It also measures what the browser does by itself when a block **above** the viewport
 * grows (scroll anchoring), because that is the other half of «the panel scrolls down by
 * itself».
 *
 *   node scripts/check-panel-scroll.mjs [chrome]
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

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'vext-scroll-'));

const panel = await fs.readFile(path.join(root, 'dist', 'agent-panel.mjs'), 'utf8');
const css = await fs.readFile(path.join(root, 'icons', 'webview.css'), 'utf8');
const panelScript = panel.replace(
    /(var|const|let)\s+vscode\s*=\s*acquireVsCodeApi\(\)/,
    'var vscode = { postMessage: () => {} }',
);

const { agentHtml } = await import(pathToFileURL(path.join(root, 'src', 'agent', 'html.mjs')).href);
const realHtml = agentHtml({
    cssHref: 'webview.css',
    scriptHref: 'agent-panel.mjs',
    nonce: 'check',
    cspSource: 'https://vscode.local',
    theme: 'native',
});
const body = realHtml
    .slice(realHtml.indexOf('<body'), realHtml.indexOf('</body>'))
    .replace(/<script[\s\S]*?<\/script>/g, '');

await fs.writeFile(path.join(work, 'index.html'), `<!doctype html>
<html lang="en" style="width: 100%; height: 100%;">
<head><meta charset="UTF-8" /><title>the scroll of the panel</title>
<style>
    html, body { margin: 0; overflow: hidden; width: 100%; height: 100%; }
    #frame { display: block; margin: 0; overflow: hidden; position: absolute; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<iframe id="frame" src="content.html"></iframe>
</body>
</html>`, 'utf8');

await fs.writeFile(path.join(work, 'content.html'), `<!doctype html>
<html data-theme="native" lang="ru">
<head><meta charset="UTF-8" /><title>the panel</title>
<style>${css}</style>
</head>
${body}
<script>
window.__errors = [];
window.addEventListener('error', (event) => {
    window.__errors.push(String(event.message ?? event.error ?? ''));
});
</script>
<script>${panelScript}</script>
<script type="module">
window.__ready = true;
</script>
</body>
</html>`, 'utf8');

const server = http.createServer(async (request, response) => {
    const name = path.basename(String(request.url ?? '/').split('?')[0]) || 'index.html';
    try {
        const file = await fs.readFile(path.join(work, name));
        response.writeHead(200, { 'Content-Type': name.endsWith('.html') ? 'text/html' : 'text/javascript' });
        response.end(file);
    } catch {
        response.writeHead(404);
        response.end('not found');
    }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const pageUrl = `http://127.0.0.1:${server.address().port}/`;

const port = 9900 + Math.floor(Math.random() * 200);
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

/** The play itself: everything happens in the frame of the panel. */
const play = `(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const frame = document.getElementById('frame');
    const until = Date.now() + 8000;
    while (Date.now() < until) {
        if (frame.contentDocument?.getElementById('log') && frame.contentWindow?.__ready) { break; }
        await wait(50);
    }
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    const log = doc.getElementById('log');
    if (!doc || !log) { return JSON.stringify({ error: 'no log' }); }
    const post = (message) => win.postMessage(message, '*');
    const gap = () => log.scrollHeight - log.scrollTop - log.clientHeight;
    const pause = () => wait(140);

    // A long conversation: the log must scroll.
    for (let index = 0; index < 80; index += 1) {
        const row = doc.createElement('div');
        row.className = 'agent-msg';
        row.dataset.role = 'agent';
        row.textContent = 'Строка разговора ' + index + '. '.repeat(8);
        log.appendChild(row);
    }
    await pause();

    // 1. The user is at the bottom: the conversation follows.
    log.scrollTop = log.scrollHeight;
    await pause();
    post({ type: 'text', text: 'кусок ответа агента. '.repeat(12) });
    await pause();
    const follow = { gap: Math.round(gap()), scrollTop: Math.round(log.scrollTop) };

    // 2. The user scrolled up: nothing may move the log.
    log.scrollTop = Math.round(log.scrollHeight * 0.25);
    await pause();
    const before = log.scrollTop;
    // The element the user is looking at, and where it is.
    const top = log.getBoundingClientRect().top;
    const seen = Array.from(log.children).find((node) => node.getBoundingClientRect().bottom > top + 4);
    const seenIndex = Array.from(log.children).indexOf(seen);
    const seenOffset = Math.round(seen.getBoundingClientRect().top - top);
    post({ type: 'text', text: 'ещё кусок ответа. '.repeat(12) });
    await pause();
    post({ type: 'tool', phase: 'start', callId: 'c1', name: 'read_file', label: 'чтение', kind: 'read' });
    await pause();
    post({ type: 'log', level: 'info', text: 'строка журнала' });
    await pause();
    const after = log.scrollTop;
    const seenAfter = Array.from(log.children)[seenIndex];
    const stay = {
        moved: Math.round(after - before),
        seenMoved: seenAfter ? Math.round((seenAfter.getBoundingClientRect().top - top) - seenOffset) : null,
    };

    // 3. A block above the viewport grows: what does the browser do by itself?
    const anchorBefore = seenAfter ? Math.round(seenAfter.getBoundingClientRect().top - top) : null;
    const above = log.children[Math.max(0, seenIndex - 3)];
    above.textContent += ' Дополнительный текст блока. '.repeat(20);
    await pause();
    const anchoring = {
        style: win.getComputedStyle(log).overflowAnchor,
        seenMoved: seenAfter ? Math.round((seenAfter.getBoundingClientRect().top - top) - anchorBefore) : null,
        scrollMoved: Math.round(log.scrollTop - after),
    };

    // 4. The user comes back to the bottom: the log follows again.
    log.scrollTop = log.scrollHeight;
    await pause();
    post({ type: 'text', text: 'снова кусок. '.repeat(10) });
    await pause();
    const back = { gap: Math.round(gap()) };

    // 5. The message of the user always jumps to the bottom.
    log.scrollTop = Math.round(log.scrollHeight * 0.2);
    await pause();
    post({ type: 'user', text: 'мой вопрос' });
    await pause();
    const own = { gap: Math.round(gap()) };

    // 6. The history keeps its place when the list is rebuilt.
    doc.getElementById('history')?.click();
    await pause();
    const dialogs = [];
    for (let index = 0; index < 40; index += 1) {
        dialogs.push({ id: 'd' + index, title: 'Диалог ' + index, at: '2026-12-05T09:14:00.000Z', parts: [] });
    }
    post({ type: 'dialogs', dialogs });
    await pause();
    const list = doc.getElementById('history-list');
    const panel = doc.getElementById('history-panel');
    panel.scrollTop = Math.round(panel.scrollHeight * 0.5);
    await pause();
    const historyBefore = panel.scrollTop;
    post({ type: 'dialogs', dialogs });
    await pause();
    const history = {
        panelHidden: panel?.hidden ?? null,
        scrollHeight: Math.round(panel.scrollHeight),
        clientHeight: Math.round(panel.clientHeight),
        canScroll: panel.scrollHeight > panel.clientHeight,
        moved: Math.round(panel.scrollTop - historyBefore),
    };

    return JSON.stringify({
        errors: win.__errors ?? [],
        follow,
        stay,
        anchoring,
        back,
        own,
        history,
        scrollRestoration: win.history.scrollRestoration,
    });
})()`;

let socket = null;
let failed = false;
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

    const answer = await command(socket, 4, 'Runtime.evaluate', {
        expression: play,
        awaitPromise: true,
        returnByValue: true,
    });
    const report = JSON.parse(answer?.result?.value ?? '{}');
    if (report.error) {
        console.log('the check could not run:', report.error);
        failed = true;
    } else {
        console.log('the errors of the page   :', report.errors.length ? report.errors : 'none');
        console.log('at the bottom, it follows:', report.follow.gap === 0 ? 'yes' : `NO (gap ${report.follow.gap})`);
        console.log('scrolled up, it stands   :', report.stay.moved === 0 ? 'yes' : `NO (moved ${report.stay.moved})`);
        console.log('the seen block moved     :', report.stay.seenMoved === 0 ? 'no' : `${report.stay.seenMoved} px`);
        console.log('a block above grows      :', `anchoring ${report.anchoring.style}, the seen block moved ${report.anchoring.seenMoved} px, the scroll moved ${report.anchoring.scrollMoved} px`);
        console.log('back at the bottom       :', report.back.gap === 0 ? 'follows again' : `NO (gap ${report.back.gap})`);
        console.log('the own message          :', report.own.gap === 0 ? 'jumps to the bottom' : `NO (gap ${report.own.gap})`);
        console.log('the history list         :', report.history.canScroll ? (report.history.moved === 0 ? 'keeps its place' : `NO (moved ${report.history.moved})`) : 'does not scroll');
        console.log('scrollRestoration        :', report.scrollRestoration);
        const wrong = report.errors.length
            || report.follow.gap !== 0
            || report.stay.moved !== 0
            || report.back.gap !== 0
            || report.own.gap !== 0
            || (report.history.canScroll && report.history.moved !== 0);
        if (wrong) {
            console.log('NO  the scroll of the panel is not right');
            failed = true;
        } else {
            console.log('ok  the scroll of the panel is right');
        }
    }
} catch (error) {
    console.log('the check failed:', error?.message ?? error);
    failed = true;
} finally {
    try { socket?.close(); } catch { /* the socket is already gone */ }
    chrome.kill();
    server.close();
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
}

process.exit(failed ? 1 : 0);
