/**
 * @file test/wordpress.test.js
 * @module test/wordpress
 * @purpose The support of WordPress: the detection of a project, the commands of its
 *          kinds, the installer of the official skills and the list of the MCP servers.
 *
 * @depends none
 * @usedBy none
 * @exports none
 * @ai.tags test, wordpress
 */

import assert from 'assert';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { mkdtemp, writeFile, mkdir, rm } from 'fs/promises';

import { detectWordPress, projectHasFile, wordpressCommands } from '../src/views/wordpress.ts';
import {
    cloneDir,
    quoteShell,
    skillInstallCommands,
    wordpressMcpServer,
} from '../src/wordpress/wordpress.ts';
import {
    agentHome,
    readServers as readMcpServers,
    upsertServer as upsertMcpServer,
    writeServers as writeMcpServers,
} from '../src/mcp/servers.ts';

const require = createRequire(import.meta.url);
// @ts-ignore
const vscode = require('vscode');

/** A folder of the disk, seen by the editor. */
function uriOf(dir) {
    return vscode.Uri.file(dir);
}

suite('WordPress in the Manager View', () => {
    let root = '';

    suiteSetup(async () => {
        root = await mkdtemp(path.join(os.tmpdir(), 'vext-wp-'));
    });

    suiteTeardown(async () => {
        if (root) { await rm(root, { recursive: true, force: true }); }
    });

    test('a theme is a theme by its header', async () => {
        const dir = path.join(root, 'theme');
        await mkdir(dir, { recursive: true });
        await writeFile(
            path.join(dir, 'style.css'),
            '/*\nTheme Name: Coffee Shop\nVersion: 0.1.0\nText Domain: coffee-shop\n*/\n',
            'utf8'
        );
        assert.equal(await detectWordPress(vscode, uriOf(dir)), 'theme');
    });

    test('a stylesheet without the header is not a theme', async () => {
        const dir = path.join(root, 'not-a-theme');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'style.css'), 'body { color: red; }\n', 'utf8');
        assert.equal(await detectWordPress(vscode, uriOf(dir)), null);
    });

    test('a plugin is a plugin by its header', async () => {
        const dir = path.join(root, 'plugin');
        await mkdir(dir, { recursive: true });
        await writeFile(
            path.join(dir, 'coffee-shop.php'),
            '<?php\n/**\n * Plugin Name: Coffee Shop\n * Version: 0.1.0\n */\n',
            'utf8'
        );
        assert.equal(await detectWordPress(vscode, uriOf(dir)), 'plugin');
    });

    test('the header of a plugin is found without the docblock too', async () => {
        const dir = path.join(root, 'plugin-plain');
        await mkdir(dir, { recursive: true });
        await writeFile(
            path.join(dir, 'coffee-shop.php'),
            '<?php\n/*\nPlugin Name: Coffee Shop\nVersion: 0.1.0\n*/\n',
            'utf8'
        );
        assert.equal(await detectWordPress(vscode, uriOf(dir)), 'plugin');
    });

    test('a block is a block by its contract', async () => {
        const dir = path.join(root, 'block');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'block.json'), '{"apiVersion":3,"name":"a/a"}\n', 'utf8');
        assert.equal(await detectWordPress(vscode, uriOf(dir)), 'block');
    });

    test('a site is a site by the core of WordPress', async () => {
        const dir = path.join(root, 'site');
        await mkdir(path.join(dir, 'wp-includes'), { recursive: true });
        await writeFile(path.join(dir, 'wp-load.php'), '<?php\n', 'utf8');
        assert.equal(await detectWordPress(vscode, uriOf(dir)), 'core');
    });

    test('a folder of nothing is not a project of WordPress', async () => {
        const dir = path.join(root, 'plain');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'index.js'), 'export {};\n', 'utf8');
        assert.equal(await detectWordPress(vscode, uriOf(dir)), null);
    });

    test('the file of a project is asked by its name', async () => {
        const dir = path.join(root, 'with-manifest');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'composer.json'), '{}\n', 'utf8');
        assert.equal(await projectHasFile(vscode, uriOf(dir), 'composer.json'), true);
        assert.equal(await projectHasFile(vscode, uriOf(dir), 'package.json'), false);
    });
});

suite('The commands of a project of WordPress', () => {
    test('the build of a block is the build of the editor of the blocks', () => {
        const commands = wordpressCommands('block', true, false);
        assert.deepEqual(commands.build, ['npm run build']);
        assert.deepEqual(commands.dev, ['npm run start']);
    });

    test('the dev of a theme is the environment of WordPress', () => {
        const commands = wordpressCommands('theme', false, true);
        assert.deepEqual(commands.dev, ['wp-env start']);
        assert.deepEqual(commands.install, ['composer install']);
        assert.deepEqual(commands.test, ['composer run lint']);
    });

    test('a theme without composer has no command of composer', () => {
        const commands = wordpressCommands('plugin', false, false);
        assert.deepEqual(commands.install, []);
        assert.deepEqual(commands.test, []);
    });

    test('the site is run by the tools of WordPress', () => {
        const commands = wordpressCommands('core', false, false);
        assert.deepEqual(commands.dev, ['wp server']);
    });
});

suite('The official skills of WordPress', () => {
    test('the commands build the packs and put them where the house reads them', () => {
        const commands = skillInstallCommands('C:\\Projects\\Site', 'C:\\Temp\\wp');
        assert.match(commands[0], /git clone --depth 1 https:\/\/github\.com\/WordPress\/agent-skills\.git/);
        assert.match(commands[2], /skillpack-build\.mjs --clean --targets=[^\s]*antigravity/);
        assert.match(commands[3], /skillpack-install\.mjs --dest=/);
        // The `antigravity` target writes `.agents/skills` — the folder the house reads.
        assert.match(commands[2], /antigravity/);
    });

    test('the chosen skills are named in the installer', () => {
        const commands = skillInstallCommands('/tmp/site', '/tmp/wp', ['wp-plugin-development']);
        assert.match(commands[3], /--skills=wp-plugin-development/);
    });

    test('the path of a project with a space stays whole', () => {
        const quoted = quoteShell('C:\\Program Files\\Site');
        assert.ok(quoted.includes('"') || quoted.includes("'"));
        assert.ok(quoted.includes('Program Files'));
    });

    test('the clone goes into the temp of the house', () => {
        const dir = cloneDir(() => '');
        assert.ok(dir.includes('wordpress-agent-skills'));
    });
});

suite('The MCP of a live WordPress', () => {
    test('the Playground needs nothing but the program', () => {
        const server = wordpressMcpServer('playground', {});
        assert.equal(server.command, 'npx');
        assert.deepEqual(server.args, ['-y', '@wp-playground/mcp']);
    });

    test('the remote site goes through the proxy of Automattic', () => {
        const server = wordpressMcpServer('remote', { url: 'https://site.com/wp-json/mcp/mcp-adapter-default-server' });
        assert.deepEqual(server.args, ['-y', '@automattic/mcp-wordpress-remote']);
        assert.equal(server.env.WP_API_URL, 'https://site.com/wp-json/mcp/mcp-adapter-default-server');
        assert.equal(server.env.OAUTH_ENABLED, 'true');
    });

    test('the application password is the way of the basic auth', () => {
        const server = wordpressMcpServer('local', { url: 'http://localhost/wp-json/mcp/x', username: 'admin', password: 'secret' });
        assert.equal(server.env.WP_API_USERNAME, 'admin');
        assert.equal(server.env.WP_API_PASSWORD, 'secret');
        assert.equal(server.env.OAUTH_ENABLED, 'false');
    });

    test('the list of the servers keeps the others and replaces the same name', () => {
        const servers = upsertMcpServer([{ name: 'other', command: 'x' }], { name: 'wordpress-remote', command: 'npx' });
        assert.equal(servers.length, 2);
        const again = upsertMcpServer(servers, { name: 'wordpress-remote', command: 'npx2' });
        assert.equal(again.length, 2);
        assert.equal(again.find((item) => item.name === 'wordpress-remote').command, 'npx2');
    });

    test('the file of the servers of MCP is read and written whole', async () => {
        const dir = await mkdtemp(path.join(os.tmpdir(), 'vext-mcp-'));
        try {
            const file = path.join(dir, 'mcp.json');
            assert.deepEqual(await readMcpServers(file), { servers: [], broken: false });
            await writeMcpServers(file, [{ name: 'a', command: 'x' }]);
            const read = await readMcpServers(file);
            assert.equal(read.broken, false);
            assert.equal(read.servers.length, 1);
            await writeFile(file, '{ broken', 'utf8');
            assert.equal((await readMcpServers(file)).broken, true);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('the home of the server is the home of the package', () => {
        const home = agentHome({ AI_SERVE_HOME: 'C:\\Users\\u\\.ai-serve' });
        assert.equal(home, 'C:\\Users\\u\\.ai-serve');
        assert.ok(agentHome({}).includes('.ai-serve'));
    });
});
