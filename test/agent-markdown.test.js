/**
 * @file test/agent-markdown.test.js
 * @module test/agent-markdown
 * @purpose The markdown of the answer of the agent.
 *
 *   The answer of the agent is a document: the headings, the lists and the code are the
 *   way it thinks. The test checks two things — that the markdown becomes the elements
 *   of the page, and that the text of the model, which is not trusted, cannot run
 *   anything in the page.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, markdown, safety
 */

import assert from 'assert';

import { ALLOWED_TAGS, renderMarkdown } from '../src/agent/markdown.mjs';

/**
 * The document of the test.
 *
 * The tests of the extension run in the host of the editor — an Electron process, so it
 * has a DOM. When there is none, the module is checked in the browser instead
 * (`scripts/check-markdown.mjs`): the panel of the agent is a page of a webview, and
 * that is where the markdown really lands.
 */
const doc = globalThis.document ?? null;

suite('agent markdown', () => {
    // The tests of the DOM need a DOM: the host of the editor is an Electron process,
    // so it has one. When there is none, the module is checked in the browser instead
    // (`scripts/check-markdown.mjs`) — the panel of the agent is a page of a webview,
    // and that is where the markdown really lands.
    const withDom = doc ? test : test.skip;

    withDom('the markdown of the answer becomes the elements of the page', () => {
        const html = renderMarkdown('# Заголовок\n\n- один\n- два\n\n**жирно**', doc);
        // The parser writes the elements of the markdown.
        assert.match(html, /<h1>/);
        assert.match(html, /<ul>/);
        assert.match(html, /<li>/);
        assert.match(html, /<strong>/);
        assert.ok(ALLOWED_TAGS.includes('h1'));
        assert.ok(ALLOWED_TAGS.includes('ul'));
    });

    withDom('the text of the model cannot run anything in the page', () => {
        const html = renderMarkdown(
            '<script>window.__pwned = true;</script>\n\n<img src="x" onerror="window.__pwned = true">\n\n[плохая](javascript:window.__pwned=true)',
            doc,
        );
        // The script is gone.
        assert.doesNotMatch(html, /<script/i);
        // The handler of the event is gone.
        assert.doesNotMatch(html, /onerror/i);
        // The link with the scheme of a script is gone.
        assert.doesNotMatch(html, /javascript:/i);
    });

    test('an empty answer is nothing', () => {
        assert.strictEqual(renderMarkdown('', doc), '');
        assert.strictEqual(renderMarkdown('   ', doc), '');
        assert.strictEqual(renderMarkdown(null, doc), '');
    });

    withDom('the link of the answer keeps the scheme of a page', () => {
        const html = renderMarkdown('[страница](https://example.test/a)', doc);
        assert.match(html, /https:\/\/example\.test\/a/);
    });
});
