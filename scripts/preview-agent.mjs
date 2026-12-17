/**
 * The preview of the agent panel.
 *
 * The harness renders the panel of the extension with the data of a run: the words of the
 * agent, the cards of the tools, the question of the rights. It is the way to look at
 * the panel without the editor and without the server — the UI of the panel is the one
 * thing of the extension that a unit test cannot see.
 *
 *   node scripts/preview-agent.mjs [theme]   # theme: native | light | dark | oled
 *
 * The page it writes lives in `artifacts/`. Open it in a browser, or take a picture of
 * it with a headless Chrome:
 *
 *   chrome --headless --screenshot=panel.png --window-size=760,900 \
 *       "file:///.../artifacts/preview-agent-native.html"
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const theme = process.argv[2] || 'native';

const { agentHtml } = await import(pathToFileURL(path.join(root, 'src', 'agent', 'html.mjs')).href);
const css = await fs.readFile(path.join(root, 'icons', 'webview.css'), 'utf8');
// The script of the panel is a **bundle**: it lives in `icons/` and imports the helpers
// of `src/`. The preview takes the same bundle the extension ships.
const panel = await fs.readFile(path.join(root, 'dist', 'agent-panel.mjs'), 'utf8');

/**
 * The colors of the theme of the editor. The panel reads them from the variables
 * `--vscode-*` of the workbench — the preview gives it the colors of one theme.
 */
const THEMES = {
    dark: {
        'editor.background': '#1f1f1f',
        'sideBar.background': '#181818',
        'foreground': '#cccccc',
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
        'focusBorder': '#0078d4',
        'input.background': '#313131',
        'input.foreground': '#cccccc',
        'list.hoverBackground': '#2a2d2e',
        'widget.shadow': '#000000',
        'font.family': '"Segoe UI", system-ui, sans-serif',
        'font.size': '13px',
    },
    light: {
        'editor.background': '#ffffff',
        'sideBar.background': '#f8f8f8',
        'foreground': '#3b3b3b',
        'panel.border': '#e5e5e5',
        'widget.border': '#e5e5e5',
        'button.secondaryBackground': '#e5e5e5',
        'button.background': '#005fb8',
        'button.foreground': '#ffffff',
        'button.secondaryHoverBackground': '#cccccc',
        'textLink.foreground': '#005fb8',
        'editorWarning.foreground': '#bf8803',
        'editorError.foreground': '#e51400',
        'testing.iconPassed': '#388a34',
        'focusBorder': '#005fb8',
        'input.background': '#ffffff',
        'input.foreground': '#3b3b3b',
        'list.hoverBackground': '#f0f0f0',
        'widget.shadow': '#000000',
        'font.family': '"Segoe UI", system-ui, sans-serif',
        'font.size': '13px',
    },
};

const palette = THEMES[theme] || THEMES.dark;
const variables = Object.entries(palette)
    .map(([name, value]) => `--vscode-${name}: ${value};`)
    .join('\n    ');

/** The answer of the agent: markdown, so the panel shows the elements of it. */
const MARKDOWN = [
    { type: 'text', text: '## Готово\n\nЯ нашёл причину и починил её. Вот что было не так:\n\n' },
    { type: 'text', text: '1. Сервер отвечает кадром `unknown_type` на `tools.register`.\n2. Расширение отправляло имя в `hello` не так, как ждёт 0.3.0.\n\n' },
    { type: 'text', text: '### Что сделано\n\n- добавлен канонический список инструментов\n- добавлены события `tool.call.*`\n- окно дополнения считает сам сервер\n\n' },
    { type: 'text', text: '```js\nconst ready = await bus.connect(next);\n```\n\n' },
    { type: 'text', text: '> Проверено на живом сервере: команда ушла в терминал редактора.\n\n' },
    { type: 'textDone', text: '' },
];

/** The difference of a change of a file, as the host sends it: the short view. */
const DIFF = {
    type: 'diff',
    id: 'diff-1',
    path: 'src/agent/protocol.mjs',
    op: 'edit',
    added: 2,
    removed: 2,
    more: 0,
    rows: [
        {
            kind: 'del',
            oldNo: 118,
            newNo: null,
            text: "export const PROTOCOL_VERSION = '0.3';",
            parts: [
                { kind: 'same', text: "export const PROTOCOL_VERSION = '" },
                { kind: 'del', text: '0.3' },
                { kind: 'same', text: "';" },
            ],
        },
        {
            kind: 'add',
            oldNo: null,
            newNo: 118,
            text: "export const PROTOCOL_VERSION = '0.4';",
            parts: [
                { kind: 'same', text: "export const PROTOCOL_VERSION = '" },
                { kind: 'add', text: '0.4' },
                { kind: 'same', text: "';" },
            ],
        },
        { kind: 'del', oldNo: 247, newNo: null, text: '    return null;' },
        { kind: 'add', oldNo: null, newNo: 248, text: "    return { type: 'tool.call.done' };" },
    ],
};

/** The whole patch of the difference: the panel asks for it when the button is pressed. */
const DIFF_FULL = [
    { kind: 'ctx', oldNo: 116, newNo: 116, text: '/** The version of the protocol. */' },
    { kind: 'ctx', oldNo: 117, newNo: 117, text: '' },
    ...DIFF.rows.slice(0, 2),
    { kind: 'gap', count: 126 },
    { kind: 'ctx', oldNo: 246, newNo: 247, text: '    if (!event) {' },
    ...DIFF.rows.slice(2),
    { kind: 'ctx', oldNo: 248, newNo: 249, text: '}' },
];

/** The run that the preview shows. */
const RUN = [
    { type: 'status', state: 'ready', detail: 'ws://127.0.0.1:8765' },
    { type: 'user', text: 'Почини тесты в пакете u2ai-server и объясни, что было не так.' },
    {
        type: 'plan',
        plan: {
            order: 'graph',
            activeId: 'verify',
            explanation: 'сначала правка, проверка идёт после неё',
            steps: [
                { id: 'read', title: 'Найти причину в протоколе', status: 'done', note: 'tools.register' },
                { id: 'fix', title: 'Починить обработку кадров', status: 'done', note: 'protocol.mjs' },
                { id: 'verify', title: 'Прогнать тесты и проверить панель', status: 'in_progress' },
                { id: 'report', title: 'Отчёт о работе', status: 'pending' },
            ],
        },
    },
    { type: 'reasoning', phase: 'start', text: '' },
    { type: 'reasoning', phase: 'delta', text: 'Сначала смотрю, что отвечает сервер на `tools.register`.\n\n' },
    { type: 'reasoning', phase: 'delta', text: '- кадр приходит с именем `tools.register`;\n- клиент шлёт имя в `hello` не так, как ждёт 0.3.0.' },
    { type: 'reasoningDone', text: 'Сначала смотрю, что отвечает сервер на `tools.register`.\n\n- кадр приходит с именем `tools.register`;\n- клиент шлёт имя в `hello` не так, как ждёт 0.3.0.' },
    { type: 'tool', phase: 'start', callId: 'c1', name: 'search_files', kind: 'read', label: 'поиск' },
    {
        type: 'tool',
        phase: 'args',
        callId: 'c1',
        name: 'search_files',
        kind: 'read',
        label: 'поиск',
        args: 'query: "test("\npath: "test"',
    },
    { type: 'tool', phase: 'done', callId: 'c1', name: 'search_files', kind: 'read', label: 'поиск', ok: true, summary: '12 совпадений', changes: [] },
    { type: 'tool', phase: 'start', callId: 'c2', name: 'read_file', kind: 'read', label: 'чтение файла' },
    { type: 'tool', phase: 'args', callId: 'c2', name: 'read_file', kind: 'read', label: 'чтение файла', args: 'path: test/protocol.test.js' },
    { type: 'tool', phase: 'done', callId: 'c2', name: 'read_file', kind: 'read', label: 'чтение файла', ok: true, summary: 'прочитал test/protocol.test.js', changes: [] },
    { type: 'text', text: 'Нашёл причину: сервер отвечает кадром `unknown_type` на `tools.register`.\n\n' },
    { type: 'text', text: 'Правлю обработку протокола — расширение должно отправлять имя клиента в `hello`.' },
    { type: 'tool', phase: 'start', callId: 'c3', name: 'write_file', kind: 'write', label: 'запись файла' },
    { type: 'tool', phase: 'args', callId: 'c3', name: 'write_file', kind: 'write', label: 'запись файла', args: 'path: src/agent/protocol.mjs\ncontent: "(247 строк)"' },
    { type: 'tool', phase: 'done', callId: 'c3', name: 'write_file', kind: 'write', label: 'запись файла', ok: true, summary: '~ src/agent/protocol.mjs', changes: [{ op: 'edit', path: 'src/agent/protocol.mjs' }] },
    // The file was changed: the panel shows what was added and what was removed.
    DIFF,
    { type: 'tool', phase: 'start', callId: 'c4', name: 'run_command', kind: 'exec', label: 'команда' },
    { type: 'tool', phase: 'args', callId: 'c4', name: 'run_command', kind: 'exec', label: 'команда', args: 'command: npm test\ncwd: submodules/u2ai-server' },
    {
        type: 'approval',
        requestId: 'q1',
        name: 'run_command',
        category: 'exec',
        preview: 'npm test',
    },
    { type: 'log', level: 'info', text: '↑ 12480 · ↓ 312' },
    ...MARKDOWN,
];


/** The list of the models of the house, as the server publishes it. */
const MODELS = {
    type: 'models',
    agent: [
        { id: 'group:small', label: 'группа: small', title: 'The group of the house: the server picks the member of it', group: true },
        { id: 'family:gemini', label: 'семейство: gemini', title: 'The family of the house: the server picks the member of it', group: true },
        { id: 'family:deepseek', label: 'семейство: deepseek', title: 'The family of the house: the server picks the member of it', group: true },
        { id: 'minimax/minimax-m3.1-flash', label: 'minimax-m3.1-flash', title: 'minimax/minimax-m3.1-flash', group: false },
        { id: 'openai/gpt-6-luna', label: 'gpt-6-luna', title: 'openai/gpt-6-luna', group: false },
        { id: 'anthropic/claude-haiku-5.5', label: 'claude-haiku-5.5', title: 'anthropic/claude-haiku-5.5', group: false },
        { id: 'google/gemini-3.8-flash', label: 'gemini-3.8-flash', title: 'google/gemini-3.8-flash', group: false },
        { id: 'z-ai/glm-5.3-flashx', label: 'glm-5.3-flashx', title: 'z-ai/glm-5.3-flashx', group: false },
        { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'deepseek-v4.1-flash-1214', title: 'deepseek/deepseek-v4.1-flash-1214', group: false },
        { id: 'deepseek/deepseek-v4.1-flash', label: 'deepseek-v4.1-flash', title: 'deepseek/deepseek-v4.1-flash', group: false },
    ],
    completion: [
        { id: 'group:small', label: 'группа: small', title: 'The group of the house', group: true },
        { id: 'deepseek/deepseek-v4.1-flash', label: 'deepseek-v4.1-flash', title: 'deepseek/deepseek-v4.1-flash', group: false },
        { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'deepseek-v4.1-flash-1214', title: 'deepseek/deepseek-v4.1-flash-1214', group: false },
        { id: 'minimax/minimax-m3.1-flash', label: 'minimax-m3.1-flash', title: 'minimax/minimax-m3.1-flash', group: false },
    ],
    selected: { agent: '', completion: 'deepseek/deepseek-v4.1-flash' },
};

/** The attachments of the question: the files the user attached. */
const ATTACHED = {
    type: 'attached',
    attachments: [
        {
            name: 'screenshot.png',
            mime: 'image/png',
            kind: 'image',
            data: 'iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAYAAADSm7GJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAH6SURBVHhe7dHBbQMxDETRlJOaUonLSTnpKoEOCxvfNuxAJEXNzuFd9rLi/I/Pr+9f0/XBD6bFgcU5sDgHFufA4hxYnAOLc2BxDizOgcU5sDgHFufA4hxYnAOLkwl8+bmE4z92tGVghqjEt3S3TWAO3QHf2FHrwBy0M769i5aBOd5OeMtqrQJzrJ3xtlVaBOY4SnhrtaWBOYYy3l5lWWAOcAbcoMKSwDz8TLhFttLAPPbMuE2WssA80GoiO/BC3ChDSWAeZlfcKlp6YB5k97hZpNTAPMSe43ZRHLgJbhclLTAPsNe4YQQHboQbRkgJzIfb+7jlLAduhlvOcuBmuOUsB26GW85y4Ga45azwwHyw/Q/3nBUeeOCj7X3ccpYDN8MtZzlwM9xylgM3wy1nOXAz3HJWSuCBD7fXuGEEB26EG0ZICzzwAHuO20Vx4Ca4XZTUwAMPsXvcLFJ64IEH2RW3ilYSeOBhlh93cOCFuFGGssADDzwzbpOlNPCBx54Jt8i2JPDAw8+AG1RYFnjgAMp4e5WlgQ8cQwlvrdYi8IHj7Iy3rdIq8IFj7YS3rNYy8IHjdca3d9E68C0O2gHf2NE2gW9x6Ep8S3dbBn6EISLwHzuSCWyPObA4BxbnwOIcWJwDi3NgcQ4szoHFObA4BxbnwOIcWJwDi3NgcX/DE/n79vio2wAAAABJRU5ErkJggg==',
        },
        { name: 'notes.md', mime: 'text/plain', kind: 'text', data: '' },
        { name: 'archive.bin', mime: 'application/octet-stream', kind: 'file', data: '' },
    ],
    refused: [],
};

/** The dialogs of the past: the history of the panel. */
const DIALOGS = {
    type: 'dialogs',
    dialogs: [
        { id: 'd1', title: 'Почини тесты в пакете u2ai-server', at: '2026-12-05T09:14:00.000Z', parts: [] },
        { id: 'd2', title: 'Добавь выбор модели в панель', at: '2026-12-04T18:22:00.000Z', parts: [] },
        { id: 'd3', title: 'Разберись со скроллом панели', at: '2026-12-04T15:03:00.000Z', parts: [] },
    ],
};

/**
 * The drop and the paste of the panel.
 *
 * The check drives the panel itself: it drops a file into it, pastes a picture into it,
 * and reads the chips of the attachments. It is the proof that the panel takes the
 * files of a drop and of a paste.
 */
const DROP_PASTE = `
window.__drop = async () => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: transfer });
    document.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return Array.from(document.querySelectorAll('.agent-attachment-name')).map((node) => node.textContent);
};

window.__paste = async () => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], '', { type: 'image/png' }));
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: transfer });
    document.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return Array.from(document.querySelectorAll('.agent-attachment-name')).map((node) => node.textContent);
};

window.__pasteUrl = async () => {
    const transfer = new DataTransfer();
    transfer.setData('text/plain', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: transfer });
    document.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return Array.from(document.querySelectorAll('.agent-attachment-name')).map((node) => node.textContent);
};
`;

const driver = `
window.__drive = (message) => {
    if (message.type === 'diffFull') {
        // The panel asks for the whole patch of a difference: the preview answers as the host does.
        window.postMessage({ type: 'diffFull', id: message.id, rows: ${JSON.stringify(DIFF_FULL)}, coarse: false, truncated: false }, '*');
        return;
    }
    if (message.type !== 'ready') { return; }
    // The list of the models comes first: the panel shows it before the run.
    window.postMessage(${JSON.stringify(MODELS)}, '*');
    window.postMessage(${JSON.stringify(DIALOGS)}, '*');
    window.postMessage(${JSON.stringify(ATTACHED)}, '*');
    // The history is open, so the preview of it is on the picture.
    setTimeout(() => document.getElementById('history')?.click(), 20);
    const run = ${JSON.stringify(RUN)};
    let index = 0;
    const tick = () => {
        if (index >= run.length) { return; }
        const step = run[index++];
        window.postMessage(step, '*');
        setTimeout(tick, 40);
    };
    setTimeout(tick, 60);
};
`;

const html = agentHtml({
    cssHref: 'webview.css',
    scriptHref: 'agent.mjs',
    nonce: 'preview',
    cspSource: 'https://vscode.local',
    theme,
});

// The preview is a plain page: the styles and the script of the panel are inlined, and
// the colors of the theme of the editor are given as the variables of the workbench.
// The script of the panel takes the API of the editor from `acquireVsCodeApi()`. The
// preview gives it a stub: the messages go to the driver of the run.
const panelScript = panel.replace(
    /(var|const|let)\s+vscode\s*=\s*acquireVsCodeApi\(\)/,
    'var vscode = { postMessage: (message) => window.__drive(message) }',
);

const page = `<!doctype html>
<html data-theme="${theme}" lang="ru">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Панель агента — ${theme}</title>
<style>
    :root {
    ${variables}
    }
    ${css}
</style>
</head>
<body class="agent-body" data-theme="${theme}">
${html.slice(html.indexOf('<span class="ph-sprite"'), html.indexOf('<script nonce="preview" type="module"'))}
<script>
${driver}
${panelScript}
</script>
</body>
</html>`;

await fs.mkdir(path.join(root, 'artifacts'), { recursive: true });
const out = path.join(root, 'artifacts', `preview-agent-${theme}.html`);
await fs.writeFile(out, page, 'utf8');
console.log(`written: ${out}`);
