/**
 * @file src/agent/markdown.mjs
 * @module agent/markdown
 * @purpose The markdown of the answer of the agent.
 *
 *   The agent answers in markdown: the headings, the lists, the tables and the code are
 *   the way it thinks. The panel showed them as plain text — a wall of asterisks and
 *   pipes. So the text of the answer goes through the markdown parser and lands in the
 *   page as the elements of it.
 *
 *   The **safety** of the page comes first: the text of the model is not trusted, so
 *   the HTML of it is cleaned before it goes into the page. The parser knows the tags of
 *   the markdown and writes them, and the cleaner takes away everything else — a script,
 *   an event of a handler, a `javascript:` link.
 *
 *   The parser is the one of the extension (`marked`), and it is **bundled** into the
 *   script of the panel: the page of the webview is a page of the browser, and it may
 *   not reach for the packages of the extension.
 *
 * @depends marked
 * @usedBy icons/agent.mjs
 * @exports renderMarkdown, ALLOWED_TAGS
 * @ai.tags markdown, html, safety
 * @ai.hint pure
 */

import { marked } from 'marked';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

// The languages of the code blocks that the agent writes most: the code of the web, the
// scripts and the styles. The whole catalog of the highlighter is 5 MB — and the panel
// is a page of the browser, so the bundle of it must stay small.
const LANGUAGES = Object.freeze({
    bash: 'bash',
    css: 'css',
    diff: 'diff',
    go: 'go',
    html: 'xml',
    ini: 'ini',
    java: 'java',
    javascript: 'javascript',
    json: 'json',
    jsx: 'javascript',
    markdown: 'markdown',
    php: 'php',
    powershell: 'powershell',
    python: 'python',
    ruby: 'ruby',
    rust: 'rust',
    scss: 'scss',
    shell: 'bash',
    sql: 'sql',
    tsx: 'typescript',
    typescript: 'typescript',
    xml: 'xml',
    yaml: 'yaml',
});

// The languages are registered once: the names of the model are the aliases of them.
for (const [name, module] of Object.entries({
    bash,
    css,
    diff,
    go,
    ini,
    java,
    javascript,
    json,
    markdown,
    php,
    powershell,
    python,
    ruby,
    rust,
    scss,
    sql,
    typescript,
    xml,
    yaml,
})) {
    hljs.registerLanguage(name, module.default ?? module);
}
/**
 * The name of the language of a block of the code.
 *
 * The model names the language in the fence of the block: ```` ```js ````, and sometimes
 * in a longer form — `typescript`, `ts`. The aliases of the highlighter are the names
 * of it.
 *
 * @param {string} name
 * @returns {string} the name of the language, or an empty string
 */
export function languageOf(name) {
    const text = String(name ?? '').trim().toLowerCase();
    if (!text) {
        return '';
    }
    if (LANGUAGES[text]) {
        return LANGUAGES[text];
    }
    const known = hljs.getLanguage(text);
    return known ? text : '';
}

/**
 * The tags of the markdown that may land in the page.
 *
 * The list is closed on purpose: the text of the model may name a tag, and a tag that
 * is not in the list is taken away.
 */
export const ALLOWED_TAGS = Object.freeze([
    'a', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt',
    'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input', 'li', 'ol',
    'p', 'pre', 'q', 's', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table',
    'tbody', 'td', 'th', 'thead', 'tr', 'ul', 'kbd', 'mark', 'figure', 'figcaption',
    'label', 'time', 'var', 'wbr',
]);

/** The attributes of the tags that may stay. */
const ALLOWED_ATTRIBUTES = Object.freeze({
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'title', 'width', 'height'],
    input: ['type', 'checked', 'disabled'],
    td: ['colspan', 'rowspan', 'align'],
    th: ['colspan', 'rowspan', 'align', 'scope'],
    ol: ['start'],
    details: ['open'],
    div: ['class'],
    span: ['class'],
    code: ['class'],
    pre: ['class'],
});

/** The schemes of the links that may stay. */
const SAFE_SCHEME = /^(?:https?:|mailto:|tel:|#|\/|\.\/|\.\.\/)/i;

/**
 * The cleaner of the HTML.
 *
 * The text of the model is not trusted, so the HTML of it is walked and everything
 * that is not on the list is taken away. The walk is over the **nodes**: a text node
 * cannot hold a tag, and a comment cannot hold anything.
 *
 * @param {Node} node the node of the tree
 * @param {Document} doc the document of the page
 * @returns {Node} the node that may stay
 */
function clean(node, doc) {
    // The text is the text: the parser has already escaped it.
    if (node.nodeType === 3) {
        return node;
    }
    // The comment is nothing.
    if (node.nodeType !== 1) {
        return doc.createTextNode('');
    }
    const element = /** @type {Element} */ (node);
    const tag = element.tagName.toLowerCase();
    if (!ALLOWED_TAGS.includes(tag)) {
        // The tag is not known: its text stays, its markup goes.
        const fragment = doc.createDocumentFragment();
        for (const child of Array.from(element.childNodes)) {
            fragment.appendChild(clean(child, doc));
        }
        return fragment;
    }
    const allowed = ALLOWED_ATTRIBUTES[tag] ?? [];
    for (const attribute of Array.from(element.attributes)) {
        const name = attribute.name.toLowerCase();
        if (!allowed.includes(name)) {
            element.removeAttribute(attribute.name);
            continue;
        }
        if (name === 'href' || name === 'src') {
            const value = String(attribute.value ?? '').trim();
            // The scheme of the link is checked: a `javascript:` link is a script.
            if (!SAFE_SCHEME.test(value)) {
                element.removeAttribute(attribute.name);
            }
        }
    }
    // A link that opens a new page must not give it the window of the editor.
    if (tag === 'a' && element.getAttribute('target') === '_blank') {
        element.setAttribute('rel', 'noopener noreferrer');
    }
    for (const child of Array.from(element.childNodes)) {
        element.replaceChild(clean(child, doc), child);
    }
    return element;
}

/**
 * The highlighter of the code of the model.
 *
 * The code of the model is the way it writes the answer, and the answer is read by a
 * person. So the code is **highlighted** — the words of the language have their colours,
 * and the person reads the code at a glance.
 *
 * The highlighter never throws: a block of a language that it does not know stays as it
 * is.
 *
 * @param {string} code the text of the block
 * @param {string} language the name of the language
 * @returns {string} the HTML of the code, or an empty string
 */
function highlightCode(code, language) {
    const name = languageOf(language);
    if (!name) {
        return '';
    }
    try {
        return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
    } catch {
        return '';
    }
}

/**
 * The block of the code of the answer.
 *
 * The parser of the markdown writes the block of the code itself — so the code is
 * highlighted **here**: the words of the language get their classes, and the styles of
 * the theme give them their colours.
 *
 * The parser gives the **token** of the block, not the text of it: the text is the
 * `text` of the token, and the language is the `lang` of it.
 *
 * @param {object} token the token of the block
 * @returns {string} the HTML of the block
 */
function codeBlock(token) {
    const source = token ?? {};
    const text = typeof source.text === 'string' ? source.text : '';
    const language = typeof source.lang === 'string' ? source.lang : '';
    const done = highlightCode(text, language);
    const name = languageOf(language);
    const className = name ? `hljs language-${name}` : 'hljs';
    // The code of a language that the highlighter does not know stays as it is — but it
    // is escaped, because the text of the model is not trusted.
    const body = done || escapeHtml(text);
    return `<pre><code class="${className}">${body}</code></pre>\n`;
}

/**
 * The text of the model as the text of the page.
 *
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * The renderer of the parser: the block of the code is highlighted.
 *
 * The parser calls **every** method of the renderer, so the renderer must be the whole
 * of it — a partial object breaks the parse of the document.
 */
class CodeRenderer extends marked.Renderer {
    /**
     * The block of the code of the answer.
     *
     * @param {object} token the token of the block
     * @returns {string} the HTML of the block
     */
    code(token) {
        return codeBlock(token);
    }
}

/**
 * The answer of the agent as the HTML of the page.
 *
 * @param {string} text the text of the answer
 * @param {Document} [doc] the document of the page
 * @returns {string} the HTML
 */
export function renderMarkdown(text, doc = globalThis.document) {
    const source = String(text ?? '');
    if (!source.trim() || !doc) {
        return '';
    }
    let html = '';
    try {
        html = marked.parse(source, {
            async: false,
            breaks: true,
            gfm: true,
            // The code of the model is highlighted: the renderer of the parser writes
            // the block of the code, and it gives the words of it their colours.
            //
            // The renderer must be the **whole** of it — the parser calls every method
            // of it, so a partial object breaks the parse.
            renderer: new CodeRenderer(),
        });
    } catch {
        // The parser refused the text: it stays as it is.
        return '';
    }
    if (typeof html !== 'string') {
        return '';
    }
    // The tree of the HTML, and the cleaner over it.
    const holder = doc.createElement('div');
    holder.innerHTML = html;
    const fragment = doc.createDocumentFragment();
    for (const child of Array.from(holder.childNodes)) {
        fragment.appendChild(clean(child, doc));
    }
    const out = doc.createElement('div');
    out.appendChild(fragment);
    return out.innerHTML;
}
