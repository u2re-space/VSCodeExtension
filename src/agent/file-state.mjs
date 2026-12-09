/**
 * @file src/agent/file-state.mjs
 * @module agent/file-state
 * @purpose The state of a file for the context of the model.
 *
 *   Запись файла — самая дорогая часть работы агента. И самая обидная: после неё
 *   модель **не знает**, что в файле. Старая строка «Перезаписан X (N байт)» говорит
 *   только, что запись случилась, — и следующая правка начинается с чтения, которое
 *   модель уже платила.
 *
 *   Здесь — кусок файла, который идёт в контекст модели вместе с записью:
 *
 *   - **после патча** — само изменённое место и несколько строк вокруг него: модель
 *     видит, что стало, и правит дальше без чтения;
 *   - **после перезаписи** — начало файла: столько, чтобы модель узнала свой файл;
 *   - **после провала** — то, что **там**: модель повторяет правку с точным текстом.
 *
 *   Кусок всегда **нумерован**: модель ссылается на строки, и номера должны быть
 *   те же, что и в файле.
 *
 *   Это — порт модуля `@u2ai/shared/fs-file-state`: расширение живёт своей жизнью и
 *   не тянет зависимость пакета, поэтому логика здесь повторена.
 *
 * @exports FRAGMENT_LIMIT, CONTEXT_LINES, fragmentOf, numberedLines, stateBlock
 * @ai.tags fs, context, tokens
 * @ai.hint pure
 */

/**
 * The potolok of the piece of the file that goes into the context.
 *
 * A piece is not a file: it is a **place**. A file of twenty thousand lines does not
 * fit into the context and is not needed: the model needs the place it changes.
 */
export const FRAGMENT_LIMIT = 8 * 1024;

/**
 * How many lines around the changed place go into the piece.
 */
export const CONTEXT_LINES = 12;

/**
 * The lines of a file, without the line ends.
 *
 * @param {string} text the text of the file
 * @returns {string[]}
 * @ai.hint pure
 */
function linesOf(text) {
    return String(text ?? '').split(/\r?\n/);
}

/**
 * The piece of a file that goes into the context of the model.
 *
 * Three ways to pick it:
 *
 *   - **the range** (`from`/`to`) — the lines of that range, and nothing more;
 *   - **the anchor** (`anchor`) — the lines around the place of that text;
 *   - **the head** — the beginning of the file: so the model knows what it wrote.
 *
 * The piece never exceeds the budget: a file that does not fit is cut, and the cut is
 * said out loud.
 *
 * @param {string} text the whole text of the file
 * @param {{ anchor?: string, from?: number, to?: number, budget?: number, around?: number }} [options]
 * @returns {{ lines: string[], from: number, to: number, total: number, whole: boolean, cut: boolean }}
 * @ai.hint pure
 */
export function fragmentOf(text, { anchor = '', from = 0, to = 0, budget = FRAGMENT_LIMIT, around = CONTEXT_LINES } = {}) {
    const all = linesOf(text);
    const total = all.length;
    const limit = Math.max(256, Number(budget) || FRAGMENT_LIMIT);
    const pad = Math.max(0, Number(around) || 0);

    const askedFrom = Number.isSafeInteger(from) && from > 0 ? from : 0;
    const askedTo = Number.isSafeInteger(to) && to >= askedFrom ? to : 0;
    if (askedFrom > 0) {
        const first = Math.min(askedFrom, total);
        const last = Math.min(Math.max(askedTo, askedFrom), total);
        return cut(all.slice(first - 1, last), first, last, total, limit);
    }

    const needle = String(anchor ?? '');
    if (needle) {
        const at = all.findIndex((line) => line.includes(needle));
        if (at >= 0) {
            const first = Math.max(1, at + 1 - pad);
            const last = Math.min(total, at + needle.split(/\r?\n/).length + pad);
            return cut(all.slice(first - 1, last), first, last, total, limit);
        }
    }

    return cut(all, 1, Math.min(total, 1 + pad * 4), total, limit);
}

/**
 * Cut the piece to the budget, and say that it was cut.
 *
 * @param {string[]} lines the lines of the piece
 * @param {number} from the first line of the piece, in the file
 * @param {number} to the last line of the piece, in the file
 * @param {number} total the count of the lines of the file
 * @param {number} limit the budget of the piece, in bytes
 * @returns {{ lines: string[], from: number, to: number, total: number, whole: boolean, cut: boolean }}
 * @ai.hint pure
 */
function cut(lines, from, to, total, limit) {
    let kept = lines;
    let bytes = Buffer.byteLength(kept.join('\n'), 'utf8');
    let wasCut = false;
    while (bytes > limit && kept.length > 1) {
        kept = kept.slice(0, Math.max(1, Math.floor(kept.length * (limit / bytes) * 0.9)));
        bytes = Buffer.byteLength(kept.join('\n'), 'utf8');
        wasCut = true;
    }
    return {
        lines: kept,
        from,
        to: wasCut ? from + kept.length - 1 : to,
        total,
        whole: !wasCut && kept.length === total,
        cut: wasCut,
    };
}

/**
 * The lines of a piece with their numbers.
 *
 * The numbers are the numbers of the **file**, not of the piece.
 *
 * @param {string[]} lines the lines of the piece
 * @param {number} from the first line of the piece, in the file
 * @returns {string}
 * @ai.hint pure
 */
export function numberedLines(lines, from = 1) {
    const list = Array.isArray(lines) ? lines : [];
    const width = String(from + list.length - 1).length;
    return list.map((line, index) => `${String(from + index).padStart(width)}| ${line}`).join('\n');
}

/**
 * The block of the state of a file for the context of the model.
 *
 * @param {{ path: string, text?: string, fragment?: object, title?: string, note?: string }} state
 * @returns {string}
 * @ai.hint pure
 */
export function stateBlock({ path = '', text = '', fragment = null, title = '', note = '' } = {}) {
    const piece = fragment ?? fragmentOf(text);
    const bytes = Buffer.byteLength(String(text ?? ''), 'utf8');
    const header = title || `Файл как он есть — ${path}`;
    const lines = [
        `## ${header} — ${path} (${piece.total} строк, ${bytes} байт)`,
    ];
    if (note) {
        lines.push('', note);
    }
    if (piece.cut) {
        lines.push('', `(показаны только строки ${piece.from}-${piece.to} из ${piece.total})`);
    }
    if (piece.lines.length) {
        lines.push('', numberedLines(piece.lines, piece.from));
    }
    return lines.join('\n');
}
