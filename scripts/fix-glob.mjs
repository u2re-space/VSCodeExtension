/**
 * The fix of the matcher of the globs.
 *
 * The matcher of the pattern of the files is anchored at the start and at the end, and
 * the double star of it became a prefix of the path — so the pattern with a double star
 * matched only the name of a file, and never the path of it. The model asked for the
 * files of the project, got "0 совпадений" with "просмотрено файлов: 0", and read the
 * files of it one by one until the budget of the turns was gone.
 *
 * The script replaces the function of the matcher in the file. The text of it is in
 * JSON, so the backslashes of the globs survive the trip.
 */
import fs from 'node:fs';

const file = process.argv[2] || 'src/agent/processing.mjs';
const source = fs.readFileSync(file, 'utf8');

const before = JSON.parse(process.argv[3]);
const after = JSON.parse(process.argv[4]);

if (!source.includes(before)) {
    console.error('the matcher was not found');
    process.exit(1);
}

fs.writeFileSync(file, source.replace(before, after));
console.log('the matcher is fixed');
