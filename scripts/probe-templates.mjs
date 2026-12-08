/**
 * The probe of the templates of a file.
 *
 * The probe counts the backticks of the file and says where the odd one is: a template
 * that is never closed swallows the rest of the file, and the parser points at a line
 * far from the mistake.
 */
import fs from 'node:fs';

const file = process.argv[2];
const lines = fs.readFileSync(file, 'utf8').split('\n');

let open = false;
let startedAt = 0;
for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // The backticks of the line that are not inside a string.
    let inSingle = false;
    let inDouble = false;
    for (let j = 0; j < line.length; j += 1) {
        const ch = line[j];
        if (ch === '\\') {
            j += 1;
            continue;
        }
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            continue;
        }
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
            continue;
        }
        if (ch === '`' && !inSingle && !inDouble) {
            if (open) {
                open = false;
            } else {
                open = true;
                startedAt = i + 1;
            }
        }
    }
    if (open) {
        console.log(`the template opened at the line ${startedAt} is still open at the line ${i + 1}`);
        console.log(`  ${lines[startedAt - 1].trim()}`);
        console.log(`  ${line.trim()}`);
        break;
    }
}

if (!open) {
    console.log('the templates are all closed');
}
