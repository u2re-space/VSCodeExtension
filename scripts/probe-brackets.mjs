/**
 * The probe of the brackets of a block of the source.
 *
 * The probe counts the brackets of a block of the file, without the strings and the
 * comments — so an imbalance is seen at once.
 *
 *   node scripts/probe-brackets.mjs <file> [from] [to]
 */
import fs from 'node:fs';

const file = process.argv[2];
const from = Number(process.argv[3] || 1);
const to = Number(process.argv[4] || 0);

const lines = fs.readFileSync(file, 'utf8').split('\n');
const block = lines.slice(from - 1, to ? to : lines.length).join('\n');

/** The block without the strings, the comments and the templates. */
const clean = block
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/`(?:\\.|[^`\\])*`/g, 'T')
    .replace(/'(?:\\.|[^'\\])*'/g, 'S')
    .replace(/"(?:\\.|[^"\\])*"/g, 'D');

const counts = { round: 0, curly: 0, square: 0 };
const stack = [];
const pairs = { ')': '(', '}': '{', ']': '[' };
for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '(' || ch === '{' || ch === '[') {
        stack.push({ ch, at: i });
        if (ch === '(') counts.round += 1;
        if (ch === '{') counts.curly += 1;
        if (ch === '[') counts.square += 1;
        continue;
    }
    if (ch === ')' || ch === '}' || ch === ']') {
        const top = stack.pop();
        if (!top || top.ch !== pairs[ch]) {
            const upto = clean.slice(0, i).split('\n');
            console.log(`the mismatch at the line ${from + upto.length - 1}: ${ch} closes ${top ? top.ch : 'nothing'}`);
            break;
        }
        if (ch === ')') counts.round -= 1;
        if (ch === '}') counts.curly -= 1;
        if (ch === ']') counts.square -= 1;
    }
}
console.log('the counts:', JSON.stringify(counts));
console.log('the unclosed:', stack.length);
