/**
 * The check of the drop and the paste of the panel.
 *
 * The check drives the **panel itself** in a real browser: it drops a file into it,
 * pastes a picture into it, and pastes the data URL of a picture — and it reads the
 * chips of the attachments that the panel shows.
 *
 * It is the proof that the panel takes the files of a drop and of a paste. The page of
 * the panel is a page of a webview, and the drop and the paste happen there — so no unit
 * test can show it.
 *
 *   node scripts/check-panel-input.mjs [chrome]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const CHROME = process.argv[2]
    || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'vext-panel-'));

// The bundle of the panel, the styles of it, and the page of the preview.
const panel = await fs.readFile(path.join(root, 'dist', 'agent-panel.mjs'), 'utf8');
const css = await fs.readFile(path.join(root, 'icons', 'webview.css'), 'utf8');

const palette = {
    'editor.background': '#1f1f1f',
    'sideBar.background': '#181818',
    foreground: '#cccccc',
    'panel.border': '#2b2b2b',
    'widget.border': '#313131',
    'button.secondaryBackground': '#313131',
    'button.background': '#0078d4',
    'button.foreground': '#ffffff',
    'button.secondaryHoverBackground': '#3c3c3c',
    'textLink.foreground': '#4daafc',
    'editorWarning.foreground': '#cca700',
    'editorError.foreground': '#f14c4c',
    'testing.iconPassed': '#73c991',
    focusBorder: '#0078d4',
    'input.background': '#313131',
    'input.foreground': '#cccccc',
    'list.hoverBackground': '#2a2d2e',
    'widget.shadow': '#000000',
    'font.family': '"Segoe UI", system-ui, sans-serif',
    'font.size': '13px',
};
const variables = Object.entries(palette)
    .map(([name, value]) => `--vscode-${name}: ${value};`)
    .join('\n    ');

const panelScript = panel.replace(
    /(var|const|let)\s+vscode\s*=\s*acquireVsCodeApi\(\)/,
    'var vscode = { postMessage: (message) => window.__drive(message) }',
);

// The page of the panel, with the driver of the check.
await fs.writeFile(path.join(work, 'index.html'), `<!doctype html>
<html data-theme="native" lang="ru">
<head><meta charset="UTF-8" /><title>the panel</title>
<style>
    :root {
    ${variables}
    }
    ${css}
</style>
</head>
<body class="agent-body" data-theme="native">
<div class="agent-shell manager-root">
  <header class="agent-header">
    <span class="agent-dot" id="dot" data-state="idle"></span>
    <div class="agent-title"><span class="agent-title-text">Агент</span><span class="agent-state" id="status"></span></div>
    <div class="agent-actions">
      <button id="reconnect" type="button"></button>
      <button id="stop" type="button" hidden></button>
      <button id="cancel" type="button"></button>
    </div>
  </header>
  <div id="log" class="agent-log"></div>
  <div id="alerts" class="agent-alerts" role="alert" aria-live="assertive"></div>
  <form id="composer" class="agent-composer">
    <div class="agent-modes"></div>
    <div id="attachments" class="agent-attachments" hidden></div>
    <div class="agent-composer-row">
      <label class="agent-sr" for="prompt">Задача</label>
      <textarea id="prompt" rows="1" placeholder="Опишите задачу…"></textarea>
      <button class="agent-tool-btn" id="attach" type="button"></button>
      <button class="agent-send" id="send" type="submit"></button>
    </div>
    <div class="agent-models">
      <select id="modelAgent" class="agent-select"></select>
      <select id="modelCompletion" class="agent-select"></select>
    </div>
  </form>
</div>
<script>
window.__drive = (message) => { if (message.type === 'ready') { window.__ready = true; } };
</script>
<script>
${panelScript}
</script>
<script>
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const names = () => Array.from(document.querySelectorAll('.agent-attachment-name')).map((node) => node.textContent);

window.__drop = async () => {
    const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: transfer });
    document.dispatchEvent(event);
    await wait(300);
    return names();
};

window.__paste = async () => {
    const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], '', { type: 'image/png' }));
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: transfer });
    document.dispatchEvent(event);
    await wait(300);
    return names();
};

window.__pasteUrl = async () => {
    const transfer = new DataTransfer();
    transfer.setData('text/plain', 'data:image/png;base64,' + PNG);
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: transfer });
    document.dispatchEvent(event);
    await wait(300);
    return names();
};

window.__ready = true;
</script>
</body>
</html>`, 'utf8');

const server = http.createServer(async (request, response) => {
    try {
        const body = await fs.readFile(path.join(work, 'index.html'));
        response.writeHead(200, { 'Content-Type': 'text/html' });
        response.end(body);
    } catch {
        response.writeHead(404);
        response.end('not found');
    }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const httpPort = server.address().port;
const pageUrl = `http://127.0.0.1:${httpPort}/`;

const port = 9533 + Math.floor(Math.random() * 200);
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
    await command(socket, 2, 'Page.navigate', { url: pageUrl });
    await wait(2000);

    const expression = `(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const until = Date.now() + 8000;
        while (!window.__ready && Date.now() < until) { await wait(50); }
        const dropped = await window.__drop();
        const pasted = await window.__paste();
        const url = await window.__pasteUrl();
        return JSON.stringify({ dropped, pasted, url });
    })()`;

    const answer = await command(socket, 3, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
    });

    const payload = answer?.result?.value;
    if (!payload) {
        throw new Error(`the panel did not answer: ${JSON.stringify(answer).slice(0, 400)}`);
    }
    const results = typeof payload === 'string' ? JSON.parse(payload) : payload;

    console.log('the drop of a file :', JSON.stringify(results.dropped));
    console.log('the paste of a picture:', JSON.stringify(results.pasted));
    console.log('the paste of a data URL:', JSON.stringify(results.url));

    const ok = results.dropped?.includes('dropped.png')
        && results.pasted?.includes('вставленная картинка')
        && results.url?.includes('вставленная картинка');
    console.log(ok ? 'ok  the panel takes the drop and the paste' : 'FAIL: the panel did not take them.');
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
