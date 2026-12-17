const vscode = acquireVsCodeApi();

import {
    filesFromClipboard,
    filesFromDataTransfer,
    textAttachments,
} from '../src/agent/inputs.mjs';
import { renderMarkdown } from '../src/agent/markdown.mjs';

const dom = {
    status: document.getElementById('status'),
    dot: document.getElementById('dot'),
    log: document.getElementById('log'),
    alerts: document.getElementById('alerts'),
    prompt: document.getElementById('prompt'),
    send: document.getElementById('send'),
    stop: document.getElementById('stop'),
    cancel: document.getElementById('cancel'),
    reconnect: document.getElementById('reconnect'),
    composer: document.getElementById('composer'),
    attach: document.getElementById('attach'),
    attachments: document.getElementById('attachments'),
    modelAgent: document.getElementById('modelAgent'),
    modelCompletion: document.getElementById('modelCompletion'),
    effort: document.getElementById('effort'),
    history: document.getElementById('history'),
    historyPanel: document.getElementById('history-panel'),
    historyList: document.getElementById('history-list'),
    historyClose: document.getElementById('history-close'),
};

/** The state of the panel: the words, the cards of the tools and the mode. */
const state = {
    mode: 'auto',
    theme: 'native',
    running: false,
    /** The cards of the tools, by the id of the call. */
    tools: new Map(),
    /** The blocks of the differences, by the id of the patch. */
    diffs: new Map(),
    /** The text of the answer of the agent, that is still coming. */
    answer: null,
    /** The thinking of the model of the turn: the block, its body and the raw text. */
    reasoning: null,
    /** The plan and the progress of the run: the block of the plan, updated in place. */
    plan: null,
    /** The attachments of the question: the files the user attached. */
    attachments: [],
    /** The models of the house: the agent and the completion. */
    models: { agent: [], completion: [] },
    /** The dialogs of the past. */
    dialogs: [],
};

const TOOL_GLYPH = {
    list_files: 'list-bullets',
    read_file: 'file',
    search_files: 'magnifying-glass',
    write_file: 'pencil-simple',
    replace_in_file: 'pencil-simple',
    replace_text: 'pencil-simple',
    delete_file: 'trash',
    copy_path: 'copy',
    run_command: 'terminal-window',
    run_script: 'terminal-window',
    write_ready: 'pencil-simple',
    ready_write: 'pencil-simple',
    web_rules: 'file',
    web_guidance: 'file',
    web_setup: 'pencil-simple',
    web_check: 'check',
    update_plan: 'list-bullets',
};

/** The words of a tool: the card of the call and the question о правах show them. */
const TOOL_LABEL = {
    list_files: 'список файлов',
    read_file: 'чтение файла',
    search_files: 'поиск',
    write_file: 'запись файла',
    replace_in_file: 'правка файла',
    replace_text: 'правка файла',
    delete_file: 'удаление файла',
    copy_path: 'копирование',
    run_command: 'команда',
    run_script: 'скрипт',
    update_plan: 'план и прогресс',
};

/** The cards of the write gate and the back requests, by the id of the call. */
const writeCards = new Map();

/**
 * The card of the write gate: the model says it is ready to write, then the server asks
 * the model for one file in a narrow request, and the result is the new state of the file
 * (or the unchanged file and the reason when it failed).
 * @param {object} payload
 * @returns {HTMLElement}
 */
const writeCard = (payload) => {
    const id = String(payload.callId ?? '');
    let card = id ? writeCards.get(id) : null;
    if (!card) {
        clearEmpty();
        card = document.createElement('div');
        card.className = 'agent-write';
        card.dataset.state = 'ready';
        const head = document.createElement('div');
        head.className = 'agent-write-head';
        const glyph = document.createElement('span');
        glyph.className = 'agent-write-glyph';
        glyph.appendChild(icon('write_ready'));
        const name = document.createElement('span');
        name.className = 'agent-write-name';
        name.textContent = 'готовность к записи';
        const summary = document.createElement('span');
        summary.className = 'agent-write-summary';
        head.append(glyph, name, summary);
        card.appendChild(head);
        const body = document.createElement('div');
        body.className = 'agent-write-body';
        card.appendChild(body);
        if (id) {
            writeCards.set(id, card);
        }
        dom.log.appendChild(card);
        scrollDown();
    }
    return card;
};

/** The write gate opened: the purpose, the size of the write and its budget. */
const writeReady = (payload) => {
    state.writes = state.writes || { gate: null };
    const card = writeCard(payload);
    card.dataset.state = 'ready';
    const summary = card.querySelector('.agent-write-summary');
    if (summary) {
        const parts = [];
        if (payload.purpose) parts.push(`«${payload.purpose}»`);
        if (payload.maxOutputTokens) parts.push(`бюджет ${payload.maxOutputTokens} токенов`);
        else if (payload.outputTokens) parts.push(`~${payload.outputTokens} токенов`);
        summary.textContent = parts.join(' · ') || 'инструменты записи открыты';
    }
    if (payload.purpose) {
        const purpose = document.createElement('div');
        purpose.className = 'agent-write-purpose';
        purpose.textContent = `Назначение записи: ${payload.purpose}`;
        card.querySelector('.agent-write-body')?.appendChild(purpose);
    }
    scrollDown();
};

/** The back request: the file and what it must contain, and the limit of the answer. */
const writeRequest = (payload) => {
    const card = writeCard(payload);
    card.dataset.state = 'request';
    const summary = card.querySelector('.agent-write-summary');
    if (summary) {
        summary.textContent = `${payload.mode === 'patch' ? 'правка' : 'запись'} ${payload.path}${payload.maxOutputTokens ? ` · до ${payload.maxOutputTokens} токенов` : ''}`;
    }
    const body = card.querySelector('.agent-write-body');
    if (!body) {
        return;
    }
    const line = document.createElement('div');
    line.className = 'agent-write-path';
    line.textContent = payload.path;
    line.title = payload.path;
    body.appendChild(line);
    if (payload.prompt) {
        const prompt = document.createElement('pre');
        prompt.className = 'agent-write-prompt';
        prompt.textContent = payload.prompt;
        body.appendChild(prompt);
    }
    scrollDown();
};

/** The result of the back request: the new state of the file, or the error. */
const writeResult = (payload) => {
    const card = writeCard(payload);
    card.dataset.state = payload.ok ? 'done' : 'failed';
    const summary = card.querySelector('.agent-write-summary');
    if (summary) {
        summary.textContent = payload.ok
            ? `${payload.path} записан · ${payload.bytes} байт${payload.edits?.length ? ` · правок ${payload.edits.length}` : ''}`
            : `не записан: ${payload.error || 'ошибка'}`;
    }
    const body = card.querySelector('.agent-write-body');
    if (!body) {
        return;
    }
    body.querySelector('.agent-write-result')?.remove();
    const result = document.createElement('div');
    result.className = 'agent-write-result';
    const status = document.createElement('div');
    status.className = 'agent-write-status';
    status.textContent = payload.ok
        ? `${payload.mode === 'patch' ? 'Правка применена' : 'Файл записан'}: ${payload.path} (${payload.bytes} байт)`
        : `Файл не записан: ${payload.error || 'ошибка'}`;
    result.appendChild(status);
    if (Array.isArray(payload.edits) && payload.edits.length) {
        const ranges = document.createElement('div');
        ranges.className = 'agent-write-ranges';
        ranges.textContent = `Заменены строки: ${payload.edits.map((edit) => `${edit.from}-${edit.to}`).join(', ')}`;
        result.appendChild(ranges);
    }
    if (payload.state) {
        const pre = document.createElement('pre');
        pre.className = 'agent-write-state';
        pre.textContent = String(payload.state);
        result.appendChild(pre);
    }
    body.appendChild(result);
    scrollDown();
};

const icon = (name) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ph-icon');
    svg.setAttribute('viewBox', '0 0 256 256');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#ph-${TOOL_GLYPH[name] || 'sparkle'}`);
    svg.appendChild(use);
    return svg;
};

/**
 * The conversation follows the bottom only while the user is there.
 *
 * Every piece of the life of a run — a line, a piece of the answer, a card of a tool —
 * used to push the log to the bottom, so a user who scrolled up to read something was
 * thrown to the end of the dialog at the next update. The position of the user is the
 * rule now: the log follows the bottom only while the user is there, and a jump happens
 * only when the user asked for it — his own message, a dialog he opened.
 */
let stick = true;

const atBottom = () => {
    const gap = dom.log.scrollHeight - dom.log.scrollTop - dom.log.clientHeight;
    return gap < 48;
};

const scrollDown = (force = false) => {
    if (!force && !stick) {
        return;
    }
    dom.log.scrollTop = dom.log.scrollHeight;
    stick = true;
};

// The place of the user is read from the scroll itself: while he is at the bottom the
// conversation follows the new pieces, and as soon as he leaves it the log stands still.
dom.log.addEventListener('scroll', () => {
    stick = atBottom();
}, { passive: true });

// The webview restores the position of the scroll it had before: a panel that was
// reopened would jump to a place the user does not remember. The panel places itself.
if ('scrollRestoration' in history) {
    history.scrollRestoration = 'manual';
}

const showEmpty = () => {
    if (dom.log.childElementCount > 0) {
        return;
    }
    const note = document.createElement('div');
    note.className = 'agent-empty';
    note.textContent = 'Начните разговор с агентом: он читает файлы, ищет по проекту и выполняет команды в терминале редактора.';
    dom.log.appendChild(note);
};

const clearEmpty = () => {
    dom.log.querySelector('.agent-empty')?.remove();
};

/** A line of the log: a warning, an error, the usage of the tokens. */
const line = (level, text) => {
    clearEmpty();
    const row = document.createElement('div');
    row.className = 'agent-line';
    row.dataset.level = level;
    row.textContent = text;
    dom.log.appendChild(row);
    scrollDown();
};

/**
 * The failure of the agent: it goes to its own region.
 *
 * The conversation is polite — the words of the agent do not interrupt the screen
 * reader. A failure is a different matter: the user must know about it at once.
 */
const alert = (text) => {
    if (!dom.alerts) {
        return;
    }
    dom.alerts.textContent = String(text ?? '');
};

/**
 * The words of the agent.
 *
 * The answer of the agent is **markdown**: the headings, the lists and the code are the
 * way it thinks. So the text of the agent goes through the markdown parser and lands in
 * the page as the elements of it.
 *
 * The words of the user stay as they are: a user writes plain text, and a message of the
 * user is a bubble of the conversation, not a document.
 */
const message = (role, text) => {
    clearEmpty();
    const row = document.createElement('div');
    row.className = 'agent-msg';
    row.dataset.role = role;
    if (role === 'agent') {
        // The markdown of the agent. The HTML of it is cleaned by the parser of the
        // panel — the text of the model is not trusted.
        row.innerHTML = renderMarkdown(text);
        // The answer comes in pieces: the markdown of a piece is not the markdown of the
        // whole. So the pieces are shown as they come, and the last one is rendered
        // again when the answer is over.
        row.dataset.raw = String(text ?? '');
    } else {
        row.textContent = text;
    }
    dom.log.appendChild(row);
    // The message of the user is the one thing he asked to see: the log jumps to it even
    // when he was reading something above.
    scrollDown(role === 'user');
    return row;
};

/**
 * The answer of the agent, in pieces.
 *
 * The text comes in pieces and the markdown of a piece is not the markdown of the whole:
 * a list that is cut in the middle is not a list. So the pieces are shown as they come —
 * as the text — and when the answer is over the whole thing is rendered once.
 */
const answerText = (text) => {
    clearEmpty();
    if (!state.answer) {
        state.answer = document.createElement('div');
        state.answer.className = 'agent-msg';
        state.answer.dataset.role = 'agent';
        state.answer.dataset.raw = '';
        dom.log.appendChild(state.answer);
    }
    state.answer.dataset.raw = String(state.answer.dataset.raw ?? '') + String(text ?? '');
    state.answer.textContent = state.answer.dataset.raw;
    scrollDown();
};

/** The answer of the agent is over: the whole of it is rendered as markdown. */
const answerDone = () => {
    if (!state.answer) {
        return;
    }
    const raw = String(state.answer.dataset.raw ?? '');
    state.answer.innerHTML = renderMarkdown(raw);
    scrollDown();
};

/**
 * The thinking of the model.
 *
 * The thinking comes in pieces, and the pieces are shown **as markdown while they come**:
 * a list that is cut in the middle is not a list, so the whole text is rendered again —
 * but not more often than the browser draws. A newline of the thinking is a newline of
 * the page (`breaks` of the parser).
 *
 * The block is **open**: the user wants to see the thinking while it comes, and a long one
 * is folded by hand. Every turn has its own block — the thinking of the turn before must
 * not grow into the thinking of this one.
 *
 * @param {string} text the piece of the thinking
 * @param {string} phase `start` or `delta`
 * @returns {void}
 */
const reasoningText = (text, phase) => {
    clearEmpty();
    if (phase === 'start' || !state.reasoning) {
        const box = document.createElement('details');
        box.className = 'agent-reasoning';
        box.open = true;
        const summary = document.createElement('summary');
        summary.className = 'agent-reasoning-head';
        summary.textContent = 'Рассуждение модели';
        const body = document.createElement('div');
        body.className = 'agent-reasoning-body';
        box.append(summary, body);
        dom.log.appendChild(box);
        state.reasoning = { box, body, raw: '', done: false, frame: 0 };
    }
    state.reasoning.raw += String(text ?? '');
    const block = state.reasoning;
    if (!block.frame) {
        const draw = () => {
            block.frame = 0;
            block.body.innerHTML = renderMarkdown(block.raw);
            scrollDown();
        };
        block.frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(draw) : 0;
        if (!block.frame) {
            draw();
        }
    }
    scrollDown();
};

/**
 * The thinking of the turn is over: the whole of it is rendered as markdown.
 *
 * The block stays where it is, and the next piece of thinking opens a block of its own.
 *
 * @param {string} [text] the whole thinking, when it came as one piece
 * @returns {void}
 */
const reasoningDone = (text) => {
    const whole = String(text ?? '');
    if (!state.reasoning && whole) {
        reasoningText(whole, 'start');
    }
    if (!state.reasoning) {
        return;
    }
    if (whole && !state.reasoning.raw) {
        state.reasoning.raw = whole;
    }
    if (state.reasoning.frame && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(state.reasoning.frame);
    }
    state.reasoning.body.innerHTML = renderMarkdown(state.reasoning.raw);
    state.reasoning.done = true;
    state.reasoning = null;
    scrollDown();
};

/**
 * The plan and the progress of the run.
 *
 * The plan comes as a snapshot: the steps, their statuses, the active step and the note
 * of the model. A later snapshot replaces the content of the same block — a corrected or
 * a new plan is shown in place, so the dialog does not grow with every step.
 *
 * @param {object} plan
 * @returns {void}
 */
const planCard = (plan) => {
    if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) {
        return;
    }
    clearEmpty();
    if (!state.plan || !state.plan.box || !state.plan.box.isConnected) {
        const box = document.createElement('div');
        box.className = 'agent-plan';
        const head = document.createElement('div');
        head.className = 'agent-plan-head';
        const glyph = document.createElement('span');
        glyph.className = 'agent-plan-glyph';
        glyph.appendChild(icon('update_plan'));
        const name = document.createElement('span');
        name.className = 'agent-plan-name';
        name.textContent = 'План работы';
        const summary = document.createElement('span');
        summary.className = 'agent-plan-summary';
        head.append(glyph, name, summary);
        const body = document.createElement('div');
        body.className = 'agent-plan-body';
        box.append(head, body);
        dom.log.appendChild(box);
        state.plan = { box, body, summary };
    }
    const { box, body, summary } = state.plan;
    const steps = plan.steps;
    const done = steps.filter((step) => step.status === 'done').length;
    const failed = steps.filter((step) => step.status === 'failed').length;
    const skipped = steps.filter((step) => step.status === 'skipped').length;
    const active = steps.find((step) => step.id === plan.activeId)
        ?? steps.find((step) => step.status === 'in_progress')
        ?? null;
    const finished = steps.every((step) => step.status !== 'pending' && step.status !== 'in_progress');
    box.dataset.state = finished ? (failed ? 'failed' : 'done') : 'active';
    summary.textContent = `${done + failed + skipped}/${steps.length}${active ? ` · сейчас: ${active.title}` : finished ? ' · готово' : ''}`;

    body.textContent = '';
    const list = document.createElement('ol');
    list.className = 'agent-plan-steps';
    for (const step of steps) {
        const item = document.createElement('li');
        item.className = 'agent-plan-step';
        item.dataset.status = step.status;
        if (active && step.id === active.id) {
            item.dataset.active = 'true';
        }
        const mark = document.createElement('span');
        mark.className = 'agent-plan-mark';
        mark.textContent = step.status === 'done' ? '✓'
            : step.status === 'failed' ? '✗'
                : step.status === 'skipped' ? '–'
                    : step.status === 'in_progress' ? '▸' : '○';
        const title = document.createElement('span');
        title.className = 'agent-plan-step-title';
        title.textContent = step.title;
        item.append(mark, title);
        if (step.note) {
            const note = document.createElement('span');
            note.className = 'agent-plan-step-note';
            note.textContent = step.note;
            item.appendChild(note);
        }
        list.appendChild(item);
    }
    body.appendChild(list);
    if (plan.explanation) {
        const note = document.createElement('div');
        note.className = 'agent-plan-explanation';
        note.textContent = `Корректировка: ${plan.explanation}`;
        body.appendChild(note);
    }
    scrollDown();
};

/**
 * The card of a tool.
 *
 * The card is created when the call starts and is filled when it ends: the id of the
 * call is the key, so the arguments and the answer of one call land in one card.
 */
const toolCard = (payload) => {
    const id = String(payload.callId ?? '');
    let card = id ? state.tools.get(id) : null;
    if (!card) {
        clearEmpty();
        card = document.createElement('div');
        card.className = 'agent-tool';
        card.dataset.kind = payload.kind || 'other';
        card.dataset.name = payload.name || '';

        const head = document.createElement('div');
        head.className = 'agent-tool-head';
        const glyph = document.createElement('span');
        glyph.className = 'agent-tool-glyph';
        glyph.appendChild(icon(payload.name));
        const name = document.createElement('span');
        name.className = 'agent-tool-name';
        name.textContent = payload.label || payload.name || 'инструмент';
        const summary = document.createElement('span');
        summary.className = 'agent-tool-summary';
        head.append(glyph, name, summary);
        card.appendChild(head);

        if (id) {
            state.tools.set(id, card);
        }
        dom.log.appendChild(card);
        scrollDown();
    }
    return card;
};

/** The arguments of the call: they arrive after the call has started. */
const toolArgs = (payload) => {
    const card = toolCard(payload);
    card.querySelector('.agent-tool-args')?.remove();
    const args = payload.args;
    if (args === undefined || args === null) {
        return;
    }
    // The arguments come as an object of the bus and as a text of the протокола ACP.
    const text = typeof args === 'string'
        ? args
        : Object.entries(args)
            .filter(([, value]) => value !== undefined && value !== null)
            .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
            .join('\n');
    if (!text) {
        return;
    }
    const box = document.createElement('div');
    box.className = 'agent-tool-args';
    box.textContent = text;
    card.appendChild(box);
    scrollDown();
};

/** The end of the call: the answer, and the files it touched. */
const toolDone = (payload) => {
    const card = toolCard(payload);
    card.dataset.status = payload.ok ? 'done' : 'failed';
    const summary = card.querySelector('.agent-tool-summary');
    if (summary) {
        summary.textContent = payload.summary || (payload.ok ? 'готово' : 'ошибка');
    }
    // The picture of a tool that looks at one: the picture itself, in a spoiler. The
    // bytes of it are not the text the user reads.
    const preview = payload.preview;
    if (preview && typeof preview.data === 'string' && preview.data && typeof preview.mime === 'string') {
        const box = document.createElement('details');
        box.className = 'agent-tool-image';
        const head = document.createElement('summary');
        head.className = 'agent-tool-image-head';
        const size = Number.isSafeInteger(preview.bytes) && preview.bytes > 0 ? ` · ${Math.max(1, Math.round(preview.bytes / 1024))} КБ` : '';
        head.textContent = `Картинка${preview.path ? ` · ${preview.path}` : ''} · ${preview.mime}${size}`;
        const body = document.createElement('div');
        body.className = 'agent-tool-image-body';
        const image = document.createElement('img');
        image.className = 'agent-tool-image-view';
        image.src = `data:${preview.mime};base64,${preview.data}`;
        image.alt = preview.path || 'картинка';
        image.loading = 'lazy';
        body.appendChild(image);
        box.append(head, body);
        card.appendChild(box);
    }
    // The output of the tool: what the model saw. It is what tells the user **why**
    // the agent asks the same thing again — the summary alone is only a label. A data
    // URL of a picture is not an output to read: the picture is above.
    const output = String(payload.output ?? '')
        .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, '[картинка — в превью выше]');
    if (output.trim()) {
        const box = document.createElement('pre');
        box.className = 'agent-tool-output';
        box.textContent = output.length > 4000 ? `${output.slice(0, 4000)}\n…` : output;
        card.appendChild(box);
    }
    const changes = Array.isArray(payload.changes) ? payload.changes : [];
    if (changes.length) {
        const box = document.createElement('div');
        box.className = 'agent-tool-changes';
        for (const change of changes) {
            if (!change || typeof change.path !== 'string') {
                continue;
            }
            const chip = document.createElement('span');
            chip.className = 'agent-change';
            chip.dataset.op = String(change.op || 'edit');
            chip.textContent = change.path;
            chip.title = change.path;
            box.appendChild(chip);
        }
        if (box.childElementCount) {
            card.appendChild(box);
        }
    }
    scrollDown();
};

/**
 * One row of a difference: the numbers of the line, the mark of the change and the text.
 *
 * The text of a changed line is built from the **parts** of it: the words that stayed,
 * the words that were added, the words that were removed. Everything goes in as text —
 * the lines are the lines of the files of the user, and they are never taken for markup.
 */
const diffRow = (row) => {
    const line = document.createElement('div');
    line.className = 'agent-diff-row';
    line.dataset.kind = String(row?.kind || 'ctx');

    const oldNo = document.createElement('span');
    oldNo.className = 'agent-diff-no';
    oldNo.textContent = Number.isSafeInteger(row?.oldNo) ? String(row.oldNo) : '';

    const newNo = document.createElement('span');
    newNo.className = 'agent-diff-no';
    newNo.textContent = Number.isSafeInteger(row?.newNo) ? String(row.newNo) : '';

    const mark = document.createElement('span');
    mark.className = 'agent-diff-mark';
    mark.textContent = row?.kind === 'add' ? '+' : row?.kind === 'del' ? '−' : row?.kind === 'gap' ? '⋯' : '';

    const text = document.createElement('span');
    text.className = 'agent-diff-text';
    const parts = Array.isArray(row?.parts) ? row.parts : [];
    if (parts.length) {
        for (const part of parts) {
            const piece = document.createElement('span');
            piece.className = 'agent-diff-part';
            piece.dataset.kind = String(part?.kind || 'same');
            piece.textContent = String(part?.text ?? '');
            text.appendChild(piece);
        }
    } else if (row?.kind === 'gap') {
        text.textContent = `строк без изменений: ${Number(row?.count) || 0}`;
    } else {
        text.textContent = String(row?.text ?? '');
    }

    line.append(oldNo, newNo, mark, text);
    return line;
};

/**
 * The block of a difference: what changed in a file.
 *
 * The short view shows the changed lines at once — green for what was added, red for what
 * was removed — and the button opens the whole patch. The whole patch is **asked from the
 * host**: it may be large, and it travels to the page only when the user wants to read it.
 */
const diffBlock = (payload) => {
    clearEmpty();
    const id = String(payload?.id ?? '');
    const brief = Array.isArray(payload?.rows) ? payload.rows : [];

    const box = document.createElement('div');
    box.className = 'agent-diff';
    box.dataset.op = String(payload?.op || 'edit');
    box.dataset.state = 'brief';

    const head = document.createElement('div');
    head.className = 'agent-diff-head';

    const path = document.createElement('span');
    path.className = 'agent-diff-path';
    path.textContent = String(payload?.path || '');
    path.title = String(payload?.path || '');

    const added = document.createElement('span');
    added.className = 'agent-diff-stat';
    added.dataset.kind = 'add';
    added.textContent = `+${Number(payload?.added) || 0}`;

    const removed = document.createElement('span');
    removed.className = 'agent-diff-stat';
    removed.dataset.kind = 'del';
    removed.textContent = `−${Number(payload?.removed) || 0}`;

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'agent-diff-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = 'Полный diff';

    head.append(path, added, removed, toggle);

    const body = document.createElement('div');
    body.className = 'agent-diff-body';

    const note = document.createElement('div');
    note.className = 'agent-diff-note';

    box.append(head, body, note);
    dom.log.appendChild(box);

    const entry = { box, body, note, toggle, brief, full: null, more: Number(payload?.more) || 0 };
    if (id) {
        state.diffs.set(id, entry);
    }
    showDiff(entry, false);

    toggle.addEventListener('click', () => {
        if (entry.box.dataset.state === 'full') {
            showDiff(entry, false);
            return;
        }
        if (entry.full) {
            showDiff(entry, true);
            return;
        }
        if (!id) {
            // A difference without an id cannot be asked for: it is all there is.
            entry.full = { rows: entry.brief, note: '' };
            showDiff(entry, true);
            return;
        }
        entry.box.dataset.state = 'loading';
        entry.toggle.textContent = 'Загрузка…';
        vscode.postMessage({ type: 'diffFull', id });
    });

    return entry;
};

/** The whole patch came from the host: the block opens it. */
const fillDiff = (payload) => {
    const id = String(payload?.id ?? '');
    const entry = id ? state.diffs.get(id) : null;
    if (!entry) {
        return;
    }
    const rows = Array.isArray(payload?.rows) ? payload.rows : null;
    if (!rows) {
        // The patch is gone from the memory of the host: the dialog is old, and the store
        // of the patches is bounded. The panel says so instead of pretending.
        entry.full = { rows: entry.brief, note: 'Полный diff этой правки уже не хранится — показано то, что осталось.' };
        showDiff(entry, true);
        return;
    }
    const notes = [];
    if (payload?.coarse) {
        notes.push('Файл слишком большой: разница посчитана целыми блоками.');
    }
    if (payload?.truncated) {
        notes.push('Показано начало патча.');
    }
    entry.full = { rows, note: notes.join(' ') };
    showDiff(entry, true);
};

/**
 * Show the rows of a block: the short view, or the whole patch.
 * @param {object} entry the block
 * @param {boolean} full show the whole patch instead of the short view
 * @returns {void}
 */
function showDiff(entry, full) {
    const rows = full && entry.full ? entry.full.rows : entry.brief;
    entry.body.textContent = '';
    for (const row of rows) {
        entry.body.appendChild(diffRow(row));
    }
    const text = full && entry.full ? entry.full.note : (entry.more ? `ещё строк: ${entry.more}` : '');
    entry.note.textContent = text;
    entry.note.hidden = !text;
    entry.box.dataset.state = full ? 'full' : 'brief';
    entry.toggle.setAttribute('aria-expanded', full ? 'true' : 'false');
    entry.toggle.textContent = full ? 'Свернуть' : 'Полный diff';
    // The user opened the difference himself: the log must stay where he is looking, and
    // the card he opened must not be pushed out of sight by a jump to the bottom.
}

/**
 * The question of the agent: the rights of a tool or a question of the model.
 *
 * The card of the question lives under the question itself: the answer of the user is
 * next to the question.
 */
const ask = (payload, options) => {
    clearEmpty();
    const box = document.createElement('div');
    box.className = 'agent-ask';

    const text = document.createElement('div');
    text.className = 'agent-ask-text';
    text.textContent = options.text;
    box.appendChild(text);

    if (options.input) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'agent-input';
        input.placeholder = options.placeholder || 'Ваш ответ';
        input.setAttribute('aria-label', options.placeholder || 'Ваш ответ');
        box.appendChild(input);
    }

    const actions = document.createElement('div');
    actions.className = 'agent-ask-actions';
    for (const choice of options.choices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = choice.label;
        if (choice.danger) {
            button.classList.add('danger');
        }
        button.addEventListener('click', () => {
            const value = options.input ? input.value : choice.decision;
            vscode.postMessage({
                type: options.type,
                requestId: payload.requestId,
                // The решение of the gate of the editor is a decision of the house
                // (`yes`, `no`, `always`, `abort`); the answer of the protocol of the
                // agent is the id of the option it named.
                ...(options.input ? { text: value } : { decision: value, optionId: value }),
            });
            box.remove();
        });
        actions.appendChild(button);
    }
    box.appendChild(actions);
    dom.log.appendChild(box);
    scrollDown();
    return box;
};

/** The state of the agent: the dot, the word and the title. */
const setState = (stateName, detail) => {
    const text = detail || stateName;
    dom.status.textContent = text;
    dom.status.title = text;
    dom.status.dataset.state = stateName;
    dom.dot.dataset.state = stateName;
};

const setRunning = (running) => {
    state.running = running;
    dom.send.disabled = false;
};

/**
 * The list of the models of the house.
 *
 * The list comes from the server: it knows the models, the groups and the families. The
 * picker shows them, and the choice of the user goes into the next run — and into the
 * **quick settings**, so the next time the panel opens the choice is the same.
 */
const fillModels = (select, list, selected) => {
    if (!select) {
        return;
    }
    select.textContent = '';
    const options = Array.isArray(list) ? list : [];
    // The groups and the families of the house are the shortcuts: the server picks the
    // member of them that fits the work. They go first, under their own heading.
    const groups = options.filter((option) => option?.group);
    const models = options.filter((option) => option && !option.group);
    const add = (option) => {
        const item = document.createElement('option');
        item.value = option.id;
        item.textContent = option.label || option.id;
        item.title = option.title || option.id;
        select.appendChild(item);
    };
    if (groups.length) {
        const heading = document.createElement('option');
        heading.textContent = '— по выбору сервера —';
        heading.disabled = true;
        select.appendChild(heading);
        for (const option of groups) {
            add(option);
        }
    }
    if (models.length) {
        if (groups.length) {
            const heading = document.createElement('option');
            heading.textContent = '— конкретные модели —';
            heading.disabled = true;
            select.appendChild(heading);
        }
        for (const option of models) {
            add(option);
        }
    }
    // The model of the quick settings wins: it is the choice of the last time.
    const wanted = selected && options.some((option) => option.id === selected) ? selected : '';
    if (wanted) {
        select.value = wanted;
    }
    select.disabled = options.length === 0;
};

/**
 * The quick settings are kept by the host.
 *
 * The panel tells the host the choice of the user, and the host keeps it — so the panel
 * opens the next time with the same model, the same mode and the same scheme.
 */
const saveQuick = () => {
    vscode.postMessage({
        type: 'quick',
        value: {
            model: dom.modelAgent?.value || '',
            completionModel: dom.modelCompletion?.value || '',
            mode: state.mode,
            theme: state.theme,
            effort: dom.effort?.value || '',
        },
    });
};

/** The attachments of the question: the chips of them. */
const renderAttachments = () => {
    if (!dom.attachments) {
        return;
    }
    dom.attachments.textContent = '';
    dom.attachments.hidden = state.attachments.length === 0;
    for (const attachment of state.attachments) {
        const chip = document.createElement('span');
        chip.className = 'agent-attachment';
        chip.dataset.kind = attachment.kind || 'file';
        chip.title = `${attachment.name} — ${attachment.mime}`;

        // The **preview** of a picture: the image itself, cut to a square.
        // A picture of the clipboard has no name, so the picture is the name too.
        if (attachment.kind === 'image' && attachment.data) {
            const preview = document.createElement('span');
            preview.className = 'agent-attachment-preview';
            const image = document.createElement('img');
            image.className = 'agent-attachment-image';
            image.src = `data:${attachment.mime};base64,${attachment.data}`;
            image.alt = attachment.name || 'картинка';
            image.loading = 'lazy';
            preview.appendChild(image);
            chip.appendChild(preview);
        }

        const name = document.createElement('span');
        name.className = 'agent-attachment-name';
        name.textContent = attachment.name;

        const kind = document.createElement('span');
        kind.className = 'agent-attachment-kind';
        kind.textContent = attachment.kind === 'image' ? 'картинка' : attachment.kind === 'text' ? 'текст' : 'файл';

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'agent-attachment-remove';
        remove.title = `Убрать ${attachment.name}`;
        remove.setAttribute('aria-label', `Убрать ${attachment.name}`);
        remove.textContent = '×';
        remove.addEventListener('click', () => {
            state.attachments = state.attachments.filter((item) => item !== attachment);
            renderAttachments();
        });

        chip.append(name, kind, remove);
        dom.attachments.appendChild(chip);
    }
};

document.getElementById('reconnect').addEventListener('click', () => {
    vscode.postMessage({ type: 'reconnect' });
});

dom.stop.addEventListener('click', () => {
    vscode.postMessage({ type: 'stop' });
});

dom.cancel.addEventListener('click', () => {
    vscode.postMessage({ type: 'cancel' });
});

dom.composer.addEventListener('click', (event) => {
    const mode = event.target?.closest?.('.agent-mode');
    if (!mode) {
        return;
    }
    event.preventDefault();
    for (const button of dom.composer.querySelectorAll('.agent-mode')) {
        button.setAttribute('aria-pressed', button === mode ? 'true' : 'false');
    }
    state.mode = mode.dataset.mode || 'auto';
    // The mode is a quick setting: the host keeps it.
    saveQuick();
});

// The choice of the model is a quick setting too.
dom.modelAgent?.addEventListener('change', saveQuick);
dom.modelCompletion?.addEventListener('change', saveQuick);
dom.effort?.addEventListener('change', saveQuick);

dom.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = dom.prompt.value.trim();
    if (!text && !state.attachments.length) {
        return;
    }
    const button = dom.composer.querySelector(`.agent-mode[data-mode="${state.mode}"]`);
    const command = button?.dataset.command || 'run';
    // The budget of the turns: the work of the project needs many of them, and the
    // budget is the one of the mode.
    const budget = Number(button?.dataset.maxTurns) || 0;
    vscode.postMessage({
        type: 'start',
        command,
        prompt: text,
        // The mode of the work: the panel knows it, and the protocol has its own modes.
        mode: state.mode,
        // The model of the run: the choice of the user, or the model of the house.
        model: dom.modelAgent?.value || '',
        // The effort of the thinking of the run: the choice of the user, or the one of
        // the house.
        effort: dom.effort?.value || '',
        // The budget of the turns of the run.
        maxTurns: budget > 0 ? budget : undefined,
        // The attachments of the question: the pictures and the files.
        attachments: state.attachments.map((item) => ({
            name: item.name,
            mime: item.mime,
            kind: item.kind,
            data: item.data,
        })),
    });
    // The question of the user goes to the host too: the host keeps the dialog, and the
    // panel of another window may show it.
    vscode.postMessage({ type: 'user', text });
    message('user', text);
    dom.prompt.value = '';
    dom.prompt.style.height = 'auto';
    state.attachments = [];
    // The plan of the previous run is over: the next plan opens its own card.
    state.plan = null;
    renderAttachments();
    setRunning(true);
});

dom.attach?.addEventListener('click', () => {
    // The dialog is a native one, so it opens in the extension host: the webview asks,
    // and the host answers with the files.
    vscode.postMessage({ type: 'attach' });
});

/**
 * The files of a drop.
 *
 * The drop happens in the page: the host of the editor does not see it. So the page
 * reads the files of the transfer and shows them as the attachments of the question.
 */
const onDrop = async (event) => {
    event.preventDefault();
    document.body.classList.remove('is-dropping');
    const files = await filesFromDataTransfer(event.dataTransfer);
    if (!files.length) {
        return;
    }
    for (const file of files) {
        if (!state.attachments.some((item) => item.name === file.name)) {
            state.attachments.push(file);
        }
    }
    renderAttachments();
};

/** The drop of a file shows that the panel takes it. */
const onDragOver = (event) => {
    // The default of the drag has to be prevented, or the drop never fires.
    event.preventDefault();
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
    }
    document.body.classList.add('is-dropping');
};

const onDragLeave = (event) => {
    // The leave of a child of the panel is not the leave of the panel.
    if (event.relatedTarget && dom.composer.contains(event.relatedTarget)) {
        return;
    }
    document.body.classList.remove('is-dropping');
};

/**
 * The paste of the clipboard.
 *
 * Three faces, and all three are answers: the files of the clipboard, the data URL of a
 * picture, and the bare base64 of a picture. A plain text is the text of the question —
 * it goes into the field, as the user expects.
 */
const onPaste = async (event) => {
    const transfer = event.clipboardData;
    if (!transfer) {
        return;
    }
    const files = await filesFromClipboard(transfer);
    if (files.length) {
        event.preventDefault();
        for (const file of files) {
            if (!state.attachments.some((item) => item.name === file.name)) {
                state.attachments.push(file);
            }
        }
        renderAttachments();
        return;
    }
    // The text of the clipboard may carry a picture: a data URL or the bare base64 of it.
    const text = typeof transfer.getData === 'function' ? transfer.getData('text/plain') : '';
    const attachments = textAttachments(text);
    if (!attachments.length) {
        return;
    }
    event.preventDefault();
    for (const attachment of attachments) {
        if (!state.attachments.some((item) => item.name === attachment.name)) {
            state.attachments.push(attachment);
        }
    }
    renderAttachments();
};

document.addEventListener('dragover', onDragOver);
document.addEventListener('dragleave', onDragLeave);
document.addEventListener('drop', onDrop);
document.addEventListener('paste', onPaste);

/** The composer grows with the text, up to the limit of the CSS. */
dom.prompt.addEventListener('input', () => {
    dom.prompt.style.height = 'auto';
    dom.prompt.style.height = `${Math.min(dom.prompt.scrollHeight, 192)}px`;
});

dom.prompt.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        dom.composer.requestSubmit();
    }
});

window.addEventListener('message', (event) => {
    const message_ = event.data;
    if (!message_ || typeof message_.type !== 'string') {
        return;
    }
    if (message_.type === 'models') {
        // The list of the house: the agent and the completion have their own models.
        state.models = {
            agent: Array.isArray(message_.agent) ? message_.agent : [],
            completion: Array.isArray(message_.completion) ? message_.completion : [],
        };
        fillModels(dom.modelAgent, state.models.agent, message_.selected?.agent);
        fillModels(dom.modelCompletion, state.models.completion, message_.selected?.completion);
        // The effort of the thinking: the choice of the user of the last time.
        if (dom.effort && typeof message_.effort === 'string') {
            dom.effort.value = message_.effort;
        }
        // The mode of the work: the choice of the user of the last time.
        const wanted = typeof message_.mode === 'string' && message_.mode ? message_.mode : '';
        if (wanted) {
            const button = dom.composer.querySelector(`.agent-mode[data-mode="${wanted}"]`);
            if (button) {
                state.mode = wanted;
                for (const item of dom.composer.querySelectorAll('.agent-mode')) {
                    item.setAttribute('aria-pressed', item === button ? 'true' : 'false');
                }
            }
        }
        return;
    }
    if (message_.type === 'attached') {
        // The files the user attached: their type is decided by the bytes.
        const added = Array.isArray(message_.attachments) ? message_.attachments : [];
        for (const attachment of added) {
            if (!attachment || !attachment.name) {
                continue;
            }
            if (!state.attachments.some((item) => item.name === attachment.name)) {
                state.attachments.push(attachment);
            }
        }
        renderAttachments();
        const refused = Array.isArray(message_.refused) ? message_.refused : [];
        if (refused.length) {
            alert(`Не удалось прочитать: ${refused.join(', ')}`);
        }
        return;
    }
    if (message_.type === 'status') {
        setState(message_.state || 'idle', message_.detail || '');
        // The failure of the agent interrupts: it goes to the assertive region.
        if (message_.state === 'error' || message_.state === 'unauthorized') {
            alert(message_.detail || message_.state);
        } else if (message_.state === 'ready' || message_.state === 'idle') {
            alert('');
        }
        return;
    }
    if (message_.type === 'stopVisible') {
        // The button of the stop is always there: the server is stopped whatever
        // started it. The message only tells the panel that the state changed.
        dom.stop.title = message_.visible ? 'Остановить сервер агента' : 'Сервер агента не запущен';
        return;
    }
    if (message_.type === 'dialogs') {
        // The dialogs of the past: the panel shows the list of them.
        renderHistory(message_.dialogs);
        return;
    }
    if (message_.type === 'dialog') {
        // One dialog of the past comes back into the conversation.
        showDialog(message_.dialog);
        return;
    }
    if (message_.type === 'text') {
        // The answer comes in pieces: the markdown of a piece is not the markdown of the
        // whole, so the pieces are shown as they come.
        answerText(message_.text);
        return;
    }
    if (message_.type === 'textDone') {
        // The answer is over: the whole of it is rendered as markdown.
        answerDone();
        return;
    }
    if (message_.type === 'reasoning') {
        // The thinking of the model: it is shown as the markdown of it, folded.
        reasoningText(message_.text, message_.phase === 'start' ? 'start' : 'delta');
        return;
    }
    if (message_.type === 'reasoningDone') {
        reasoningDone(message_.text);
        return;
    }
    if (message_.type === 'plan') {
        // The plan and the progress of the run: the block is replaced in place.
        planCard(message_.plan);
        return;
    }
    if (message_.type === 'user') {
        message('user', String(message_.text ?? ''));
        return;
    }
    if (message_.type === 'tool') {
        if (message_.phase === 'start') {
            toolCard(message_);
            return;
        }
        if (message_.phase === 'args') {
            toolArgs(message_);
            return;
        }
        if (message_.phase === 'done') {
            toolDone(message_);
            return;
        }
        return;
    }
    if (message_.type === 'write') {
        if (message_.phase === 'ready') {
            writeReady(message_);
            return;
        }
        if (message_.phase === 'request') {
            writeRequest(message_);
            return;
        }
        if (message_.phase === 'result') {
            writeResult(message_);
            return;
        }
        return;
    }
    if (message_.type === 'diff') {
        // A file was changed: the short view of the difference is shown at once.
        diffBlock(message_);
        return;
    }
    if (message_.type === 'diffFull') {
        // The whole patch of a change, asked for by the button of the block.
        fillDiff(message_);
        return;
    }
    if (message_.type === 'log') {
        if (message_.level === 'fail') {
            alert(message_.text);
            return;
        }
        line(message_.level || 'info', String(message_.text ?? ''));
        return;
    }
    if (message_.type === 'model') {
        // The model of the run changed under the work: the panel says so, so the user sees
        // that the work went on with another model.
        line('info', String(message_.text ?? 'Модель сменилась.'));
        return;
    }
    if (message_.type === 'run' && message_.status === 'ended') {
        state.answer = null;
        state.reasoning = null;
        setRunning(false);
        // The state of the run may be anything the server names: a run that was stopped
        // (`cancelled`), that failed (`failed`), that was cut off (`terminated`) — and
        // the panel must not say "готово" about a run that was not.
        const status = String(message_.result ?? '').toLowerCase();
        const result = status === 'cancelled'
            ? 'отменено'
            : status === 'failed'
                ? 'ошибка'
                : status === 'terminated'
                    ? 'прервано'
                    : status === 'detached'
                        ? 'отсоединено'
                        : 'готово';
        line(result === 'готово' ? 'info' : 'warn', `Запуск ${result}${message_.exitCode ? ` (код ${message_.exitCode})` : ''}`);
        return;
    }
    if (message_.type === 'approval') {
        // The options may come from the agent of the протокола ACP: the agent names them,
        // and the panel shows them as they are.
        const options = Array.isArray(message_.options) && message_.options.length
            ? message_.options
            : [
                { id: 'yes', label: 'Разрешить' },
                { id: 'always', label: 'Всегда' },
                { id: 'no', label: 'Отклонить', danger: true },
                { id: 'abort', label: 'Прервать', danger: true },
            ];
        const title = TOOL_LABEL[String(message_.name ?? '')] ?? (message_.name || 'действие');
        ask(message_, {
            type: 'approve',
            text: `${title}${message_.category ? ` · ${message_.category}` : ''} ${message_.preview || ''}`.trim(),
            choices: options.map((option) => ({
                label: option.label || option.id,
                decision: option.id,
                danger: option.kind === 'reject_once' || option.kind === 'reject_always',
            })),
        });
        return;
    }
    if (message_.type === 'question') {
        ask(message_, {
            type: 'answer',
            text: String(message_.question ?? ''),
            input: true,
            placeholder: 'Ваш ответ',
            choices: [{ label: 'Ответить' }],
        });
    }
});

/**
 * The history of the dialogs.
 *
 * The host keeps the dialogs of the past, and the panel shows them: a click brings the
 * dialog back into the conversation.
 */
const renderHistory = (list) => {
    state.dialogs = Array.isArray(list) ? list : [];
    if (!dom.historyList) {
        return;
    }
    // The list is rebuilt at every update of the dialogs, and a list that was emptied
    // loses its place: the user who reads the history is thrown to the top. The place
    // is kept, whatever the list is rebuilt with — the panel is the part that scrolls.
    const top = dom.historyPanel?.scrollTop ?? 0;
    dom.historyList.textContent = '';
    if (!state.dialogs.length) {
        const note = document.createElement('div');
        note.className = 'agent-history-empty';
        note.textContent = 'Диалогов пока нет.';
        dom.historyList.appendChild(note);
        return;
    }
    for (const dialog of state.dialogs) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'agent-history-item';
        row.title = dialog.title || '';

        const title = document.createElement('span');
        title.className = 'agent-history-item-title';
        title.textContent = dialog.title || '(без названия)';

        const at = document.createElement('span');
        at.className = 'agent-history-item-at';
        at.textContent = dialog.at ? new Date(dialog.at).toLocaleString() : '';

        row.append(title, at);
        row.addEventListener('click', () => {
            vscode.postMessage({ type: 'dialog', id: dialog.id });
        });
        dom.historyList.appendChild(row);
    }
    if (dom.historyPanel) {
        dom.historyPanel.scrollTop = top;
    }
};

/** The dialog of the past comes back into the conversation. */
const showDialog = (dialog) => {
    if (!dialog) {
        return;
    }
    dom.log.textContent = '';
    state.tools.clear();
    state.diffs.clear();
    writeCards.clear();
    state.answer = null;
    state.reasoning = null;
    state.plan = null;
    for (const part of dialog.parts ?? []) {
        if (part.kind === 'user') {
            message('user', part.text);
            continue;
        }
        if (part.kind === 'plan') {
            planCard(part.plan);
            continue;
        }
        if (part.kind === 'reasoning') {
            // The thinking of a turn of the past: its own block, as it was.
            reasoningText(part.text, 'start');
            reasoningDone(part.text);
            continue;
        }
        if (part.kind === 'agent') {
            const row = message('agent', '');
            row.innerHTML = renderMarkdown(part.text);
            continue;
        }
        if (part.kind === 'diff') {
            // The difference of a change of the past: the short view is kept in the
            // memory of the dialog, and the whole patch is asked for as it is asked now.
            diffBlock(part);
            continue;
        }
        if (part.kind === 'line') {
            line(part.level, part.text);
            continue;
        }
        if (part.kind === 'write') {
            const card = writeCard(part);
            card.dataset.state = part.ok ? 'done' : 'failed';
            const summary = card.querySelector('.agent-write-summary');
            if (summary) {
                summary.textContent = part.ok
                    ? `${part.path} записан · ${part.bytes} байт${part.edits?.length ? ` · правок ${part.edits.length}` : ''}`
                    : `не записан: ${part.error || 'ошибка'}`;
            }
            writeResult(part);
            continue;
        }
        if (part.kind === 'tool') {
            const card = toolCard({
                callId: `past-${part.name}`,
                name: part.name,
                label: part.label,
                kind: kindOf(part.name),
            });
            card.dataset.status = part.ok ? 'done' : 'failed';
            const summary = card.querySelector('.agent-tool-summary');
            if (summary) {
                summary.textContent = part.summary || '';
            }
        }
    }
    // The dialog was opened by the user: he sees the end of it, whatever he was reading
    // before.
    scrollDown(true);
};

dom.history?.addEventListener('click', () => {
    const open = dom.historyPanel?.hidden !== false;
    if (dom.historyPanel) {
        dom.historyPanel.hidden = !open;
    }
    dom.history?.setAttribute('aria-expanded', String(open));
    if (open) {
        vscode.postMessage({ type: 'dialogs' });
    }
});

dom.historyClose?.addEventListener('click', () => {
    if (dom.historyPanel) {
        dom.historyPanel.hidden = true;
    }
    dom.history?.setAttribute('aria-expanded', 'false');
});

/** The kind of a tool of the editor: the icon and the colour of the card. */
const kindOf = (name) => {
    const table = {
        list_files: 'read',
        read_file: 'read',
        search_files: 'read',
        write_file: 'write',
        replace_in_file: 'write',
        replace_text: 'write',
        delete_file: 'write',
        copy_path: 'write',
        run_command: 'exec',
        run_script: 'exec',
        write_ready: 'write',
        ready_write: 'write',
        web_rules: 'read',
        web_guidance: 'read',
        web_setup: 'write',
        web_check: 'read',
        update_plan: 'read',
    };
    return table[String(name ?? '')] ?? 'other';
};

showEmpty();
setState('idle', 'не запущен');
vscode.postMessage({ type: 'ready' });
