const icon = (id, label) => (
    `<svg class="ph-icon" viewBox="0 0 256 256" aria-hidden="true"><use href="#ph-${id}"></use></svg>`
    + (label ? `<span class="agent-sr">${label}</span>` : '')
);

const SPRITE = `<span class="ph-sprite" aria-hidden="true"><svg class="ph-sprite-svg" aria-hidden="true" focusable="false" width="0" height="0"><defs>
  <symbol id="ph-arrow-clockwise" viewBox="0 0 256 256"><path d="M224 48v56h-56M198 104a88 88 0 1 0-8 96" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-stop-circle" viewBox="0 0 256 256"><circle cx="128" cy="128" r="96" fill="none" stroke="currentColor" stroke-width="16"></circle><rect x="108" y="108" width="40" height="40" fill="none" stroke="currentColor" stroke-width="16"></rect></symbol>
  <symbol id="ph-x" viewBox="0 0 256 256"><path d="m200 56-144 144M56 56l144 144" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round"></path></symbol>
  <symbol id="ph-paper-plane-tilt" viewBox="0 0 256 256"><path d="m216 40-176 72 64 24 24 64Z" fill="none" stroke="currentColor" stroke-width="16" stroke-linejoin="round"></path><path d="m104 136 112-96" fill="none" stroke="currentColor" stroke-width="16"></path></symbol>
  <symbol id="ph-paperclip" viewBox="0 0 256 256"><path d="m216 96-88 88a40 40 0 0 1-56-56l96-96a24 24 0 0 1 34 34l-96 96a8 8 0 0 1-12-12l88-88" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-file" viewBox="0 0 256 256"><path d="M160 32v48h48M48 32h112l48 48v144H48Z" fill="none" stroke="currentColor" stroke-width="16" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-pencil-simple" viewBox="0 0 256 256"><path d="m216 40-104 104-48 8 8-48L224 40l-8 8Z" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-terminal-window" viewBox="0 0 256 256"><rect x="24" y="40" width="208" height="176" rx="16" fill="none" stroke="currentColor" stroke-width="16"></rect><path d="m72 104 32 24-32 24M128 160h56" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round"></path></symbol>
  <symbol id="ph-magnifying-glass" viewBox="0 0 256 256"><circle cx="116" cy="116" r="80" fill="none" stroke="currentColor" stroke-width="16"></circle><path d="m176 176 56 56" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round"></path></symbol>
  <symbol id="ph-check" viewBox="0 0 256 256"><path d="m40 136 56 56L216 72" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-shield-check" viewBox="0 0 256 256"><path d="M128 24 48 56v64c0 56 40 94 80 112 40-18 80-56 80-112V56Z" fill="none" stroke="currentColor" stroke-width="16"></path><path d="m92 128 20 20 52-52" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-sparkle" viewBox="0 0 256 256"><path d="M128 24c6 51 39 84 90 90-51 6-84 39-90 90-6-51-39-84-90-90 51-6 84-39 90-90Z" fill="none" stroke="currentColor" stroke-width="16" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-list-bullets" viewBox="0 0 256 256"><path d="M88 64h128M88 128h128M88 192h128" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round"></path><circle cx="40" cy="64" r="10" fill="currentColor"></circle><circle cx="40" cy="128" r="10" fill="currentColor"></circle><circle cx="40" cy="192" r="10" fill="currentColor"></circle></symbol>
  <symbol id="ph-chat-circle" viewBox="0 0 256 256"><path d="M128 32a96 96 0 0 0-84 141l-12 43 45-14A96 96 0 1 0 128 32Z" fill="none" stroke="currentColor" stroke-width="16" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-trash" viewBox="0 0 256 256"><path d="M216 48H40M104 24h48M216 48v160a8 8 0 0 1-8 8H48a8 8 0 0 1-8-8V48M104 104v64M152 104v64" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-copy" viewBox="0 0 256 256"><rect x="80" y="80" width="144" height="144" rx="16" fill="none" stroke="currentColor" stroke-width="16"></rect><path d="M176 80V48a16 16 0 0 0-16-16H48a16 16 0 0 0-16 16v112a16 16 0 0 0 16 16h32" fill="none" stroke="currentColor" stroke-width="16" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-folder-open" viewBox="0 0 256 256"><path d="M24 96h77l16-24h115M24 96v112a16 16 0 0 0 16 16h176a16 16 0 0 0 16-16V96Z" fill="none" stroke="currentColor" stroke-width="16"></path></symbol>
  <symbol id="ph-arrows-clockwise" viewBox="0 0 256 256"><path d="M200 48h48v56M56 208H8v-56M200 80a88 88 0 1 0 8 96" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-warning-circle" viewBox="0 0 256 256"><circle cx="128" cy="128" r="96" fill="none" stroke="currentColor" stroke-width="16"></circle><path d="M128 76v60m0 40h.01" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round"></path></symbol>
  <symbol id="ph-clock-counter-clockwise" viewBox="0 0 256 256"><path d="M88 32v56H32" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path><path d="M96 56a88 88 0 1 1-80 80" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path><path d="M128 88v48l32 24" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"></path></symbol>
  <symbol id="ph-dots-three" viewBox="0 0 256 256"><circle cx="60" cy="128" r="16" fill="currentColor"></circle><circle cx="128" cy="128" r="16" fill="currentColor"></circle><circle cx="196" cy="128" r="16" fill="currentColor"></circle></symbol>
</defs></svg></span>`;

/**
 * The glyph of a kind of a tool: the card of the call shows what the call does.
 */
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
};

const toolGlyph = (name) => TOOL_GLYPH[String(name ?? '')] ?? 'sparkle';

/**
 * The modes of the work.
 *
 * The bus of the server has no modes — it has the commands `ask`, `run`, `chat` and
 * `image`. So the modes of the interface are the commands of the bus, and the panel shows
 * them as the picker of the agent does.
 *
 * Every mode has its own **budget of the turns**: a turn is one question of the model to
 * the API. The work of the project needs many of them — the model reads a file, writes
 * another, runs the tests and reads the log of them — so the budget of the work is much
 * bigger than the budget of a question.
 *
 * The budget is the one of the modes of the Agent Client Protocol of the server
 * (`SERVER_MODES` of `acp/profile-server.js`), so the two transports agree.
 *
 * The budget of the work is **multiplied** by the setting `vext.agent.maxTurns` — the
 * budget is the number of turns of the house, and the work of a big project needs more
 * of them. The setting of `0` leaves the budget of the mode as it is.
 */
const MODES = [
    { id: 'ask', title: 'Спросить', glyph: 'chat-circle', command: 'ask', maxTurns: 8 },
    { id: 'plan', title: 'План', glyph: 'list-bullets', command: 'ask', maxTurns: 12 },
  { id: 'code', title: 'Код', glyph: 'pencil-simple', command: 'run', maxTurns: 120 },
    { id: 'auto', title: 'Авто', glyph: 'sparkle', command: 'run', maxTurns: 120 },
    { id: 'chat', title: 'Болтовня', glyph: 'dots-three', command: 'chat', maxTurns: 4 },
];

/**
 * The efforts of the thinking of the run (`reasoningEfforts` of the server).
 *
 * The empty one is the setting of the house: the server keeps its own effort, and the
 * model card of the house clamps what it does not know.
 */
const EFFORTS = [
    { id: '', title: 'как в доме' },
    { id: 'none', title: 'нет' },
    { id: 'minimal', title: 'минимальное' },
    { id: 'low', title: 'низкое' },
    { id: 'medium', title: 'среднее' },
    { id: 'high', title: 'высокое' },
    { id: 'xhigh', title: 'очень высокое' },
    { id: 'max', title: 'максимум' },
];

export function agentHtml({ cssHref, scriptHref, nonce, cspSource, theme = 'native' }) {
    const safeTheme = theme === 'light' || theme === 'dark' || theme === 'oled' || theme === 'native' ? theme : 'native';
    const csp = [
        "default-src 'none'",
        `img-src ${cspSource} data:`,
        `style-src ${cspSource} 'nonce-${nonce}'`,
        `font-src ${cspSource}`,
        `script-src ${cspSource} 'nonce-${nonce}'`,
    ].join('; ');
    const modes = MODES.map((mode, index) => (
        `<button type="button" class="agent-mode" data-mode="${mode.id}" data-command="${mode.command}"`
        + ` data-max-turns="${mode.maxTurns}"`
        + ` aria-pressed="${index === 3 ? 'true' : 'false'}" title="${mode.title}">`
        + `${icon(mode.glyph, mode.title)}<span>${mode.title}</span></button>`
    )).join('');
    const efforts = EFFORTS.map((effort) => (
        `<option value="${effort.id}"${effort.id === '' ? ' selected' : ''}>${effort.title}</option>`
    )).join('');
    return `<!doctype html>
<html data-theme="${safeTheme}" lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${cssHref}" />
  <style nonce="${nonce}">
    body.agent-body { block-size: 100dvh; overflow: hidden; box-sizing: border-box; background: var(--background); color: var(--foreground); }
  </style>
</head>
<body class="agent-body" data-theme="${safeTheme}">
  ${SPRITE}
  <div class="agent-shell manager-root">
    <header class="agent-header">
      <span class="agent-dot" id="dot" data-state="idle" aria-hidden="true"></span>
      <div class="agent-title">
        <span class="agent-title-text">Агент</span>
        <span class="agent-state" id="status" data-state="idle" title="агент не запущен">не запущен</span>
      </div>
      <div class="agent-actions">
        <button id="history" type="button" title="История диалогов" aria-label="История диалогов" aria-expanded="false">${icon('clock-counter-clockwise')}</button>
        <button id="reconnect" type="button" title="Переподключить" aria-label="Переподключить">${icon('arrow-clockwise')}</button>
        <button id="stop" type="button" title="Остановить сервер агента" aria-label="Остановить сервер агента">${icon('stop-circle')}</button>
        <button id="cancel" type="button" title="Отменить текущий запуск" aria-label="Отменить текущий запуск">${icon('x')}</button>
      </div>
    </header>
    <div id="history-panel" class="agent-history" hidden aria-label="История диалогов">
      <div class="agent-history-head">
        <span class="agent-history-title">История диалогов</span>
        <button id="history-close" type="button" title="Закрыть историю" aria-label="Закрыть историю">${icon('x')}</button>
      </div>
      <div id="history-list" class="agent-history-list"></div>
    </div>
    <div id="log" class="agent-log" role="log" aria-live="polite" aria-label="Диалог с агентом"></div>
    <div id="alerts" class="agent-alerts" role="alert" aria-live="assertive" aria-atomic="true"></div>
    <form id="composer" class="agent-composer">
      <div class="agent-modes" role="group" aria-label="Режим работы">${modes}</div>
      <div id="attachments" class="agent-attachments" hidden aria-label="Вложения"></div>
      <div class="agent-composer-row">
        <label class="agent-sr" for="prompt">Задача агенту</label>
        <textarea id="prompt" rows="1" placeholder="Опишите задачу…" aria-describedby="promptHint"></textarea>
        <span class="agent-sr" id="promptHint">Enter отправляет, Shift+Enter переносит строку.</span>
        <button class="agent-tool-btn" id="attach" type="button" title="Приложить файл" aria-label="Приложить файл">${icon('paperclip')}</button>
        <button class="agent-send" id="send" type="submit" title="Отправить" aria-label="Отправить">${icon('paper-plane-tilt')}</button>
      </div>
      <div class="agent-models" role="group" aria-label="Модели">
        <label class="agent-model" for="modelAgent">
          <span class="agent-model-label">Агент</span>
          <select id="modelAgent" class="agent-select" aria-label="Модель агента"></select>
        </label>
        <label class="agent-model" for="modelCompletion">
          <span class="agent-model-label">Tab</span>
          <select id="modelCompletion" class="agent-select" aria-label="Модель tab-автодополнения"></select>
        </label>
        <label class="agent-model" for="effort">
          <span class="agent-model-label">Усилие</span>
          <select id="effort" class="agent-select" aria-label="Усилие рассуждения модели">${efforts}</select>
        </label>
      </div>
    </form>
  </div>
  <script nonce="${nonce}" type="module" src="${scriptHref}"></script>
</body>
</html>`;
}

export const __agentHtmlTest = { MODES, EFFORTS, TOOL_GLYPH, toolGlyph };
