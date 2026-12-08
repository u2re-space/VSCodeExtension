/**
 * The probe of the balance of a file.
 *
 * The probe parses the file line by line and says the line where the parser stops
 * accepting it. The balance of the brackets is found by trying to close the block at
 * every line.
 *
 *   node scripts/probe-balance.mjs <file>
 */
import fs from 'node:fs';
import vm from 'node:vm';

const file = process.argv[2];
const lines = fs.readFileSync(file, 'utf8').split('\n');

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

// The file as a whole.
if (parses(lines.join('\n'))) {
    console.log('the file parses');
    process.exit(0);
}

// The prefix that stops parsing: the blocks are cut at their end.
let cut = lines.length;
while (cut > 0) {
    const text = lines.slice(0, cut).join('\n');
    if (parses(text)) {
        console.log(`the prefix of ${cut} lines parses — the mistake is at the line ${cut + 1}`);
        console.log(`  ${lines[cut]}`);
        break;
    }
    cut -= 1;
    if (cut === 0) {
        console.log('no prefix parses');
    }
}
