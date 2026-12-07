import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'test/**/*.test.js',
	// The tests of the Manager View ask the file service of the editor about the
	// workspace — so the editor is opened with it. The workspace may be named by the
	// environment: the house has two of them, and both keep their projects behind a
	// link.
	workspaceFolder: process.env.VEXT_TEST_WORKSPACE || process.cwd(),
});
