/**
 * The probe of the syntax of a file.
 *
 * The probe parses the file with the parser of Node and says where it breaks. The
 * parser is the judge: it does not guess, and it names the place.
 *
 *   node scripts/probe-syntax.mjs <file>
 */
import fs from 'node:fs';
import vm from 'node:vm';

const file = process.argv[2];
const source = fs.readFileSync(file, 'utf8');

try {
    new vm.SourceTextModule(source, { identifier: file });
    console.log('the file parses');
} catch (error) {
    console.log(`the error: ${error.message}`);
    // The stack of the parser names the place.
    const stack = String(error.stack ?? '').split('\n').slice(1, 6);
    for (const line of stack) {
        console.log(`  ${line.trim()}`);
    }
}
