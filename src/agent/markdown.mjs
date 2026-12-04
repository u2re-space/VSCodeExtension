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
        html = marked.parse(source, { async: false, breaks: true, gfm: true });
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
