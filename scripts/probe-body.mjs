/**
 * The probe of the balance of the body of a function.
 *
 * The probe finds the line inside the body where the balance of the brackets breaks: it
 * tries to close the body at every line and takes the last line that parses.
 *
 *   node scripts/probe-body.mjs <file> <from> <to>
 */
import fs from 'node:fs';
import vm from 'node:vm';

const file = process.argv[2];
const from = Number(process.argv[3] || 1);
const to = Number(process.argv[4] || 0);
const lines = fs.readFileSync(file, 'utf8').split('\n');
const end = to || lines.length;

/**
 * Whether the text parses.
 *
 * @param {string} text
 * @returns {boolean}
 */
const parses = (text) => {
    try {
        new vm.SourceTextModule(text, { identifier: file });
        return true;
    } catch {
        return false;
    }
};

let last = -1;
for (let i = from; i <= end; i += 1) {
    const text = lines.slice(0, i).join('\n');
    if (parses(text)) {
        last = i;
        continue;
    }
    // The line broke it: the balance is broken there.
    console.log(`the line ${i} breaks the balance:`);
    for (let j = Math.max(from - 1, i - 4); j < Math.min(end, i + 2); j += 1) {
        console.log(`${j + 1}: ${lines[j]}`);
    }
    process.exit(0);
}

console.log(`the last line that parses is ${last}`);
