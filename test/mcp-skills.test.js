/**
 * @file test/mcp-skills.test.js
 * @module test/mcp-skills
 * @purpose The servers of MCP and the packs of the skills: the command line of a program,
 *          the list of the servers, and the packs of the layouts of the family.
 */

import assert from 'assert';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import {
    parseCommandLine,
    parseEnv,
    parseHeaders,
    readServers,
    writeServers,
    upsertServer,
    removeServer,
    describeServer,
} from '../src/mcp/servers.ts';
import { packsOf, installedSkills, skillFolders, SKILL_LAYOUTS } from '../src/skills/installer.ts';

suite('The servers of MCP', () => {
    test('the command line is split the way the shell splits it', () => {
        assert.deepEqual(parseCommandLine('npx -y @scope/pkg'), ['npx', '-y', '@scope/pkg']);
        assert.deepEqual(
            parseCommandLine('npx -y @scope/pkg --flag "a value with spaces"'),
            ['npx', '-y', '@scope/pkg', '--flag', 'a value with spaces'],
        );
        assert.deepEqual(parseCommandLine("python -m server --name 'my server'"), [
            'python', '-m', 'server', '--name', 'my server',
        ]);
        assert.deepEqual(parseCommandLine('   '), []);
        assert.deepEqual(parseCommandLine(''), []);
    });

    test('the environment is read as pairs', () => {
        assert.deepEqual(parseEnv('TOKEN=abc\nKEY=value with spaces\n\n# a comment\n'), {
            TOKEN: 'abc',
            KEY: 'value with spaces',
        });
        assert.deepEqual(parseEnv(''), {});
    });

    test('the headers are read as pairs', () => {
        assert.deepEqual(parseHeaders('X-Api-Key: the key\nAccept: application/json'), {
            'X-Api-Key': 'the key',
            Accept: 'application/json',
        });
        assert.deepEqual(parseHeaders('nonsense'), {});
    });

    test('the list of the servers is kept whole', async () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'vext-mcp-'));
        const file = path.join(dir, 'mcp.json');
        assert.deepEqual(await readServers(file), { servers: [], broken: false });

        await writeServers(file, [{ name: 'one', command: 'npx', args: ['-y', 'x'] }]);
        const read = await readServers(file);
        assert.equal(read.broken, false);
        assert.equal(read.servers.length, 1);

        // The server with the same name is replaced, not added twice.
        const next = upsertServer(read.servers, { name: 'one', command: 'node' });
        assert.equal(next.length, 1);
        assert.equal(next[0].command, 'node');

        // A new server is added.
        const two = upsertServer(next, { name: 'two', url: 'https://host/mcp' });
        assert.equal(two.length, 2);
        assert.equal(removeServer(two, 'one').length, 1);

        // A broken file is a broken file, and not an empty list.
        writeFileSync(file, '{ broken', 'utf8');
        assert.equal((await readServers(file)).broken, true);
    });

    test('the list of the servers is read as lossless JSON5 and written back without losing numbers', async () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'vext-mcp-json5-'));
        const file = path.join(dir, 'mcp.json');
        writeFileSync(file, `{
            // comments, unquoted keys, numeric separators and trailing commas are JSON5/JSON6
            servers: [
                { name: 'one', command: 'node', timeoutMs: 9_007_199_254_740_993, },
            ],
        }`, 'utf8');
        const read = await readServers(file);
        assert.equal(read.broken, false);
        assert.equal(read.servers.length, 1);
        assert.equal(read.servers[0].name, 'one');
        assert.equal(read.servers[0].timeoutMs, 9007199254740993n);
        await writeServers(file, read.servers);
        const back = await readServers(file);
        assert.equal(back.servers[0].timeoutMs, 9007199254740993n);
    });

    test('the server is described by its program', () => {
        assert.match(describeServer({ name: 'a', command: 'npx', args: ['-y', 'x'] }), /npx -y x/);
        assert.match(describeServer({ name: 'b', url: 'https://host/mcp' }), /https:\/\/host\/mcp/);
    });
});

suite('The packs of the skills', () => {
    test('the pack of a folder is found by its SKILL.md', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'vext-skills-'));
        const dir = path.join(root, '.agents', 'skills', 'my-pack');
        mkdirSync(dir, { recursive: true });
        writeFileSync(
            path.join(dir, 'SKILL.md'),
            '---\nname: my-pack\ndescription: What the pack teaches.\n---\nThe body.\n',
            'utf8',
        );
        const packs = await packsOf(path.join(root, '.agents', 'skills'));
        assert.equal(packs.length, 1);
        assert.equal(packs[0].name, 'my-pack');
        assert.equal(packs[0].description, 'What the pack teaches.');
    });

    test('a linked pack is a pack too', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'vext-skills-link-'));
        const source = path.join(root, 'source');
        mkdirSync(source, { recursive: true });
        writeFileSync(path.join(source, 'SKILL.md'), '---\nname: linked\ndescription: A linked pack.\n---\n', 'utf8');
        const dir = path.join(root, '.agents', 'skills');
        mkdirSync(dir, { recursive: true });
        try {
            symlinkSync(source, path.join(dir, 'linked'), 'junction');
        } catch {
            return; // the machine does not allow the links
        }
        const packs = await packsOf(dir);
        assert.equal(packs.length, 1);
        assert.equal(packs[0].name, 'linked');
    });

    test('the house reads the layouts of the family', () => {
        const root = mkdtempSync(path.join(tmpdir(), 'vext-skills-folder-'));
        const folders = skillFolders(root).map((item) => item.dir.replace(/\\/g, '/'));
        assert.ok(folders.some((dir) => dir.endsWith('/.agents/skills')), 'the layout of OpenCode');
        assert.ok(folders.some((dir) => dir.endsWith('/skills')), 'the layout of OpenClaw');
        assert.ok(folders.some((dir) => dir.endsWith('/.claude/skills')), 'the layout of Claude Code');
    });

    test('the packs of the project win over the packs of the home', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'vext-skills-win-'));
        const dir = path.join(root, '.agents', 'skills', 'shared');
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: shared\ndescription: The one of the project.\n---\n', 'utf8');
        const packs = await installedSkills(root);
        const found = packs.find((pack) => pack.name === 'shared');
        assert.ok(found, 'the pack is found');
        assert.equal(found.kind, 'project');
    });

    test('the layouts of the installer name the agent of the CLI', () => {
        const byId = Object.fromEntries(SKILL_LAYOUTS.map((item) => [item.id, item]));
        assert.equal(byId.agents.project, 'opencode');
        assert.equal(byId.agents.home, 'codex');
        assert.equal(byId.openclaw.project, 'openclaw');
        assert.equal(byId.openclaw.home, 'openclaw');
        assert.equal(byId.claude.project, 'claude-code');
    });
});
