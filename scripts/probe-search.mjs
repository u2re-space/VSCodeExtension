/**
 * The probe of the search.
 *
 * The probe runs the search of the editor with the arguments of a model and prints the
 * answer of it — the search is the tool the model uses to find its way in the project,
 * and an answer of "0 совпадений" sends it in circles.
 *
 *   node scripts/probe-search.mjs [folder]
 */
import fs from 'node:fs';
import path from 'node:path';

import { createWorkspaceIo, executeProcessing } from '../src/agent/processing.mjs';

const folder = process.argv[2] || process.cwd();

const vscode = {
    Uri: {
        file: (p) => ({ fsPath: p, scheme: 'file', path: p.replace(/\\/g, '/') }),
        joinPath: (base, ...parts) => ({
            fsPath: path.join(base.fsPath, ...parts),
            scheme: base.scheme,
            path: path.join(base.fsPath, ...parts).replace(/\\/g, '/'),
        }),
    },
    workspace: {
        workspaceFolders: [{ uri: { fsPath: folder, scheme: 'file' } }],
        textDocuments: [],
        fs: {
            async stat(uri) {
                const st = fs.statSync(uri.fsPath);
                return { type: st.isDirectory() ? 2 : 1, size: st.size, ctime: 0, mtime: 0 };
            },
            async readDirectory(uri) {
                return fs.readdirSync(uri.fsPath, { withFileTypes: true })
                    .map((entry) => {
                        let type = 0;
                        try {
                            const st = fs.lstatSync(path.join(uri.fsPath, entry.name));
                            type = st.isSymbolicLink() ? 64 : (st.isDirectory() ? 2 : 1);
                        } catch {
                            type = 0;
                        }
                        return [entry.name, type];
                    });
            },
            async readFile(uri) {
                return fs.readFileSync(uri.fsPath);
            },
        },
    },
};

const io = createWorkspaceIo(vscode, folder);

const cases = [
    { query: 'salon-menu' },
    { query: 'salon-menu', path: 'src' },
    { query: 'menu', path: 'src', glob: '*.tsx' },
    { query: 'menu', path: 'src', glob: '**/*.tsx' },
    { query: 'menu', path: 'src/components/menu' },
    { query: 'menu', path: 'src', glob: '*.scss' },
];

for (const args of cases) {
    const result = await executeProcessing({ name: 'search_files', args }, io);
    const output = String(result?.output ?? '');
    console.log(`search_files(${JSON.stringify(args)})`);
    console.log(`  the summary: ${result?.summary ?? ''}`);
    console.log(`  the error:   ${result?.error ?? ''}`);
    console.log(`  the head:    ${output.split('\n').slice(0, 2).join(' | ').slice(0, 150)}`);
    console.log('');
}
