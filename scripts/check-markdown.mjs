/**
 * The check of the markdown of the panel.
 *
 * The answer of the agent is a document: the headings, the lists, the tables and the
 * code are the way it thinks. The check renders such an answer in the real panel, in a
 * real browser, and reads the elements of it.
 *
 * It also reads the **safety** of the page: the text of the model is not trusted, so a
 * script and a `javascript:` link must not survive the rendering.
 *
 *   node scripts/check-markdown.mjs [chrome]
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

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'vext-md-'));

const panel = await fs.readFile(path.join(root, 'dist', 'agent-panel.mjs'), 'utf8');
const css = await fs.readFile(path.join(root, 'icons', 'webview.css'), 'utf8');
const panelScript = panel.replace(
    /(var|const|let)\s+vscode\s*=\s*acquireVsCodeApi\(\)/,
    'var vscode = { postMessage: () => {} }',
);

// The answer of the agent: markdown, and the things that must not survive it.
const ANSWER = [
    '# Заголовок',
    '',
    'Обычный текст с **жирным** и `кодом`.',
    '',
    '- пункт один',
    '- пункт два',
    '',
    '1. первый',
    '2. второй',
    '',
    '> цитата',
    '',
    '```js',
    'const a = 1; // the number',
    'const s = "the string";',
    '```',
    '',
    '```css',
    '.clock { color: red; }',
    '```',
    '',
    '| колонка | другая |',
    '| --- | --- |',
    '| ячейка | значение |',
    '',
    '[ссылка](https://example.test)',
].join('\n');

const EVIL = [
    '<script>window.__pwned = true;<\\/script>',
    '',
    '<img src="x" onerror="window.__pwned = true">',
    '',
    '[плохая](javascript:window.__pwned=true)',
].join('\n');

await fs.writeFile(path.join(work, 'index.html'), `<!doctype html>
<html data-theme="native" lang="ru">
<head><meta charset="UTF-8" /><title>the markdown</title>
<style>${css}</style>
</head>
<body class="agent-body" data-theme="native">
<div class="agent-shell manager-root">
  <header class="agent-header">
    <span class="agent-dot" id="dot" data-state="idle"></span>
    <div class="agent-title"><span class="agent-title-text">Агент</span><span class="agent-state" id="status"></span></div>
    <div class="agent-actions">
      <button id="reconnect" type="button"></button>
      <button id="stop" type="button"></button>
      <button id="cancel" type="button"></button>
    </div>
  </header>
  <div id="log" class="agent-log" role="log"></div>
  <div id="alerts" class="agent-alerts"></div>
  <form id="composer" class="agent-composer">
    <div class="agent-modes"></div>
    <div id="attachments" class="agent-attachments" hidden></div>
    <div class="agent-composer-row">
      <textarea id="prompt" rows="1"></textarea>
      <button class="agent-tool-btn" id="attach" type="button"></button>
      <button class="agent-send" id="send" type="submit"></button>
    </div>
    <div class="agent-models">
      <select id="modelAgent" class="agent-select"></select>
      <select id="modelCompletion" class="agent-select"></select>
    </div>
  </form>
</div>
<script>${panelScript}</script>
<script type="module">
// The answer of the agent, as the panel gets it: the pieces, and then the end.
const answer = ${JSON.stringify(ANSWER)};
const evil = ${JSON.stringify(EVIL)};
const post = (message) => window.postMessage(message, '*');
setTimeout(() => {
    // The pieces of the answer.
    for (const piece of answer.split(/(?<=\\n)/)) {
        post({ type: 'text', text: piece });
    }
    post({ type: 'textDone', text: answer });
    // The thinking of the model: it is shown as the markdown of it.
    post({ type: 'reasoning', phase: 'start', text: 'План: **посмотреть** код.\\n\\n\`\`\`js\\nconst a = 1;\\n\`\`\`' });
    post({ type: 'reasoning', phase: 'delta', text: '\\nЕщё одна строка.' });
    post({ type: 'reasoningDone', text: 'План: **посмотреть** код.' });
    // And the answer that must not survive.
    post({ type: 'text', text: evil });
    post({ type: 'textDone', text: evil });
    window.__ready = true;
}, 50);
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
const pageUrl = `http://127.0.0.1:${server.address().port}/`;

const port = 9933 + Math.floor(Math.random() * 200);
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
    await wait(2500);

    const expression = `(() => {
        const log = document.getElementById('log');
        const first = log.querySelector('.agent-msg');
        return JSON.stringify({
            headings: log.querySelectorAll('h1, h2, h3').length,
            lists: log.querySelectorAll('ul, ol').length,
            listItems: log.querySelectorAll('li').length,
            quotes: log.querySelectorAll('blockquote').length,
            codeBlocks: log.querySelectorAll('pre').length,
            // The highlighting of the code: the words of the language have the classes of
            // the highlighter, and the colours of them are the colours of the theme.
            highlighted: log.querySelectorAll('pre code .hljs-keyword, pre code .hljs-string, pre code .hljs-title').length,
            highlightedBlocks: Array.from(log.querySelectorAll('pre code')).filter((code) => code.querySelector('.hljs-keyword, .hljs-string, .hljs-title, .hljs-attribute, .hljs-selector-tag')).length,
            keywordColour: (() => {
                const node = log.querySelector('pre code .hljs-keyword');
                return node ? getComputedStyle(node).color : '';
            })(),
            stringColour: (() => {
                const node = log.querySelector('pre code .hljs-string');
                return node ? getComputedStyle(node).color : '';
            })(),
            inlineCode: log.querySelectorAll('code').length,
            tables: log.querySelectorAll('table').length,
            links: log.querySelectorAll('a').length,
            strong: log.querySelectorAll('strong').length,
            // The thinking of the model: the block of it, the markdown of it and the
            // colours of the code in it.
            reasoningBlocks: log.querySelectorAll('.agent-reasoning').length,
            reasoningMarkdown: log.querySelectorAll('.agent-reasoning-body strong, .agent-reasoning-body h1, .agent-reasoning-body li').length,
            reasoningCode: log.querySelectorAll('.agent-reasoning-body pre code .hljs-keyword').length,
            reasoningCodeColour: (() => {
                const node = log.querySelector('.agent-reasoning-body pre code .hljs-keyword');
                return node ? getComputedStyle(node).color : '';
            })(),
            // The safety of the page.
            pwned: Boolean(window.__pwned),
            scripts: log.querySelectorAll('script').length,
            evilLinks: Array.from(log.querySelectorAll('a')).filter((a) => (a.getAttribute('href') || '').startsWith('javascript:')).length,
            onErrors: Array.from(log.querySelectorAll('[onerror], [onclick], [onload]')).length,
            // The text of the answer must be there.
            text: (first?.textContent || '').slice(0, 80),
        });
    })()`;

    const answer = await command(socket, 3, 'Runtime.evaluate', { expression, returnByValue: true });
    const payload = answer?.result?.value;
    if (!payload) {
        throw new Error(`the page did not answer: ${JSON.stringify(answer).slice(0, 400)}`);
    }
    const results = typeof payload === 'string' ? JSON.parse(payload) : payload;

    console.log('the headings   :', results.headings);
    console.log('the lists      :', results.lists, 'with', results.listItems, 'the points');
    console.log('the quotes     :', results.quotes);
    console.log('the code blocks:', results.codeBlocks, 'and', results.inlineCode, 'the inline ones');
    console.log('the tables     :', results.tables);
    console.log('the links      :', results.links);
    console.log('the bold       :', results.strong);
    console.log('---- the highlighting ----');
    console.log('the words of the code:', results.highlighted);
    console.log('the blocks with the colours:', results.highlightedBlocks, 'of', results.codeBlocks);
    console.log('the colour of the keyword:', results.keywordColour);
    console.log('the colour of the string:', results.stringColour);
    console.log('---- the thinking of the model ----');
    console.log('the blocks of it:', results.reasoningBlocks);
    console.log('the markdown of it:', results.reasoningMarkdown);
    console.log('the words of the code in it:', results.reasoningCode);
    console.log('the colour of the keyword in it:', results.reasoningCodeColour);
    console.log('---- the safety ----');
    console.log('the script ran :', results.pwned);
    console.log('the scripts in the log:', results.scripts);
    console.log('the javascript: links:', results.evilLinks);
    console.log('the handlers on the elements:', results.onErrors);

    const ok = results.headings >= 1
        && results.lists >= 2
        && results.listItems >= 4
        && results.quotes >= 1
        && results.codeBlocks >= 1
        && results.tables >= 1
        && results.links >= 1
        && results.strong >= 1
        // The highlighting of the code: the words of the language have their classes
        // and their colours.
        && results.highlighted >= 2
        && results.highlightedBlocks >= 2
        && Boolean(results.keywordColour)
        && Boolean(results.stringColour)
        // The thinking of the model: the block of it, the markdown of it and the code
        // in it with its colours.
        && results.reasoningBlocks >= 1
        && results.reasoningMarkdown >= 1
        && results.reasoningCode >= 1
        && Boolean(results.reasoningCodeColour)
        // The safety of the page: nothing of the model may run.
        && results.pwned === false
        && results.scripts === 0
        && results.evilLinks === 0
        && results.onErrors === 0;
    console.log(ok ? 'ok  the markdown is rendered and the page is safe' : 'FAIL: the markdown or the safety is broken.');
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
