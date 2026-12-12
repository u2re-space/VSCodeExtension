/**
 * @file src/agent/diff.mjs
 * @module agent/diff
 * @purpose The difference of two texts, as the panel shows it: the lines that were added
 *          and removed, and the parts of a line that changed.
 *
 *   The panel shows what the agent wrote: a short piece of the difference at once, and the
 *   whole of it on demand. So the difference is a list of **rows** — the lines of the file
 *   with the mark of the change — and a row of a changed line carries the **parts** of it:
 *   the words that stayed, the words that were added, the words that were removed.
 *
 *   The module is universal: it has no Node.js and no browser in it, so the host of the
 *   extension and the page of the panel agree on what a difference is.
 *
 * @depends none
 * @usedBy agent/processing, agent/index, icons/agent
 * @exports MAX_DIFF_CELLS, MAX_ROW_CHARS, MAX_PART_TOKENS, CONTEXT_LINES, BRIEF_ROWS,
 *          diffLines, diffWords, buildPatch, briefRows
 * @ai.tags diff, patch, panel
 * @ai.hint pure
 */

/** The cap of the table of the alignment: above it the difference is coarse (blocks). */
export const MAX_DIFF_CELLS = 4_000_000;

/** The cap of the rows of one patch: a coarse difference of two big files stops here. */
export const MAX_PATCH_ROWS = 2000;

/** A row longer than this is cut: a minified bundle must not fill the panel. */
export const MAX_ROW_CHARS = 2000;

/** The cap of the tokens of a line: above it the parts of the line are not counted. */
export const MAX_PART_TOKENS = 1000;

/**
 * How many changed lines get their parts.
 *
 * The parts are the words of a line, and the count of them is a table of the tokens: a
 * block of a hundred thousand changed lines would cost a hundred thousand tables. The
 * short view of the panel is a few rows, and the first hundreds of them carry the words.
 */
export const MAX_PART_PAIRS = 400;

/** How many lines around a change a row of the context keeps. */
export const CONTEXT_LINES = 2;

/** How many rows the short view of the panel shows. */
export const BRIEF_ROWS = 8;

/**
 * The lines of a text. The translations of the lines are one kind, and the empty line
 * that a text ending with a line break leaves behind is not a line of the file. An empty
 * text has no lines at all — a new file must not show a removed line of nothing.
 * @param {string} text
 * @returns {string[]}
 * @ai.hint pure
 */
function splitLines(text) {
    const value = String(text ?? '').replace(/\r\n?/g, '\n');
    if (!value) {
        return [];
    }
    const lines = value.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    return lines;
}

/**
 * The tokens of a line: a word, a run of the spaces, a sign.
 * @param {string} text
 * @returns {string[]}
 * @ai.hint pure
 */
function tokensOf(text) {
    return String(text ?? '').match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}

/**
 * The pairs of the equal items of two lists: the longest common subsequence.
 *
 * `null` means the lists are too big for the table — the caller then says that the
 * difference is coarse, and shows the blocks as they are.
 *
 * @param {Array<string>} a
 * @param {Array<string>} b
 * @returns {Array<[number, number]>|null} the pairs of the indexes, or null
 * @ai.hint pure
 */
function align(a, b) {
    const n = a.length;
    const m = b.length;
    if (n * m > MAX_DIFF_CELLS) {
        return null;
    }
    const width = m + 1;
    const table = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            table[i * width + j] = a[i] === b[j]
                ? table[(i + 1) * width + j + 1] + 1
                : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
    }
    const pairs = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            pairs.push([i, j]);
            i += 1;
            j += 1;
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
            i += 1;
        } else {
            j += 1;
        }
    }
    return pairs;
}

/**
 * The difference of two texts by lines.
 *
 * The rows are in the order of the file: the lines that stayed (`ctx`), the lines that
 * were removed (`del`) and the lines that were added (`add`). The numbers of the lines of
 * both texts travel with the row, so the panel can show them.
 *
 * @param {string} before the text as it was
 * @param {string} after the text as it became
 * @returns {Array<{ kind: 'ctx'|'add'|'del', oldNo: number|null, newNo: number|null, text: string }>}
 * @exports
 * @ai.hint pure
 */
export function diffLines(before, after) {
    return lineRows(before, after).rows;
}

/**
 * The rows of the difference of two texts, and whether they are coarse.
 * @param {string} before
 * @param {string} after
 * @returns {{ rows: object[], coarse: boolean }}
 * @ai.hint pure
 */
function lineRows(before, after) {
    const a = splitLines(before);
    const b = splitLines(after);

    // The equal beginning and the equal end are not compared: a small edit in a big file
    // leaves a small middle, and the table of the alignment stays small.
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
        start += 1;
    }
    let endA = a.length - 1;
    let endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) {
        endA -= 1;
        endB -= 1;
    }

    const rows = [];
    for (let index = 0; index < start; index += 1) {
        rows.push({ kind: 'ctx', oldNo: index + 1, newNo: index + 1, text: a[index] });
    }

    const midA = a.slice(start, endA + 1);
    const midB = b.slice(start, endB + 1);
    const pairs = align(midA, midB);

    /**
     * The lines between two equal lines: what was removed, then what was added.
     * @param {number} fromA
     * @param {number} toA
     * @param {number} fromB
     * @param {number} toB
     * @returns {void}
     * @ai.hint pure
     */
    const emit = (fromA, toA, fromB, toB) => {
        for (let index = fromA; index < toA; index += 1) {
            rows.push({ kind: 'del', oldNo: start + index + 1, newNo: null, text: midA[index] });
        }
        for (let index = fromB; index < toB; index += 1) {
            rows.push({ kind: 'add', oldNo: null, newNo: start + index + 1, text: midB[index] });
        }
    };

    if (pairs) {
        let ai = 0;
        let bi = 0;
        for (const [i, j] of pairs) {
            emit(ai, i, bi, j);
            rows.push({ kind: 'ctx', oldNo: start + i + 1, newNo: start + j + 1, text: midA[i] });
            ai = i + 1;
            bi = j + 1;
        }
        emit(ai, midA.length, bi, midB.length);
    } else {
        // Too big for the table: the whole middle is one block. The difference is still
        // true, it is only not aligned line by line.
        emit(0, midA.length, 0, midB.length);
    }

    for (let index = endA + 1; index < a.length; index += 1) {
        rows.push({
            kind: 'ctx',
            oldNo: index + 1,
            newNo: endB + 1 + (index - endA),
            text: a[index],
        });
    }

    return { rows, coarse: pairs === null && midA.length + midB.length > 0 };
}

/**
 * The parts of a line that changed: the words that stayed, the words that were removed,
 * the words that were added.
 *
 * `null` when the lines have nothing in common, or when they are too long to be compared
 * token by token: the panel then shows the line as a whole.
 *
 * @param {string} before the line as it was
 * @param {string} after the line as it became
 * @returns {Array<{ kind: 'same'|'add'|'del', text: string }>|null}
 * @exports
 * @ai.hint pure
 */
export function diffWords(before, after) {
    const a = tokensOf(before);
    const b = tokensOf(after);
    if (!a.length || !b.length || a.length > MAX_PART_TOKENS || b.length > MAX_PART_TOKENS) {
        return null;
    }
    const pairs = align(a, b);
    if (!pairs) {
        return null;
    }
    const parts = [];
    /**
     * Add a part, merging it with the previous one of the same kind.
     * @param {'same'|'add'|'del'} kind
     * @param {string} text
     * @returns {void}
     * @ai.hint pure
     */
    const push = (kind, text) => {
        if (!text) {
            return;
        }
        const last = parts[parts.length - 1];
        if (last && last.kind === kind) {
            last.text += text;
            return;
        }
        parts.push({ kind, text });
    };
    let ai = 0;
    let bi = 0;
    for (const [i, j] of pairs) {
        for (let index = ai; index < i; index += 1) {
            push('del', a[index]);
        }
        for (let index = bi; index < j; index += 1) {
            push('add', b[index]);
        }
        push('same', a[i]);
        ai = i + 1;
        bi = j + 1;
    }
    for (let index = ai; index < a.length; index += 1) {
        push('del', a[index]);
    }
    for (let index = bi; index < b.length; index += 1) {
        push('add', b[index]);
    }
    // Nothing in common: the line was replaced whole, and the parts would only repeat it.
    if (!parts.some((part) => part.kind === 'same')) {
        return null;
    }
    return parts;
}

/**
 * Cut a row to the cap of the panel.
 *
 * The parts of a row are cut by the same measure as the text of a row without them: the
 * text of the row is the sum of its parts.
 * @param {object} row
 * @returns {object}
 * @ai.hint pure
 */
function cutRow(row) {
    if (!Array.isArray(row.parts)) {
        const text = row.text.length > MAX_ROW_CHARS ? `${row.text.slice(0, MAX_ROW_CHARS)}…` : row.text;
        return { ...row, text };
    }
    let left = MAX_ROW_CHARS;
    let cut = false;
    const parts = [];
    for (const part of row.parts) {
        if (left <= 0) {
            cut = true;
            break;
        }
        const piece = part.text.slice(0, left);
        if (piece.length < part.text.length) {
            cut = true;
        }
        left -= piece.length;
        parts.push({ kind: part.kind, text: piece });
    }
    if (cut && parts.length) {
        parts[parts.length - 1].text += '…';
    }
    return { ...row, text: parts.map((part) => part.text).join(''), parts };
}

/**
 * Mark the parts of the changed lines: a removed line and the added line after it are
 * one change, and the words of it are what the eye looks for.
 * @param {object[]} rows
 * @param {number} [budget] how many changed lines may get their parts
 * @returns {object[]}
 * @ai.hint pure
 */
function withParts(rows, budget = MAX_PART_PAIRS) {
    const out = rows.map((row) => ({ ...row }));
    let left = Number.isSafeInteger(budget) && budget > 0 ? budget : 0;
    for (let index = 0; index < out.length; index += 1) {
        if (out[index].kind !== 'del') {
            continue;
        }
        let end = index;
        while (end < out.length && out[end].kind === 'del') {
            end += 1;
        }
        let addEnd = end;
        while (addEnd < out.length && out[addEnd].kind === 'add') {
            addEnd += 1;
        }
        const pairs = Math.min(end - index, addEnd - end, left);
        left -= pairs;
        for (let k = 0; k < pairs; k += 1) {
            const removed = out[index + k];
            const added = out[end + k];
            const parts = diffWords(removed.text, added.text);
            if (parts) {
                removed.parts = parts.filter((part) => part.kind !== 'add');
                added.parts = parts.filter((part) => part.kind !== 'del');
            }
        }
        index = addEnd - 1;
    }
    return out;
}

/**
 * Keep the rows around the changes; the rest becomes a gap.
 * @param {object[]} rows
 * @param {number} context how many lines around a change stay
 * @returns {object[]}
 * @ai.hint pure
 */
function withContext(rows, context) {
    const keep = new Array(rows.length).fill(false);
    rows.forEach((row, index) => {
        if (row.kind === 'ctx') {
            return;
        }
        const from = Math.max(0, index - context);
        const to = Math.min(rows.length - 1, index + context);
        for (let k = from; k <= to; k += 1) {
            keep[k] = true;
        }
    });
    const out = [];
    let gap = 0;
    rows.forEach((row, index) => {
        if (keep[index]) {
            if (gap) {
                out.push({ kind: 'gap', oldNo: null, newNo: null, text: '', count: gap });
                gap = 0;
            }
            out.push(row);
            return;
        }
        gap += 1;
    });
    if (gap) {
        out.push({ kind: 'gap', oldNo: null, newNo: null, text: '', count: gap });
    }
    return out;
}

/**
 * The patch of one change of a file: what the panel shows.
 *
 * @param {{ path?: string, op?: 'create'|'overwrite'|'edit'|'delete', before?: string,
 *           after?: string, context?: number }} change
 *   `before` is the text as it was (an empty string for a new file), `after` is the text
 *   as it became (an empty string for a deleted file).
 * @returns {{ path: string, op: string, added: number, removed: number, binary: boolean,
 *   coarse: boolean, truncated: boolean, rows: object[] }} the rows of the whole patch, with
 *   the context; `truncated` says that the rows stopped at the cap of the patch
 * @exports
 * @ai.hint pure
 */
export function buildPatch({ path = '', op = 'edit', before = '', after = '', context = CONTEXT_LINES } = {}) {
    const beforeText = String(before ?? '');
    const afterText = String(after ?? '');
    const binary = beforeText.includes('\u0000') || afterText.includes('\u0000');
    if (binary) {
        // A binary file has no lines to show: the panel says what happened, and that is all.
        return {
            path: String(path ?? ''), op: String(op ?? 'edit'),
            added: 0, removed: 0, binary: true, coarse: false, truncated: false, rows: [],
        };
    }
    const { rows, coarse } = lineRows(beforeText, afterText);
    // A coarse difference is a block of lines: the words of a line say nothing there, and
    // the count of them would be a table per line.
    const marked = withParts(rows, coarse ? 0 : MAX_PART_PAIRS);
    const added = marked.filter((row) => row.kind === 'add').length;
    const removed = marked.filter((row) => row.kind === 'del').length;
    const around = withContext(marked, context).map(cutRow);
    return {
        path: String(path ?? ''),
        op: String(op ?? 'edit'),
        added,
        removed,
        binary: false,
        coarse,
        truncated: around.length > MAX_PATCH_ROWS,
        rows: around.length > MAX_PATCH_ROWS ? around.slice(0, MAX_PATCH_ROWS) : around,
    };
}

/**
 * The short view of a patch: the changed lines, without the context, and how many of them
 * stayed behind.
 * @param {{ rows?: object[] }} patch
 * @param {number} [maxRows] how many rows the short view shows
 * @returns {{ rows: object[], more: number }} the rows and the number of the rows left out
 * @exports
 * @ai.hint pure
 */
export function briefRows(patch, maxRows = BRIEF_ROWS) {
    const changed = (Array.isArray(patch?.rows) ? patch.rows : []).filter((row) => row.kind === 'add' || row.kind === 'del');
    const limit = Number.isSafeInteger(maxRows) && maxRows > 0 ? maxRows : BRIEF_ROWS;
    return { rows: changed.slice(0, limit), more: Math.max(0, changed.length - limit) };
}
