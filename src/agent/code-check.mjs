/**
 * @file src/agent/code-check.mjs
 * @module agent/code-check
 * @purpose The check of a code file before it is written — the copy of the house for the
 *          editor, which cannot import the shared package (`@u2ai/shared` is not a
 *          dependency of the extension: the panel bundle must stay small).
 *
 *   The editor holds `write_file` for the agent, and a tool that writes anything lets a
 *   broken file into the project: the build fails on it later, and a turn of the agent is
 *   spent on it. So the text is checked before the bytes are written, and the answer of
 *   the tool names the line of every mistake.
 *
 *   The rules are the rules of `@u2ai/shared/code-check`: JSON, the brackets and the
 *   strings of JS/TS/CSS/SCSS, the blocks of `.astro`/`.svelte`, and the mistakes of Sass
 *   (`@use` of an ordinary CSS file, a name that begins with a digit).
 *
 * @depends none
 * @usedBy agent/processing
 * @exports checkCode, problemsText
 * @ai.tags code, check, syntax, validation
 * @ai.hint pure
 */

/** The kinds of a file by its name. */
function kindOf(rel) {
    const name = String(rel ?? '').toLowerCase();
    if (name.endsWith('.json')) {return 'json';}
    if (/\.(?:mjs|cjs|js|jsx|ts|tsx|mts|cts)$/.test(name)) {return 'js';}
    if (name.endsWith('.scss') || name.endsWith('.sass')) {return 'scss';}
    if (name.endsWith('.css')) {return 'css';}
    if (name.endsWith('.svelte') || name.endsWith('.astro') || name.endsWith('.vue')) {return 'markup';}
    return null;
}

/** The word before a `/` that makes it a regular expression and not a division. */
const REGEX_KEYWORDS = new Set([
    'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do', 'else', 'yield', 'await', 'throw',
]);

/** The characters after which a `/` opens a regular expression. */
const REGEX_AFTER = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);

/**
 * Scan the brackets, the strings and the comments of a text.
 *
 * @param {string} text
 * @param {{ regex?: boolean, jsx?: boolean, lineOffset?: number }} [options]
 * @returns {{ line: number, message: string }[]}
 */
function scanBrackets(text, { regex = false, jsx = false, lineOffset = 0 } = {}) {
    const source = String(text ?? '');
    const problems = [];
    const stack = [];
    let line = 1 + lineOffset;
    let last = '';
    let lastWord = '';
    let index = 0;

    const at = (position) => (position < source.length ? source[position] : '');

    while (index < source.length) {
        const char = source[index];
        const next = at(index + 1);

        if (char === '/' && next === '/') {
            while (index < source.length && source[index] !== '\n') {index += 1;}
            continue;
        }
        if (char === '/' && next === '*') {
            const start = line;
            index += 2;
            let closed = false;
            while (index < source.length) {
                if (source[index] === '\n') {line += 1;}
                if (source[index] === '*' && at(index + 1) === '/') {
                    index += 2;
                    closed = true;
                    break;
                }
                index += 1;
            }
            if (!closed) {problems.push({ line: start, message: 'The comment /* is not closed.' });}
            continue;
        }

        if (char === "'" || char === '"') {
            const start = line;
            index += 1;
            let closed = false;
            while (index < source.length) {
                const item = source[index];
                if (item === '\n') {break;}
                if (item === '\\') { index += 2; continue; }
                if (item === char) { index += 1; closed = true; break; }
                index += 1;
            }
            if (!closed && !jsx) {problems.push({ line: start, message: `The string ${char}…${char} is not closed.` });}
            last = char;
            lastWord = '';
            continue;
        }

        if (char === '`') {
            const start = line;
            index += 1;
            let closed = false;
            while (index < source.length) {
                const item = source[index];
                if (item === '\n') {line += 1;}
                if (item === '\\') { index += 2; continue; }
                if (item === '`') { index += 1; closed = true; break; }
                if (item === '$' && at(index + 1) === '{') {
                    stack.push({ char: '{', line, template: true });
                    index += 2;
                    break;
                }
                index += 1;
            }
            if (!closed && !stack.some((item) => item.template)) {
                problems.push({ line: start, message: 'The template literal `…` is not closed.' });
            }
            last = '`';
            lastWord = '';
            continue;
        }

        if (regex && char === '/') {
            const opensRegex = REGEX_AFTER.has(last) || REGEX_KEYWORDS.has(lastWord);
            if (opensRegex) {
                const after = index + 1;
                let cursor = after;
                let inClass = false;
                let closed = false;
                let broke = false;
                while (cursor < source.length) {
                    const item = source[cursor];
                    if (item === '\n') { broke = true; break; }
                    if (item === '\\') { cursor += 2; continue; }
                    if (item === '[') {inClass = true;}
                    else if (item === ']') {inClass = false;}
                    else if (item === '/' && !inClass) { cursor += 1; closed = true; break; }
                    cursor += 1;
                }
                if (!broke && closed) {
                    index = cursor;
                    last = '/';
                    lastWord = '';
                    continue;
                }
                index = after;
            }
        }

        if (char === '\n') {
            line += 1;
            index += 1;
            continue;
        }

        if (char === '(' || char === '[' || char === '{') {
            stack.push({ char, line });
            last = char;
            lastWord = '';
            index += 1;
            continue;
        }
        if (char === ')' || char === ']' || char === '}') {
            const opened = stack.pop();
            const pair = char === ')' ? '(' : char === ']' ? '[' : '{';
            if (!opened) {
                problems.push({ line, message: `The closing ${char} has nothing to close.` });
            } else if (opened.char !== pair) {
                problems.push({ line, message: `The closing ${char} closes ${opened.char} of the line ${opened.line}.` });
            }
            if (opened?.template && char === '}') {
                let closed = false;
                while (index + 1 < source.length) {
                    index += 1;
                    const item = source[index];
                    if (item === '\n') {line += 1;}
                    if (item === '\\') { index += 1; continue; }
                    if (item === '`') { index += 1; closed = true; break; }
                    if (item === '$' && at(index + 1) === '{') {
                        stack.push({ char: '{', line, template: true });
                        index += 2;
                        break;
                    }
                }
                if (!closed && !stack.some((item) => item.template)) {
                    problems.push({ line, message: 'The template literal `…` is not closed.' });
                }
                last = '`';
                lastWord = '';
                continue;
            }
            last = char;
            lastWord = '';
            index += 1;
            continue;
        }

        if (/[A-Za-z_$]/.test(char)) {
            let end = index + 1;
            while (end < source.length && /[\w$]/.test(source[end])) {end += 1;}
            lastWord = source.slice(index, end);
            last = source[end - 1];
            index = end;
            continue;
        }
        if (/\s/.test(char)) {
            index += 1;
            continue;
        }
        last = char;
        lastWord = '';
        index += 1;
    }

    for (const opened of stack) {
        problems.push({ line: opened.line, message: `The ${opened.char} is not closed.` });
    }
    return problems;
}

/** Where a JSON text breaks. */
function jsonBreak(source) {
    let index = 0;
    const fail = (message) => ({ index: Math.min(index, source.length), message });
    const shown = () => JSON.stringify(source[index] ?? 'the end');
    const space = () => { while (index < source.length && /\s/.test(source[index])) {index += 1;} };
    const string = () => {
        index += 1;
        while (index < source.length) {
            const char = source[index];
            if (char === '\\') { index += 2; continue; }
            if (char === '"') { index += 1; return null; }
            if (char === '\n') {return fail('The string is not closed.');}
            index += 1;
        }
        return fail('The string is not closed.');
    };
    const value = () => {
        space();
        const char = source[index];
        if (char === '{') {
            index += 1;
            space();
            if (source[index] === '}') { index += 1; return null; }
            for (;;) {
                space();
                if (source[index] !== '"') {return fail(`The name of a property is expected, got ${shown()}.`);}
                const name = string();
                if (name) {return name;}
                space();
                if (source[index] !== ':') {return fail(`A colon is expected, got ${shown()}.`);}
                index += 1;
                const inner = value();
                if (inner) {return inner;}
                space();
                if (source[index] === ',') { index += 1; continue; }
                if (source[index] === '}') { index += 1; return null; }
                return fail(`A comma or a closing brace is expected, got ${shown()}.`);
            }
        }
        if (char === '[') {
            index += 1;
            space();
            if (source[index] === ']') { index += 1; return null; }
            for (;;) {
                const inner = value();
                if (inner) {return inner;}
                space();
                if (source[index] === ',') { index += 1; continue; }
                if (source[index] === ']') { index += 1; return null; }
                return fail(`A comma or a closing bracket is expected, got ${shown()}.`);
            }
        }
        if (char === '"') {return string();}
        const number = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(index));
        if (number && number[0].length) { index += number[0].length; return null; }
        for (const word of ['true', 'false', 'null']) {
            if (source.startsWith(word, index)) { index += word.length; return null; }
        }
        return fail(`A value is expected, got ${shown()}.`);
    };
    const broken = value();
    if (broken) {return broken;}
    space();
    if (index < source.length) {return fail(`Something is after the value: ${shown()}.`);}
    return null;
}

/** The problems of Sass that a scan of the brackets does not see. */
function scssProblems(text, lineOffset = 0) {
    const problems = [];
    String(text ?? '').split('\n').forEach((row, index) => {
        const line = index + 1 + lineOffset;
        const load = /@(use|forward)\s+['"]([^'"]+)['"]/.exec(row);
        if (load && /\.css(?:['"]|$|\?)/.test(load[2])) {
            problems.push({
                line,
                message: `@${load[1]} cannot load the ordinary CSS file '${load[2]}': a CSS file is not a module of Sass. Load it with the native CSS @import (in bypass of the compiler), and keep @use for the modules of SCSS.`,
            });
        }
        const named = /@(mixin|function|keyframes|include)\s+(\d[\w-]*)/.exec(row);
        if (named) {
            problems.push({ line, message: `The name of the @${named[1]} may not begin with a digit: ${named[2]}.` });
        }
    });
    return problems;
}

/** The blocks `<script>` and `<style>` of a file of markup, with the line they begin at. */
function blocksOf(text) {
    const out = [];
    const source = String(text ?? '');
    const pattern = /<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
    let match = pattern.exec(source);
    while (match) {
        const line = source.slice(0, match.index).split('\n').length;
        out.push({ kind: match[1].toLowerCase(), text: match[2], line });
        match = pattern.exec(source);
    }
    return out;
}

/**
 * Check a code file before it is written.
 *
 * @param {string} rel the path of the file (the kind is taken from the name)
 * @param {string} text the text that is about to be written
 * @returns {{ checked: boolean, kind: string|null, problems: { line: number, message: string }[] }}
 * @exports
 * @ai.hint pure
 */
export function checkCode(rel, text) {
    const kind = kindOf(rel);
    if (!kind) {
        return { checked: false, kind: null, problems: [] };
    }
    if (kind === 'json') {
        const source = String(text ?? '');
        try {
            JSON.parse(source);
            return { checked: true, kind, problems: [] };
        } catch {
            const broken = jsonBreak(source);
            if (!broken) {return { checked: true, kind, problems: [{ line: 1, message: 'JSON: the text is not valid JSON.' }] };}
            return { checked: true, kind, problems: [{ line: source.slice(0, broken.index).split('\n').length, message: `JSON: ${broken.message}` }] };
        }
    }
    if (kind === 'js') {
        const jsx = /\.(?:jsx|tsx)$/i.test(String(rel ?? ''));
        return { checked: true, kind, problems: scanBrackets(text, { regex: true, jsx }) };
    }
    if (kind === 'scss' || kind === 'css') {
        const problems = scanBrackets(text, { regex: false });
        if (kind === 'scss') {problems.push(...scssProblems(text));}
        return { checked: true, kind, problems };
    }
    const problems = [];
    for (const block of blocksOf(text)) {
        if (block.kind === 'script') {
            problems.push(...scanBrackets(block.text, { regex: true, jsx: true, lineOffset: block.line - 1 }));
        } else {
            problems.push(...scanBrackets(block.text, { regex: false, lineOffset: block.line - 1 }));
            problems.push(...scssProblems(block.text, block.line - 1));
        }
    }
    return { checked: true, kind, problems };
}

/**
 * The problems as the text of an answer of a tool.
 * @param {{ line: number, message: string }[]} problems
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function problemsText(problems) {
    return (Array.isArray(problems) ? problems : [])
        .map((problem) => `строка ${problem.line}: ${problem.message}`)
        .join('\n');
}
