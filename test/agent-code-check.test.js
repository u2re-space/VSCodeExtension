/**
 * @file test/agent-code-check.test.js
 * @module test/agent-code-check
 * @purpose The check of a code file before it is written, as the editor holds it: a broken
 *          file is refused with the line of the mistake, a right file is written, `force`
 *          writes anything.
 *
 * @depends node:assert, src/agent/code-check
 * @ai.tags test, code, check, syntax
 */

import assert from 'assert';

import { checkCode, problemsText } from '../src/agent/code-check.mjs';

suite('the check of a code file', () => {
    test('a right file has no problems', () => {
        assert.deepStrictEqual(checkCode('a.json', '{"a": [1, 2]}').problems, []);
        assert.deepStrictEqual(checkCode('a.js', "const a = `x ${1 + 2}`;\nexport default a;\n").problems, []);
        assert.deepStrictEqual(checkCode('a.scss', "@use 'tokens';\n.a { color: red; }\n").problems, []);
        assert.deepStrictEqual(checkCode('A.astro', '---\nconst a = 1;\n---\n<p>{a}</p>\n').problems, []);
    });

    test('a broken file is named with its line', () => {
        const json = checkCode('a.json', '{\n  "a": 1,\n  "b":\n}');
        assert.strictEqual(json.problems.length, 1);
        assert.strictEqual(json.problems[0].line, 4);
        assert.match(problemsText(json.problems), /строка 4: JSON:/);
        const js = checkCode('a.js', 'function f() {\n  return 1;\n');
        assert.match(problemsText(js.problems), /строка 1: The \{ is not closed\./);
    });

    test('an @use of an ordinary CSS file is refused', () => {
        const scss = checkCode('a.scss', "@use '@fontsource/unbounded/700.css';\n");
        assert.strictEqual(scss.problems.length, 1);
        assert.match(scss.problems[0].message, /native CSS @import/);
    });

    test('a file of another kind is not checked', () => {
        assert.deepStrictEqual(checkCode('notes.md', '# {'), { checked: false, kind: null, problems: [] });
    });
});
