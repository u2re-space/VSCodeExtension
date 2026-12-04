/**
 * @file scripts/check-webview.mjs
 * @module scripts/check-webview
 * @purpose The check of the scripts of the webviews.
 *
 *   The scripts of the webviews run in the page of the editor, not in the host of it: a
 *   syntax error in one of them breaks the panel of the editor, and no unit test sees it
 *   — the tests of the extension never load the page.
 *
 *   So the scripts are parsed here — by the bundler of the extension, the same parser
 *   that ships them — and the check fails the build when one of them does not hold.
 *
 * @depends esbuild
 * @usedBy none
 * @exports main
 * @ai.tags check, webview, script
 * @ai.hint io
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

/** The scripts of the webviews: the page of the editor loads them as modules. */
const SCRIPTS = ['icons/agent.mjs', 'icons/actions.mjs'];

const main = async () => {
    const failures = [];
    for (const relative of SCRIPTS) {
        const file = path.join(root, relative);
        let source = '';
        try {
            source = await fs.readFile(file, 'utf8');
        } catch (error) {
            failures.push(`${relative}: ${error?.message ?? String(error)}`);
            continue;
        }
        try {
            // The parser of the bundler of the extension: the same one that ships the
            // script to the page of the editor.
            await esbuild.transform(source, { loader: 'js', format: 'esm', sourcefile: file });
        } catch (error) {
            const message = error?.errors?.[0]?.text ?? error?.message ?? String(error);
            failures.push(`${relative}: ${message}`);
        }
    }
    if (failures.length) {
        console.error('The scripts of the webviews do not parse:');
        for (const failure of failures) {
            console.error(`- ${failure}`);
        }
        process.exitCode = 1;
        return;
    }
    console.log(`[check-webview] ${SCRIPTS.length} scripts parse.`);
};

await main();
