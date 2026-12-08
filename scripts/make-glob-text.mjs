/**
 * The replacement of the matcher of the globs.
 *
 * The script builds the text of the function — old and new — and hands it to the fixer.
 * The text is in a JSON file, so the backslashes of the globs survive the trip.
 */
import fs from 'node:fs';

const before = [
    'function globMatcher(pattern) {',
    '    const text = String(pattern ?? \'\').trim();',
    '    if (!text) {',
    '        return null;',
    '    }',
    '    const body = text',
    '        .replace(/[.+^${}()|[\\]\\\\]/g, \'\\\\$&\')',
    '        .replace(/\\*\\*\\//g, \'(?:.*/)?\')',
    '        .replace(/\\*\\*/g, \'.*\')',
    '        .replace(/\\*/g, \'[^/]*\')',
    '        .replace(/\\?/g, \'[^/]\');',
    '    return new RegExp(`^${body}$`, \'i\');',
    '}',
].join('\n');

const after = [
    'function globMatcher(pattern) {',
    '    const text = String(pattern ?? \'\').trim();',
    '    if (!text) {',
    '        return null;',
    '    }',
    '    // The `**` is a placeholder first: the replacement of it must not be eaten by',
    '    // the replacement of the single `*`.',
    '    const body = text',
    '        .replace(/[.+^${}()|[\\]\\\\]/g, \'\\\\$&\')',
    '        .replace(/\\*\\*/g, \'\\u0000\')',
    '        .replace(/\\*/g, \'[^/]*\')',
    '        .replace(/\\?/g, \'[^/]\')',
    '        .replace(/\\u0000/g, \'.*\');',
    '    // The pattern is not anchored at the start: `**/*.tsx` must find',
    '    // `src/components/menu/menu.tsx`, and the `**` of it may be empty.',
    '    const head = body.startsWith(\'.*\') ? `^${body}` : `^(?:.*/)?${body}`;',
    '    return new RegExp(`${head}(?:/.*)?$`, \'i\');',
    '}',
].join('\n');

fs.writeFileSync('.glob-before.json', JSON.stringify(before));
fs.writeFileSync('.glob-after.json', JSON.stringify(after));
console.log('the texts are ready');
