import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { agentHtml } from '../src/agent/html.mjs';
import { createAcpClient, shellCommand } from '../src/agent/acp.mjs';
import { continuesRun } from '../src/agent/index.mjs';
import { detectKind, readAttachment } from '../src/agent/attachments.mjs';
import { approvalKey, createApprovalGate } from '../src/agent/approval.mjs';
import { createBus } from '../src/agent/bus.mjs';
import { createCompleteClient, registerAgentCompletion } from '../src/agent/complete.mjs';
import { createMcpClient } from '../src/agent/mcpclient.mjs';
import { createMcpServer, startStdioServer } from '../src/agent/mcp.mjs';
import { createEditorToolProvider } from '../src/agent/mcpproxy.mjs';
import { mcpServerConfiguration } from '../src/agent/mcpconfig.mjs';
import { modelNames, modelOptions, readModelCatalog } from '../src/agent/models.mjs';
import { __agentTest } from '../src/agent/endpoint.mjs';
import { createWorkspaceIo, defaultShell, executeProcessing, historyLine, historyPreamble, toolNames } from '../src/agent/processing.mjs';
import { __agentTest as protocolTest } from '../src/agent/protocol.mjs';
import { readDialog } from '../src/agent/store.mjs';
import { budgetOfTurns, launchOutcome, readAgentSettings, serverCommands, shouldKillSpawnedPid, shouldReconnectAgent, spawnArgs, spawnEnv } from '../src/agent/settings.mjs';

const {
    agentHome, serveHome, homeDirectories, parseServeRecord, pidAlive, loadServeRecord,
    loadFirstServeRecord, resolveEndpoint, resolveRemoteEndpoint, parseHostSetting, httpOf,
} = __agentTest;

const {
    nextDelay, submissionFrame, startFrame, approveFrame, completionRequest, acceptCompletion,
    panelMessageFromEvent, panelMessageFromHub, FULL_BYTES,
    PROCESSABLE, claimFrames, toolResultFrame,
    CLIENT_NAME, CLIENT_TOOLS, helloFrame, toolsRegisterFrame, toolCallRequest, runTitle, isOwnRun,
} = protocolTest;

suite('agent endpoint', () => {
    const live = { pid: 42, url: 'ws://127.0.0.1:1111', token: 'file-token' };

    test('uses AI_AGENT_HOME when it is set', () => {
        assert.strictEqual(agentHome({ AI_AGENT_HOME: ' D:\\ai ' }, 'C:\\Users\\me'), 'D:\\ai');
        assert.strictEqual(agentHome({}, 'C:\\Users\\me'), path.join('C:\\Users\\me', '.ai-agent'));
    });

    test('knows both homes and puts the package first', () => {
        assert.strictEqual(serveHome({ AI_SERVE_HOME: ' D:\\srv ' }, 'C:\\Users\\me'), 'D:\\srv');
        assert.strictEqual(serveHome({}, 'C:\\Users\\me'), path.join('C:\\Users\\me', '.ai-serve'));
        assert.deepStrictEqual(homeDirectories({}, 'C:\\Users\\me'), [
            path.join('C:\\Users\\me', '.ai-serve'),
            path.join('C:\\Users\\me', '.ai-agent'),
        ]);
        assert.deepStrictEqual(homeDirectories({ AI_SERVE_HOME: 'D:\\srv', AI_AGENT_HOME: 'D:\\old' }), ['D:\\srv', 'D:\\old']);
        assert.deepStrictEqual(homeDirectories({ AI_AGENT_HOME: 'D:\\old' }), ['D:\\old']);
    });

    test('keeps the new fields of the record and drops the broken ones', () => {
        const rich = {
            pid: 42,
            url: 'ws://127.0.0.1:1111/',
            token: 'tok',
            httpURL: 'http://127.0.0.1:1111',
            complete: 'http://127.0.0.1:1111/v1/complete',
            structure: 'http://127.0.0.1:1111/v1/structure',
            completeWs: 'ws://127.0.0.1:1111/v1/complete',
            mcp: 'http://127.0.0.1:1111/mcp',
            protocol: '0.4',
        };
        const parsed = parseServeRecord(JSON.stringify(rich));
        assert.strictEqual(parsed.url, 'ws://127.0.0.1:1111');
        assert.strictEqual(parsed.httpURL, 'http://127.0.0.1:1111');
        assert.strictEqual(parsed.mcp, 'http://127.0.0.1:1111/mcp');
        assert.strictEqual(parsed.protocol, '0.4');
        const bare = parseServeRecord(JSON.stringify({ pid: 42, url: 'ws://127.0.0.1:1111', token: 'tok', mcp: 5 }));
        assert.deepStrictEqual(bare, { pid: 42, url: 'ws://127.0.0.1:1111', token: 'tok' });
    });

    test('parses a serve record and rejects broken json', () => {
        assert.deepStrictEqual(parseServeRecord(JSON.stringify(live)), live);
        assert.strictEqual(parseServeRecord('{'), null);
        assert.strictEqual(parseServeRecord(JSON.stringify({ pid: 0, url: live.url, token: 'x' })), null);
    });

    test('treats this process as alive and a non pid as dead', () => {
        assert.strictEqual(pidAlive(process.pid), true);
        assert.strictEqual(pidAlive(0), false);
        assert.strictEqual(pidAlive('42'), false);
    });

    test('reads serve.json from a directory', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-agent-'));
        const vscode = {
            Uri: {
                file: (file) => ({ fsPath: file, scheme: 'file' }),
                joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts), scheme: 'file' }),
            },
            workspace: {
                fs: {
                    readFile: async (uri) => fs.readFileSync(uri.fsPath),
                },
            },
        };
        fs.writeFileSync(path.join(dir, 'serve.json'), JSON.stringify(live));
        assert.deepStrictEqual(await loadServeRecord(vscode, dir), live);
        fs.writeFileSync(path.join(dir, 'serve.json'), '{');
        assert.strictEqual(await loadServeRecord(vscode, dir), null);
        assert.strictEqual(await loadServeRecord(vscode, path.join(dir, 'missing')), null);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('returns the file url and token for a live record', () => {
        const got = resolveEndpoint({ record: live, settings: { port: 0, token: '' }, ownPid: null, alive: true });
        assert.strictEqual(got.url, 'ws://127.0.0.1:1111');
        assert.strictEqual(got.token, 'file-token');
        assert.strictEqual(got.completeWs, 'ws://127.0.0.1:1111/v1/complete?token=file-token');
    });

    test('replaces only the port when the setting is nonzero', () => {
        const got = resolveEndpoint({ record: live, settings: { port: 8765, token: '' }, ownPid: null, alive: true });
        assert.strictEqual(got.url, 'ws://127.0.0.1:8765');
        assert.strictEqual(got.token, 'file-token');
        assert.strictEqual(got.completeWs, 'ws://127.0.0.1:8765/v1/complete?token=file-token');
    });

    test('the token of the setting goes with the port of the setting', () => {
        // The port of the setting points at **another** server: the token of the record
        // belongs to the server of the record. So the token of the setting must go with
        // the port of the setting — or the server answers `Неверный токен.`
        const got = resolveEndpoint({
            record: live,
            settings: { port: 8765, token: 'token-of-the-setting' },
            ownPid: null,
            alive: true,
        });
        assert.strictEqual(got.url, 'ws://127.0.0.1:8765');
        assert.strictEqual(got.token, 'token-of-the-setting');
        assert.strictEqual(got.completeWs, 'ws://127.0.0.1:8765/v1/complete?token=token-of-the-setting');
        // The routes of the record must not keep the port of the record: they are the
        // routes of the server of the port.
        assert.strictEqual(got.complete, 'http://127.0.0.1:8765/v1/complete');
        assert.strictEqual(got.httpURL, 'http://127.0.0.1:8765');
        // The port of the setting and the port of the record are the same: the token of
        // the setting still wins — the user named it for this server.
        const same = resolveEndpoint({
            record: live,
            settings: { port: 1111, token: 'other' },
            ownPid: null,
            alive: true,
        });
        assert.strictEqual(same.url, 'ws://127.0.0.1:1111');
        assert.strictEqual(same.token, 'other');
        // The server this extension started knows its own token: the record is the truth.
        const owned = resolveEndpoint({
            record: live,
            settings: { port: 8765, token: 'other' },
            ownPid: live.pid,
            alive: true,
        });
        assert.strictEqual(owned.token, 'file-token');
    });

    test('replaces the token unless this extension owns the pid', () => {
        const foreign = resolveEndpoint({ record: live, settings: { port: 0, token: 'other' }, ownPid: 7, alive: true });
        assert.strictEqual(foreign.token, 'other');
        assert.strictEqual(foreign.completeWs, 'ws://127.0.0.1:1111/v1/complete?token=other');
        const owned = resolveEndpoint({ record: live, settings: { port: 0, token: 'other' }, ownPid: 42, alive: true });
        assert.strictEqual(owned.token, 'file-token');
    });

    test('encodes the token in the completion url', () => {
        const got = resolveEndpoint({
            record: { pid: 42, url: 'ws://127.0.0.1:1111', token: 'a+b/c=' },
            settings: { port: 0, token: '' },
            ownPid: null,
            alive: true,
        });
        assert.strictEqual(got.completeWs, 'ws://127.0.0.1:1111/v1/complete?token=a%2Bb%2Fc%3D');
    });

    test('has no address when the pid is dead and settings are empty', () => {
        assert.strictEqual(resolveEndpoint({ record: live, settings: { port: 0, token: '' }, ownPid: null, alive: false }), null);
        assert.strictEqual(resolveEndpoint({ record: null, settings: { port: 0, token: '' }, ownPid: null, alive: false }), null);
    });

    test('uses the settings address when the file is not live', () => {
        const got = resolveEndpoint({ record: live, settings: { port: 9000, token: 'set' }, ownPid: null, alive: false });
        assert.strictEqual(got.url, 'ws://127.0.0.1:9000');
        assert.strictEqual(got.token, 'set');
    });

    test('names the parts of the server from the record', () => {
        const got = resolveEndpoint({
            record: {
                pid: 42,
                url: 'ws://127.0.0.1:1111',
                token: 'file-token',
                httpURL: 'http://127.0.0.1:1111',
                complete: 'http://127.0.0.1:1111/v1/complete',
                structure: 'http://127.0.0.1:1111/v1/structure',
                mcp: 'http://127.0.0.1:1111/mcp',
                protocol: '0.4',
            },
            settings: { port: 0, token: '' },
            ownPid: null,
            alive: true,
        });
        assert.strictEqual(got.httpURL, 'http://127.0.0.1:1111');
        assert.strictEqual(got.complete, 'http://127.0.0.1:1111/v1/complete');
        assert.strictEqual(got.structure, 'http://127.0.0.1:1111/v1/structure');
        assert.strictEqual(got.mcp, 'http://127.0.0.1:1111/mcp');
        assert.strictEqual(got.protocol, '0.4');
    });

    test('derives the parts of the server when the record is old', () => {
        const got = resolveEndpoint({ record: live, settings: { port: 0, token: '' }, ownPid: null, alive: true });
        assert.strictEqual(got.httpURL, 'http://127.0.0.1:1111');
        assert.strictEqual(got.complete, 'http://127.0.0.1:1111/v1/complete');
        assert.strictEqual(got.structure, 'http://127.0.0.1:1111/v1/structure');
        assert.strictEqual(got.mcp, 'http://127.0.0.1:1111/mcp');
        assert.strictEqual(got.protocol, null);
        assert.strictEqual(httpOf('ws://127.0.0.1:1'), 'http://127.0.0.1:1');
    });

    test('moves the port of the parts of the server together', () => {
        const got = resolveEndpoint({
            record: {
                pid: 42,
                url: 'ws://127.0.0.1:1111',
                token: 'file-token',
                httpURL: 'http://127.0.0.1:1111',
                complete: 'http://127.0.0.1:1111/v1/complete',
                mcp: 'http://127.0.0.1:1111/mcp',
            },
            settings: { port: 2222, token: '' },
            ownPid: null,
            alive: true,
        });
        assert.strictEqual(got.httpURL, 'http://127.0.0.1:2222');
        assert.strictEqual(got.complete, 'http://127.0.0.1:2222/v1/complete');
        assert.strictEqual(got.mcp, 'http://127.0.0.1:2222/mcp');
    });

    test('reads the record of the first home that has one', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vext-homes-'));
        const pkg = path.join(root, 'pkg');
        const old = path.join(root, 'old');
        fs.mkdirSync(pkg);
        fs.mkdirSync(old);
        const vscode = {
            Uri: {
                file: (file) => ({ fsPath: file, scheme: 'file' }),
                joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts), scheme: 'file' }),
            },
            workspace: {
                fs: {
                    readFile: async (uri) => fs.readFileSync(uri.fsPath),
                },
            },
        };
        assert.strictEqual(await loadFirstServeRecord(vscode, [pkg, old]), null);
        fs.writeFileSync(path.join(old, 'serve.json'), JSON.stringify({ pid: 1, url: 'ws://127.0.0.1:1', token: 't' }));
        assert.strictEqual((await loadFirstServeRecord(vscode, [pkg, old])).token, 't');
        fs.writeFileSync(path.join(pkg, 'serve.json'), JSON.stringify({ pid: 2, url: 'ws://127.0.0.1:2', token: 'p' }));
        assert.strictEqual((await loadFirstServeRecord(vscode, [pkg, old])).token, 'p');
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('takes the record of a server that listens on another interface', () => {
        // The server of this machine may listen on the network (`--host 0.0.0.0`): its
        // record names the address it answers on, and the editor reads it.
        const wide = parseServeRecord(JSON.stringify({ pid: 42, url: 'ws://192.168.0.110:8765', token: 'tok' }));
        assert.deepStrictEqual(wide, { pid: 42, url: 'ws://192.168.0.110:8765', token: 'tok' });
        assert.strictEqual(parseServeRecord(JSON.stringify({ pid: 42, url: 'ws://127.0.0.1', token: 't' })), null);
        assert.strictEqual(parseServeRecord(JSON.stringify({ pid: 42, url: 'http://127.0.0.1:1', token: 't' })), null);
    });

    test('reads the host of the setting the way a user writes it', () => {
        assert.deepStrictEqual(parseHostSetting('192.168.0.110'), { host: '192.168.0.110', port: 0, secure: false });
        assert.deepStrictEqual(parseHostSetting('192.168.0.110:8765'), { host: '192.168.0.110', port: 8765, secure: false });
        // The user of the machine is not a part of the address of the bus.
        assert.deepStrictEqual(parseHostSetting('U2RE@192.168.0.110'), { host: '192.168.0.110', port: 0, secure: false });
        assert.deepStrictEqual(parseHostSetting('[::1]:8765'), { host: '::1', port: 8765, secure: false });
        assert.deepStrictEqual(parseHostSetting('wss://example.org'), { host: 'example.org', port: 443, secure: true });
        assert.strictEqual(parseHostSetting(''), null);
        assert.strictEqual(parseHostSetting('two words'), null);
    });

    test('the server of another machine comes from the settings, not from the record', () => {
        const remote = resolveRemoteEndpoint({ host: 'U2RE@192.168.0.110', port: 8765, token: 'remote-token' });
        assert.strictEqual(remote.url, 'ws://192.168.0.110:8765');
        assert.strictEqual(remote.token, 'remote-token');
        assert.strictEqual(remote.httpURL, 'http://192.168.0.110:8765');
        assert.strictEqual(remote.mcp, 'http://192.168.0.110:8765/mcp');
        assert.strictEqual(remote.completeWs, 'ws://192.168.0.110:8765/v1/complete?token=remote-token');
        // The port of the host itself is used when the setting has none.
        assert.strictEqual(resolveRemoteEndpoint({ host: '192.168.0.110:9000', port: 0, token: 't' }).url, 'ws://192.168.0.110:9000');
        // A missing part is a sentence for the panel, never a server started here.
        assert.match(resolveRemoteEndpoint({ host: '192.168.0.110', port: 0, token: 't' }).error, /порт/);
        assert.match(resolveRemoteEndpoint({ host: '192.168.0.110', port: 8765, token: '' }).error, /токен/);
        assert.match(resolveRemoteEndpoint({ host: 'not a host', port: 8765, token: 't' }).error, /адрес/);
        // The record of this machine is not read when a host is named.
        const got = resolveEndpoint({ record: live, settings: { port: 8765, token: 'remote', host: '192.168.0.110' }, ownPid: null, alive: true });
        assert.strictEqual(got.url, 'ws://192.168.0.110:8765');
        assert.strictEqual(got.token, 'remote');
        assert.strictEqual(resolveEndpoint({ record: live, settings: { port: 0, token: '', host: '192.168.0.110' }, ownPid: null, alive: true }), null);
    });
});

suite('agent protocol', () => {
    test('the frame of a run carries the effort of the thinking the panel chose', () => {
        const frame = startFrame({ command: 'run', prompt: 'x', cwd: '/p', approve: 'ask', effort: ' high ' });
        assert.strictEqual(frame.effort, 'high');
        const plain = startFrame({ command: 'run', prompt: 'x', cwd: '/p', approve: 'ask' });
        assert.strictEqual(plain.effort, undefined, 'the house keeps its own effort when the frame says nothing');
        const submission = submissionFrame({ command: 'run', prompt: 'x', cwd: '/p', approve: 'ask', phase: null, effort: 'low' });
        assert.strictEqual(submission.frames[0].effort, 'low');
    });

    test('the picture of a tool that looks at one comes to the panel', () => {
        const message = panelMessageFromEvent({
            type: 'tool.call.done',
            name: 'view_image',
            callId: 'c1',
            ok: true,
            summary: 'ok',
            output: 'The picture is ready',
            preview: { mime: 'image/jpeg', data: 'AAAA', width: 10, height: 5, bytes: 3, path: 'a.png', extra: 'dropped' },
        });
        assert.deepStrictEqual(message.preview, { mime: 'image/jpeg', data: 'AAAA', width: 10, height: 5, bytes: 3, path: 'a.png' });
        assert.strictEqual(message.label, 'просмотр картинки');
        assert.strictEqual(panelMessageFromEvent({ type: 'tool.call.done', name: 'view_image', ok: true }).preview, null);
    });

    test('doubles the reconnect delay up to 30 seconds', () => {
        assert.strictEqual(nextDelay(0), 2000);
        assert.strictEqual(nextDelay(2000), 4000);
        assert.strictEqual(nextDelay(4000), 8000);
        assert.strictEqual(nextDelay(8000), 16000);
        assert.strictEqual(nextDelay(16000), 30000);
        assert.strictEqual(nextDelay(30000), 30000);
    });

    test('builds start and steers a run that is still going', () => {
        const idle = submissionFrame({ command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', phase: 'idle' });
        assert.deepStrictEqual(idle.frames, [
            { type: 'start', command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', processing: PROCESSABLE.slice() },
        ]);
        const busy = submissionFrame({
            command: 'ask', prompt: 'why', cwd: 'C:\\work', approve: 'read', phase: { runId: 'r1', command: 'run' },
        });
        assert.deepStrictEqual(busy.frames, [{ type: 'input', runId: 'r1', text: 'why' }]);
        const image = submissionFrame({ command: 'image', prompt: 'icon', cwd: 'C:\\work', approve: 'ask', phase: 'idle' });
        assert.strictEqual(image.frames[0].command, 'image');
    });

    test('the run names the model of the user and carries the attachments', () => {
        const withModel = submissionFrame({
            command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', phase: 'idle',
            model: 'deepseek/deepseek-v4.1-flash',
        });
        assert.strictEqual(withModel.frames[0].model, 'deepseek/deepseek-v4.1-flash');
        // No model in the frame: the house keeps its own.
        const without = submissionFrame({ command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', phase: 'idle' });
        assert.strictEqual(without.frames[0].model, undefined);
        // The attachments: the pictures go to `images`, the rest to `files`.
        const attached = submissionFrame({
            command: 'run', prompt: 'look', cwd: 'C:\\work', approve: 'ask', phase: 'idle',
            attachments: [
                { name: 'pixel.png', mime: 'image/png', kind: 'image', data: 'AAAA' },
                { name: 'notes.md', mime: 'text/plain', kind: 'text', data: 'AAAA' },
            ],
        });
        assert.deepStrictEqual(attached.frames[0].images, [{ name: 'pixel.png', mime: 'image/png', data: 'AAAA' }]);
        assert.deepStrictEqual(attached.frames[0].files, [{ name: 'notes.md', mime: 'text/plain', data: 'AAAA' }]);
        const steering = submissionFrame({ command: 'run', prompt: 'look', phase: { runId: 'r1', command: 'run' }, attachments: [
            { name: 'pixel.png', mime: 'image/png', kind: 'image', data: 'AAAA' },
        ] });
        assert.deepStrictEqual(steering.frames, [{ type: 'input', runId: 'r1', text: 'look', images: [{ name: 'pixel.png', mime: 'image/png', data: 'AAAA' }] }]);
        // No attachments: the fields are not there at all.
        const bare = submissionFrame({ command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', phase: 'idle' });
        assert.strictEqual(bare.frames[0].images, undefined);
        assert.strictEqual(bare.frames[0].files, undefined);
    });

    test('the run carries the budget of the turns of the mode', () => {
        // The budget of the turns: the work of the project needs many of them, and the
        // server has one budget for every run — the flat 24 of the house. So the client
        // names the budget of the mode in the frame.
        const withBudget = submissionFrame({
            command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', phase: 'idle',
            maxTurns: 120,
        });
        assert.strictEqual(withBudget.frames[0].maxTurns, 120);
        // No budget in the frame: the house keeps its own.
        const without = submissionFrame({ command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', phase: 'idle' });
        assert.strictEqual(without.frames[0].maxTurns, undefined);
        // A broken budget is no budget: the server must not see a nonsense.
        for (const bad of [0, -1, 1.5, '120', NaN, Infinity]) {
            const frame = submissionFrame({
                command: 'run', prompt: 'fix', cwd: 'C:\\work', approve: 'ask', phase: 'idle',
                maxTurns: bad,
            }).frames[0];
            assert.strictEqual(frame.maxTurns, undefined, `the budget ${bad} must not go out`);
        }
    });

    test('sends chat follow-ups as input', () => {
        const first = submissionFrame({ command: 'chat', prompt: 'hi', cwd: 'C:\\work', approve: 'ask', phase: 'idle' });
        assert.strictEqual(first.frames[0].type, 'start');
        const next = submissionFrame({
            command: 'chat', prompt: '/exit', cwd: '', approve: 'ask', phase: { runId: 'c1', command: 'chat' },
        });
        assert.deepStrictEqual(next.frames, [{ type: 'input', runId: 'c1', text: '/exit' }]);
        assert.strictEqual(next.frames[0].processing, undefined);
    });

    test('claims only a running client run and builds a tool result', () => {
        assert.deepStrictEqual(claimFrames([
            { id: 'c1', source: 'client', status: 'running' },
            { id: 't1', source: 'terminal', status: 'running' },
            { id: 'old', source: 'client', status: 'ended' },
            { id: '', source: 'client', status: 'running' },
        ]), [{ type: 'processing.claim', runId: 'c1', tools: PROCESSABLE.slice() }]);
        assert.deepStrictEqual(claimFrames(null), []);
        const done = toolResultFrame('q1', { output: 'body', summary: 'sum', changes: [{ op: 'edit', path: 'a.js' }, { op: 'nope', path: 'b.js' }] });
        assert.deepStrictEqual(done, { type: 'tool.result', requestId: 'q1', output: 'body', summary: 'sum', changes: [{ op: 'edit', path: 'a.js' }] });
        assert.deepStrictEqual(toolResultFrame('q2', { error: ' Файл не найден ' }), { type: 'tool.result', requestId: 'q2', error: 'Файл не найден' });
    });

    test('says hello with the name of the editor and the version of the protocol', () => {
        assert.deepStrictEqual(helloFrame('tok'), {
            type: 'hello',
            role: 'client',
            token: 'tok',
            name: 'vscode',
            protocol: '0.4',
        });
        assert.strictEqual(CLIENT_NAME, 'vscode');
    });

    test('publishes the tools of the editor without the prefix of the client', () => {
        const frame = toolsRegisterFrame();
        assert.strictEqual(frame.type, 'tools.register');
        const names = frame.tools.map((tool) => tool.name);
        // The tools of the editor are the names of the catalog of the server: the model
        // asks for `replace_in_file`, and the editor holds exactly that name.
        assert.deepStrictEqual(names.slice().sort(), protocolTest.CLIENT_TOOLS.map((tool) => tool.name).sort());
        assert.ok(names.includes('replace_in_file'));
        assert.ok(names.includes('copy_path'));
        assert.strictEqual(names.some((name) => name.includes('__')), false);
        for (const tool of frame.tools) {
            assert.strictEqual(typeof tool.description, 'string');
            assert.strictEqual(tool.parameters.type, 'object');
        }
        assert.strictEqual(CLIENT_TOOLS.length, protocolTest.CLIENT_TOOLS.length);
        const broken = toolsRegisterFrame([{ name: ' ' }, { name: 'x' }]);
        assert.deepStrictEqual(broken.tools, [{ name: 'x', description: '', parameters: { type: 'object', properties: {} } }]);
    });

    test('holds only the tools the server accepts', () => {
        // The list of the claim is checked by the server against `PROCESSABLE_TOOLS`:
        // a name outside it is an error, not a silence.
        assert.deepStrictEqual(
            PROCESSABLE.slice().sort(),
            [
                'copy_path',
                'delete_file',
                'list_files',
                'read_file',
                'replace_in_file',
                'replace_text',
                'run_command',
                'run_script',
                'search_files',
                'write_file',
            ].sort(),
        );
    });

    test('reads the request of a tool of the editor', () => {
        assert.deepStrictEqual(toolCallRequest({ type: 'tool.call', requestId: 'q1', name: 'read_file', arguments: { path: 'a.js' } }), {
            requestId: 'q1',
            name: 'read_file',
            args: { path: 'a.js' },
        });
        assert.deepStrictEqual(toolCallRequest({ type: 'tool.call', requestId: 'q2', name: 'list_files' }), {
            requestId: 'q2',
            name: 'list_files',
            args: {},
        });
        assert.strictEqual(toolCallRequest({ type: 'tool.call', requestId: '', name: 'read_file' }), null);
        assert.strictEqual(toolCallRequest({ type: 'tool.call', requestId: 'q3', name: '' }), null);
        assert.strictEqual(toolCallRequest({ type: 'tool.request', requestId: 'q4', name: 'read_file' }), null);
    });

    test('knows the run of its own by the title and the folder', () => {
        const submitted = { command: 'run', prompt: 'fix tests', cwd: 'C:\\work' };
        assert.strictEqual(runTitle('run', 'fix tests'), 'run fix tests');
        assert.strictEqual(isOwnRun({ title: 'run fix tests', cwd: 'C:\\work' }, submitted), true);
        assert.strictEqual(isOwnRun({ title: 'run other', cwd: 'C:\\work' }, submitted), false);
        assert.strictEqual(isOwnRun({ title: 'run fix tests', cwd: 'D:\\other' }, submitted), false);
        assert.strictEqual(isOwnRun({ title: 'run fix tests' }, submitted), true);
        assert.strictEqual(isOwnRun({ title: 'run fix tests', cwd: 'C:\\work' }, null), false);
    });

    test('rejects an empty prompt, a missing folder, and a start that has not been acknowledged', () => {
        assert.strictEqual(submissionFrame({ command: 'run', prompt: '  ', cwd: 'C:\\work', approve: 'ask', phase: 'idle' }).error, 'empty');
        assert.strictEqual(submissionFrame({ command: 'run', prompt: 'x', cwd: '', approve: 'ask', phase: 'idle' }).error, 'no-workspace');
        assert.strictEqual(submissionFrame({ command: 'run', prompt: 'x', cwd: 'C:\\work', approve: 'ask', phase: 'starting' }).error, 'pending');
    });

    test('builds approval decisions', () => {
        for (const decision of ['yes', 'no', 'always', 'abort']) {
            assert.deepStrictEqual(approveFrame('q1', decision), { type: 'approve', requestId: 'q1', decision });
        }
    });

    test('sends the whole document and the true cursor', () => {
        // The bridge of the server cuts the window around the caret itself
        // (`agent/autocomplete.js`), so the frame carries the file as it is.
        const small = completionRequest({
            id: '1', language: 'javascript', path: 'C:\\a.js', content: 'let a = ', cursor: { line: 0, character: 8 },
        });
        assert.strictEqual(small.type, 'complete');
        assert.strictEqual(small.content, 'let a = ');
        assert.strictEqual(small.path, 'C:\\a.js');
        assert.strictEqual(small.cursor.line, 0);
        assert.strictEqual(small.cursor.character, 8);
        // The contract of the bridge is closed: only the file, the caret, the path, the
        // language and the model.
        assert.deepStrictEqual(
            Object.keys(small).sort(),
            ['content', 'cursor', 'id', 'language', 'path', 'type'],
        );
        // The model of the completion is the one of the user, and it goes in the frame:
        // the model of the completion is separate from the model of the agent.
        const withModel = completionRequest({
            id: '5', language: 'javascript', path: 'C:\\a.js', content: 'let a = ',
            cursor: { line: 0, character: 8 }, model: 'deepseek/deepseek-v4.1-flash',
        });
        assert.strictEqual(withModel.model, 'deepseek/deepseek-v4.1-flash');
        const withGroup = completionRequest({
            id: '6', language: 'javascript', content: 'let a = ',
            cursor: { line: 0, character: 8 }, model: 'group:small',
        });
        assert.strictEqual(withGroup.model, 'group:small');
        // An empty model is no model: the server asks its own.
        const withoutModel = completionRequest({
            id: '7', language: 'javascript', content: 'let a = ',
            cursor: { line: 0, character: 8 }, model: '   ',
        });
        assert.strictEqual(withoutModel.model, undefined);
        const headed = completionRequest({
            id: '4', language: 'javascript', path: 'C:\\a.js',
            content: 'import x from "./x.js";\n\nconst n = ',
            cursor: { line: 2, character: 10 },
        });
        assert.strictEqual(headed.content, 'import x from "./x.js";\n\nconst n = ');
        assert.strictEqual(headed.cursor.line, 2);
        // A big file goes whole too: the window of the server is its business.
        const line = 'x'.repeat(80);
        const text = Array.from({ length: 4000 }, () => line).join('\n');
        assert.ok(Buffer.byteLength(text, 'utf8') > FULL_BYTES);
        const windowed = completionRequest({
            id: '2', language: 'javascript', path: 'C:\\a.js', content: text, cursor: { line: 1000, character: 3 },
        });
        assert.strictEqual(windowed.content, text);
        assert.strictEqual(windowed.cursor.line, 1000);
        assert.strictEqual(windowed.cursor.character, 3);
        assert.strictEqual(completionRequest({
            id: '3', language: 'plaintext', path: undefined, content: '', cursor: { line: 0, character: 0 },
        }), null);
    });

    test('accepts only the matching nonempty completion', () => {
        assert.strictEqual(acceptCompletion('2', { type: 'completion', id: '2', text: 'items.length' }), 'items.length');
        assert.strictEqual(acceptCompletion('2', { type: 'completion', id: '1', text: 'nope' }), null);
        assert.strictEqual(acceptCompletion('2', { type: 'completion', id: '2', text: '' }), null);
    });

    test('maps stream events and keeps the thinking of the model', () => {
        assert.deepStrictEqual(panelMessageFromEvent({ type: 'text.delta', text: 'hi' }), { type: 'text', text: 'hi' });
        // The thinking of the model is **shown**: it is the text of it, and the panel
        // renders it as the markdown of it.
        const thinking = panelMessageFromEvent({ type: 'reasoning.delta', text: 'the plan' });
        assert.strictEqual(thinking.type, 'reasoning');
        assert.strictEqual(thinking.phase, 'delta');
        assert.strictEqual(thinking.text, 'the plan');
        // The end of the thinking: the whole of it is rendered as markdown.
        const done = panelMessageFromEvent({ type: 'reasoning.done', text: 'the plan' });
        assert.strictEqual(done.type, 'reasoningDone');
        assert.deepStrictEqual(panelMessageFromEvent({ type: 'processing.held', tools: ['read_file', 'write_file'] }), {
            type: 'log', level: 'info', text: 'редактор выполняет: read_file, write_file',
        });
        assert.deepStrictEqual(panelMessageFromHub({ type: 'processing.released', tools: ['read_file'] }), {
            type: 'log', level: 'warn', text: 'редактор отпустил: read_file',
        });
        const ended = panelMessageFromHub({ type: 'run.ended', runId: 'r1', status: 'completed', exitCode: 0 });
        assert.strictEqual(ended.status, 'ended');
        assert.strictEqual(ended.exitCode, 0);
        // A late answer for a settled request is a quiet note, not a failure of the connection.
        assert.deepStrictEqual(
            panelMessageFromHub({ type: 'error', code: 'bad_request', message: 'The requestId is unknown.' }),
            { type: 'log', level: 'info', text: 'Запрос уже закрыт — поздний ответ проигнорирован.' },
        );
        // Another refusal is still an error.
        assert.strictEqual(panelMessageFromHub({ type: 'error', code: 'internal_error', message: 'boom' }).state, 'error');
    });

    test('maps the plan and the progress of a run, and cleans the plan', () => {
        // The plan event of the server: the steps, their statuses, the active step.
        const message = panelMessageFromEvent({
            type: 'plan.updated',
            plan: {
                order: 'graph',
                activeId: 'b',
                explanation: 'the second step is ready',
                steps: [
                    { id: 'a', title: 'Read the project', status: 'done', note: 'read' },
                    { id: 'b', title: 'Write the module', status: 'in_progress' },
                    { id: 'c', title: '   ', status: 'done' },
                ],
            },
        });
        assert.strictEqual(message.type, 'plan');
        assert.strictEqual(message.plan.order, 'graph');
        assert.strictEqual(message.plan.activeId, 'b');
        assert.strictEqual(message.plan.steps.length, 2);
        assert.strictEqual(message.plan.steps[0].status, 'done');
        assert.strictEqual(message.plan.steps[1].status, 'in_progress');
        // A plan without steps is nothing, and an unknown status becomes pending.
        assert.strictEqual(panelMessageFromEvent({ type: 'plan.updated', plan: { steps: [] } }), null);
        const cleaned = panelMessageFromEvent({
            type: 'plan.updated',
            plan: { steps: [{ id: 'x', title: 'Step', status: 'weird' }] },
        });
        assert.strictEqual(cleaned.plan.steps[0].status, 'pending');
        assert.strictEqual(cleaned.plan.order, 'sequential');
        // The tool of the plan is read-only and has its own words.
        assert.strictEqual(protocolTest.toolKindOf('update_plan'), 'read');
        assert.strictEqual(protocolTest.toolLabelOf('update_plan'), 'план и прогресс');
        // The dialog memory keeps the plan part, bounded.
        const dialog = readDialog({
            id: 'd1', title: 'План', at: '',
            parts: [
                { kind: 'user', text: 'сделай' },
                { kind: 'plan', plan: { order: 'sequential', activeId: 'a', steps: [{ id: 'a', title: 'Шаг', status: 'in_progress', note: 'идёт' }] } },
                { kind: 'plan', plan: { steps: [] } },
            ],
        });
        assert.deepStrictEqual(dialog.parts.map((part) => part.kind), ['user', 'plan']);
        assert.strictEqual(dialog.parts[1].plan.steps[0].title, 'Шаг');
        assert.strictEqual(dialog.parts[1].plan.steps[0].status, 'in_progress');
    });

    test('maps the life of a tool call to a card', () => {
        // The server of the 0.3.0 publishes `tool.call.start`, `tool.args.done` and
        // `tool.call.done`: the panel shows them as one card of the call.
        const started = panelMessageFromEvent({ type: 'tool.call.start', name: 'write_file', callId: 'c1' });
        assert.strictEqual(started.type, 'tool');
        assert.strictEqual(started.phase, 'start');
        assert.strictEqual(started.callId, 'c1');
        assert.strictEqual(started.kind, 'write');
        const args = panelMessageFromEvent({ type: 'tool.args.done', name: 'write_file', callId: 'c1', arguments: { path: 'a.js' } });
        assert.strictEqual(args.phase, 'args');
        assert.deepStrictEqual(args.args, { path: 'a.js' });
        const done = panelMessageFromEvent({
            type: 'tool.call.done', name: 'write_file', callId: 'c1', ok: true, summary: 'wrote a.js',
            changes: [{ op: 'overwrite', path: 'a.js' }],
        });
        assert.strictEqual(done.phase, 'done');
        assert.strictEqual(done.ok, true);
        assert.deepStrictEqual(done.changes, [{ op: 'overwrite', path: 'a.js' }]);
        // The old names of the monolith of the version 0.2 are still read.
        assert.strictEqual(panelMessageFromEvent({ type: 'tool.exec.done', name: 'write_file', ok: true }).phase, 'done');
    });

    test('maps the write gate and the back request messages', () => {
        const ready = panelMessageFromEvent({
            type: 'write.ready', callId: 'w1', purpose: 'the menu', outputTokens: 400, maxOutputTokens: 900,
        });
        assert.deepStrictEqual(ready, {
            type: 'write', phase: 'ready', callId: 'w1', purpose: 'the menu',
            outputTokens: 400, maxOutputTokens: 900, path: '',
        });
        const request = panelMessageFromEvent({
            type: 'back.request', callId: 'w1', path: 'src/a.js', prompt: 'the button', purpose: 'the menu',
            mode: 'patch', from: 3, to: 5, maxOutputTokens: 1200,
        });
        assert.strictEqual(request.type, 'write');
        assert.strictEqual(request.phase, 'request');
        assert.strictEqual(request.path, 'src/a.js');
        assert.strictEqual(request.prompt, 'the button');
        assert.strictEqual(request.mode, 'patch');
        assert.strictEqual(request.from, 3);
        assert.strictEqual(request.to, 5);
        assert.strictEqual(request.maxOutputTokens, 1200);
        assert.strictEqual(request.model, '');
        assert.strictEqual(request.escalated, false);
        // A back request answered by the stronger model names it.
        const strong = panelMessageFromEvent({
            type: 'back.request', callId: 'w1', path: 'src/a.scss', prompt: 'styles', mode: 'whole',
            model: 'gpt-6.2-sol', escalated: true, reason: 'a long scss file',
        });
        assert.strictEqual(strong.model, 'gpt-6.2-sol');
        assert.strictEqual(strong.escalated, true);
        assert.strictEqual(strong.reason, 'a long scss file');
        const result = panelMessageFromEvent({
            type: 'back.result', callId: 'w1', path: 'src/a.js', ok: true, bytes: 42, mode: 'patch',
            edits: [{ startLine: 4, endLine: 4, text: 'const a = 1;' }], state: 'The file as it is now',
        });
        assert.strictEqual(result.type, 'write');
        assert.strictEqual(result.phase, 'result');
        assert.strictEqual(result.ok, true);
        assert.strictEqual(result.bytes, 42);
        assert.deepStrictEqual(result.edits, [{ from: 4, to: 4 }]);
        assert.match(result.state, /The file as it is now/);
        const failed = panelMessageFromEvent({
            type: 'back.result', callId: 'w1', path: 'src/a.js', ok: false, error: 'the disk is read-only',
        });
        assert.strictEqual(failed.ok, false);
        assert.strictEqual(failed.error, 'the disk is read-only');
        // The same event through the hub frame keeps the run id.
        const fromHub = panelMessageFromHub({
            type: 'run.event', runId: 'r1', event: { type: 'write.ready', callId: 'w1', purpose: 'x' },
        });
        assert.strictEqual(fromHub.runId, 'r1');
        assert.strictEqual(fromHub.phase, 'ready');
    });
});

class FakeSocket {
    static latest = null;
    constructor(url) {
        this.url = url;
        this.readyState = 0;
        this.sent = [];
        this.listeners = {};
        FakeSocket.latest = this;
    }
    send(data) {
        this.sent.push(JSON.parse(data));
    }
    close(code = 1000) {
        this.readyState = 3;
        this.onclose?.({ code });
    }
    open() {
        this.readyState = 1;
        this.onopen?.();
    }
    receive(frame) {
        this.onmessage?.({ data: JSON.stringify(frame) });
    }
}

suite('agent bus', () => {
    test('the default reconnect timer does not retry in a microtask', async () => {
        const bus = createBus({ WebSocketImpl: FakeSocket });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const first = FakeSocket.latest;
        first.open();
        first.close(1006);
        await Promise.resolve();
        assert.strictEqual(FakeSocket.latest, first);
        bus.close();
    });

    test('says hello and starts a run', () => {
        const messages = [];
        const statuses = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: (message) => messages.push(message),
            onStatus: (message) => statuses.push(message),
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        assert.deepStrictEqual(FakeSocket.latest.sent[0], { type: 'hello', role: 'client', token: 'tok', name: 'vscode', protocol: '0.4' });
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        assert.strictEqual(statuses.at(-1).state, 'ready');
        const result = bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(result.frames[0].type, 'start');
        assert.deepStrictEqual(result.frames[0].processing, PROCESSABLE);
        assert.strictEqual(FakeSocket.latest.sent.at(-1).command, 'run');
        const pending = bus.submit({ command: 'ask', prompt: 'more', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(pending.error, 'pending');
        FakeSocket.latest.receive({ type: 'run.started', run: { id: 'r1', command: 'run', status: 'running' } });
        const follow = bus.submit({ command: 'chat', prompt: 'hi', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(follow.frames[0].type, 'input');
        bus.close();
    });

    test('stops retrying after an unauthorized hello', () => {
        const scheduled = [];
        const statuses = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: (message) => statuses.push(message),
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'bad' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'error', code: 'unauthorized', message: 'Неверный токен.' });
        FakeSocket.latest.close(1008);
        assert.strictEqual(scheduled.length, 0);
        assert.strictEqual(statuses.at(-1).state, 'unauthorized');
        bus.close();
    });

    test('the run that waits is taken back when the connection comes back', async () => {
        // The connection of the editor drops while the work of the agent is going on.
        // The server keeps the run, and the client takes it back — so the work
        // continues from the point where it stopped, and it is not lost.
        const statuses = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            // The wait of the bus is a timer, and the timer opens the socket — the way
            // it does in the editor.
            schedule: (fn) => {
                setTimeout(fn, 0);
                return 0;
            },
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: (message) => statuses.push(message),
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        FakeSocket.latest.receive({ type: 'run.started', run: { id: 'r1', command: 'run', status: 'running' } });
        assert.strictEqual(bus.lastRun().running, 'r1');

        // The connection drops.
        bus.socketDropped();
        assert.ok(
            statuses.some((status) => status.state === 'disconnected' && /ждёт/.test(status.detail ?? '')),
            'the panel must say that the run waits',
        );

        // The connection comes back: the bus opens a new socket by itself.
        await new Promise((resolve) => setTimeout(resolve, 20));
        const fresh = FakeSocket.latest;
        fresh.open();
        fresh.receive({ type: 'ready', runs: [{ id: 'r1', source: 'client', status: 'waiting' }] });
        const resumed = fresh.sent.find((frame) => frame.type === 'resume');
        assert.ok(resumed, 'the client must take the run back');
        assert.strictEqual(resumed.runId, 'r1');
    });

    test('schedules a growing retry after a drop', () => {
        const scheduled = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.close(1006);
        assert.strictEqual(scheduled[0].ms, 2000);
        scheduled[0].fn();
        FakeSocket.latest.open();
        FakeSocket.latest.close(1006);
        assert.strictEqual(scheduled[1].ms, 4000);
        bus.close();
    });

    test('ignores run.started before a local start', () => {
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        FakeSocket.latest.receive({ type: 'run.started', run: { id: 'r1', command: 'run', status: 'running' } });
        const result = bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(result.frames.length, 1);
        assert.strictEqual(result.frames[0].type, 'start');
        bus.close();
    });

    test('clears starting phase after a drop so submit can start again', () => {
        const scheduled = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        FakeSocket.latest.close(1006);
        scheduled[0].fn();
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        const result = bus.submit({ command: 'run', prompt: 'again', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(result.error, undefined);
        assert.strictEqual(result.frames[0].type, 'start');
        bus.close();
    });

    test('sends a submit that arrived before ready', async () => {
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const pending = bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(FakeSocket.latest.sent.some((frame) => frame.type === 'start'), false);
        FakeSocket.latest.open();
        assert.deepStrictEqual(FakeSocket.latest.sent, [{ type: 'hello', role: 'client', token: 'tok', name: 'vscode', protocol: '0.4' }]);
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        const result = await pending;
        assert.strictEqual(result.frames[0].type, 'start');
        assert.strictEqual(FakeSocket.latest.sent.at(-1).type, 'start');
        bus.close();
    });

    test('drops a queued submit when the socket closes before ready', async () => {
        const scheduled = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const pending = bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        FakeSocket.latest.close(1006);
        assert.deepStrictEqual(await pending, { error: 'disconnected' });
        scheduled[0].fn();
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        assert.strictEqual(FakeSocket.latest.sent.some((frame) => frame.type === 'start'), false);
        bus.close();
    });

    test('an error while starting lets the next submit start', () => {
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        FakeSocket.latest.receive({ type: 'error', message: 'failed' });
        const result = bus.submit({ command: 'run', prompt: 'again', cwd: 'C:\\work', approve: 'ask' });
        assert.notStrictEqual(result.error, 'pending');
        assert.strictEqual(result.frames[0].type, 'start');
        bus.close();
    });

    test('a ready frame without the current run returns to idle', () => {
        const scheduled = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        FakeSocket.latest.receive({ type: 'run.started', run: { id: 'r1', command: 'run', status: 'running' } });
        FakeSocket.latest.close(1006);
        scheduled[0].fn();
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        const result = bus.submit({ command: 'ask', prompt: 'next', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(result.frames.length, 1);
        assert.strictEqual(result.frames[0].type, 'start');
        bus.close();
    });

    test('rebuilds a queued chat follow-up as start when ready omits the run', async () => {
        const scheduled = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [{ id: 'r1' }] });
        bus.submit({ command: 'chat', prompt: 'hi', cwd: 'C:\\work', approve: 'ask' });
        FakeSocket.latest.receive({ type: 'run.started', run: { id: 'r1', command: 'chat', status: 'running' } });
        FakeSocket.latest.close(1006);
        scheduled[0].fn();
        FakeSocket.latest.open();
        const pending = bus.submit({ command: 'chat', prompt: 'more', cwd: 'C:\\work', approve: 'ask' });
        assert.strictEqual(FakeSocket.latest.sent.some((frame) => frame.type === 'input' || frame.type === 'start'), false);
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        const result = await pending;
        assert.strictEqual(result.frames.length, 1);
        assert.strictEqual(result.frames[0].type, 'start');
        assert.strictEqual(result.frames[0].command, 'chat');
        assert.strictEqual(result.frames[0].prompt, 'more');
        assert.strictEqual(FakeSocket.latest.sent.some((frame) => frame.type === 'input'), false);
        assert.strictEqual(FakeSocket.latest.sent.some((frame) => frame.type === 'cancel'), false);
        assert.strictEqual(FakeSocket.latest.sent.at(-1).type, 'start');
        bus.close();
    });

    test('does not replace a socket already connecting to the same target', () => {
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const first = FakeSocket.latest;
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        assert.strictEqual(FakeSocket.latest, first);
        assert.strictEqual(first.readyState, 0);
        first.open();
        first.receive({ type: 'ready', runs: [] });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        assert.strictEqual(FakeSocket.latest, first);
        assert.strictEqual(first.readyState, 1);
        bus.close();
    });

    test('claims a live client run on connect and returns the tool result', async () => {
        let seen;
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
            onToolRequest: async (frame, cwd) => {
                seen = { name: frame.name, cwd };
                return { output: 'body', summary: 'sum', changes: [{ op: 'edit', path: 'a.js' }] };
            },
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({
            type: 'ready',
            runs: [
                { id: 'c1', source: 'client', status: 'running', cwd: 'C:\\work' },
                { id: 't1', source: 'terminal', status: 'running', cwd: 'C:\\term' },
            ],
        });
        const claims = FakeSocket.latest.sent.filter((frame) => frame.type === 'processing.claim');
        assert.strictEqual(claims.length, 1);
        assert.strictEqual(claims[0].runId, 'c1');
        assert.deepStrictEqual(claims[0].tools, PROCESSABLE);
        FakeSocket.latest.receive({ type: 'tool.request', runId: 'c1', requestId: 'q', name: 'read_file', args: { path: 'a.js' } });
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepStrictEqual(seen, { name: 'read_file', cwd: 'C:\\work' });
        assert.deepStrictEqual(FakeSocket.latest.sent.find((frame) => frame.type === 'tool.result'), {
            type: 'tool.result', requestId: 'q', output: 'body', summary: 'sum', changes: [{ op: 'edit', path: 'a.js' }],
        });
        bus.close();
    });

    test('keeps the wait of the server alive while a tool of the editor runs', async () => {
        // A command of minutes (a deploy, a build) outlives the wait of the server for the
        // holder of a tool. The holder sends `tool.progress` while it works, so the server
        // renews the wait and the late answer is not a stranger.
        const scheduled = [];
        let release;
        const gate = new Promise((resolve) => {
            release = resolve;
        });
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            setIntervalImpl: (fn) => { scheduled.push(fn); return scheduled.length; },
            clearIntervalImpl: () => {},
            onMessage: () => {},
            onStatus: () => {},
            onToolRequest: async () => {
                await gate;
                return { output: 'done', summary: 'sum' };
            },
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const socket = FakeSocket.latest;
        socket.open();
        socket.receive({ type: 'ready', runs: [] });
        socket.receive({ type: 'run.started', run: { id: 'r1', source: 'client', status: 'running', command: 'run', title: 'run x', cwd: 'C:\\work' } });
        socket.receive({ type: 'tool.request', runId: 'r1', requestId: 'q', name: 'run_command', args: { command: 'npm run deploy' } });
        await new Promise((resolve) => setImmediate(resolve));
        const progress = socket.sent.filter((frame) => frame.type === 'tool.progress');
        assert.strictEqual(progress.length, 0, 'no progress before the interval');
        assert.ok(scheduled.length >= 1, 'the keep-alive timer must be armed');
        for (const fn of scheduled) fn();
        const ticked = socket.sent.filter((frame) => frame.type === 'tool.progress');
        assert.strictEqual(ticked.length, 1);
        assert.strictEqual(ticked[0].requestId, 'q');
        release();
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(socket.sent.filter((frame) => frame.type === 'tool.result').length, 1);
        bus.close();
    });

    test('remembers cwd from run.started and drops a result after close', async () => {        let release;
        const gate = new Promise((resolve) => {
            release = resolve;
        });
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
            onToolRequest: () => gate.then(() => ({ output: 'late', summary: 's' })),
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const socket = FakeSocket.latest;
        socket.open();
        socket.receive({ type: 'ready', runs: [] });
        socket.receive({ type: 'run.started', run: { id: 'r9', command: 'ask', status: 'running', cwd: 'D:\\proj', source: 'client' } });
        assert.strictEqual(socket.sent.some((frame) => frame.type === 'processing.claim'), false);
        socket.receive({ type: 'tool.request', runId: 'r9', requestId: 'q2', name: 'list_files', args: {} });
        bus.close();
        release();
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(socket.sent.some((frame) => frame.type === 'tool.result'), false);
    });

    test('publishes the tools of the editor on ready', () => {
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        FakeSocket.latest.open();
        FakeSocket.latest.receive({ type: 'ready', runs: [] });
        const register = FakeSocket.latest.sent.find((frame) => frame.type === 'tools.register');
        assert.ok(register);
        // The catalog of the editor holds the names of the catalog of the server.
        assert.deepStrictEqual(
            register.tools.map((tool) => tool.name).sort(),
            protocolTest.CLIENT_TOOLS.map((tool) => tool.name).sort(),
        );
        bus.close();
    });

    test('claims the run of its own when it starts', () => {
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: () => {},
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const socket = FakeSocket.latest;
        socket.open();
        socket.receive({ type: 'ready', runs: [] });
        bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        socket.receive({
            type: 'run.started',
            run: { id: 'r1', source: 'client', status: 'running', command: 'run', title: 'run fix tests', cwd: 'C:\\work' },
        });
        const claim = socket.sent.find((frame) => frame.type === 'processing.claim');
        assert.ok(claim);
        assert.strictEqual(claim.runId, 'r1');
        assert.deepStrictEqual(claim.tools, PROCESSABLE);
        // The run of another client keeps its tools.
        bus.submit({ command: 'ask', prompt: 'again', cwd: 'C:\\work', approve: 'ask' });
        socket.receive({
            type: 'run.started',
            run: { id: 'r2', source: 'client', status: 'running', command: 'ask', title: 'ask something else', cwd: 'C:\\work' },
        });
        assert.strictEqual(socket.sent.filter((frame) => frame.type === 'processing.claim').length, 1);
        bus.close();
    });

    test('answers a call of a tool of the editor outside a run', async () => {
        let seen;
        const messages = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: (message) => messages.push(message),
            onStatus: () => {},
            onToolRequest: async (frame, cwd) => {
                seen = { name: frame.name, args: frame.args, cwd };
                return { output: 'body', summary: 'sum', changes: [] };
            },
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const socket = FakeSocket.latest;
        socket.open();
        socket.receive({ type: 'ready', runs: [] });
        socket.receive({ type: 'tool.call', requestId: 'q7', name: 'read_file', arguments: { path: 'a.js' } });
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepStrictEqual(seen, { name: 'read_file', args: { path: 'a.js' }, cwd: '' });
        assert.deepStrictEqual(socket.sent.find((frame) => frame.type === 'tool.result'), {
            type: 'tool.result', requestId: 'q7', output: 'body', summary: 'sum',
        });
        assert.strictEqual(messages.some((message) => message.type === 'log'), true);
        bus.close();
    });

    test('survives a server that does not know the tools of the editor', () => {
        const messages = [];
        const bus = createBus({
            WebSocketImpl: FakeSocket,
            schedule: () => 0,
            clearSchedule: () => {},
            onMessage: (message) => messages.push(message),
            onStatus: () => {},
        });
        bus.connect({ url: 'ws://127.0.0.1:8765', token: 'tok' });
        const socket = FakeSocket.latest;
        socket.open();
        socket.receive({ type: 'ready', runs: [] });
        socket.receive({ type: 'error', code: 'unknown_type', message: 'Неизвестный тип кадра: tools.register.' });
        assert.strictEqual(messages.some((message) => message.state === 'error'), false);
        // The editor keeps working: the run of its own is claimed as before.
        bus.submit({ command: 'run', prompt: 'fix tests', cwd: 'C:\\work', approve: 'ask' });
        socket.receive({
            type: 'run.started',
            run: { id: 'r1', source: 'client', status: 'running', command: 'run', title: 'run fix tests', cwd: 'C:\\work' },
        });
        assert.strictEqual(socket.sent.some((frame) => frame.type === 'processing.claim'), true);
        bus.close();
    });
});

suite('agent complete', () => {
    test('resolves the completion with the same id', async () => {
        const client = createCompleteClient({ WebSocketImpl: FakeSocket, onStatus: () => {} });
        client.connect({ completeWs: 'ws://127.0.0.1:8765/v1/complete?token=tok' });
        FakeSocket.latest.open();
        const pending = client.request({ type: 'complete', id: '7', content: 'a', cursor: { line: 0, character: 1 } }, { isCancellationRequested: false, onCancellationRequested: () => {} });
        assert.strictEqual(FakeSocket.latest.sent[0].id, '7');
        FakeSocket.latest.receive({ type: 'completion', id: '1', text: 'stale' });
        FakeSocket.latest.receive({ type: 'completion', id: '7', text: 'bc' });
        assert.strictEqual(await pending, 'bc');
        client.close();
    });

    test('asks the server over HTTP when the socket is not open', async () => {
        const calls = [];
        const client = createCompleteClient({
            WebSocketImpl: FakeSocket,
            onStatus: () => {},
            fetchImpl: async (url, options) => {
                calls.push({ url, options });
                return { ok: true, json: async () => ({ id: '11', text: 'from http' }) };
            },
        });
        client.connect({
            completeWs: 'ws://127.0.0.1:8765/v1/complete?token=tok',
            complete: 'http://127.0.0.1:8765/v1/complete',
            token: 'tok',
        });
        const pending = client.request({ type: 'complete', id: '11', content: 'a', cursor: { line: 0, character: 1 } }, { isCancellationRequested: false, onCancellationRequested: () => {} });
        FakeSocket.latest.close();
        assert.strictEqual(await pending, 'from http');
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].url, 'http://127.0.0.1:8765/v1/complete');
        assert.strictEqual(calls[0].options.method, 'POST');
        assert.strictEqual(calls[0].options.headers.Authorization, 'Bearer tok');
        assert.strictEqual(JSON.parse(calls[0].options.body).id, '11');
        client.close();
    });

    test('does not ask the server over HTTP when the socket refused the request', async () => {
        let calls = 0;
        const client = createCompleteClient({
            WebSocketImpl: FakeSocket,
            onStatus: () => {},
            fetchImpl: async () => {
                calls += 1;
                return { ok: true, json: async () => ({ text: 'from http' }) };
            },
        });
        client.connect({
            completeWs: 'ws://127.0.0.1:8765/v1/complete?token=tok',
            complete: 'http://127.0.0.1:8765/v1/complete',
            token: 'tok',
        });
        FakeSocket.latest.open();
        const pending = client.request({ type: 'complete', id: '12', content: 'a', cursor: { line: 0, character: 1 } }, { isCancellationRequested: false, onCancellationRequested: () => {} });
        FakeSocket.latest.receive({ type: 'error', id: '12', message: 'The completion failed.' });
        assert.strictEqual(await pending, null);
        assert.strictEqual(calls, 0);
        client.close();
    });

    test('returns null for an empty completion', async () => {
        const client = createCompleteClient({ WebSocketImpl: FakeSocket, onStatus: () => {} });
        client.connect({ completeWs: 'ws://127.0.0.1:8765/v1/complete?token=tok' });
        FakeSocket.latest.open();
        const pending = client.request({ type: 'complete', id: '8', content: 'a', cursor: { line: 0, character: 1 } }, { isCancellationRequested: false, onCancellationRequested: () => {} });
        FakeSocket.latest.receive({ type: 'completion', id: '8', text: '' });
        assert.strictEqual(await pending, null);
        client.close();
    });

    test('resolves null when closed before the socket opens', async () => {
        const client = createCompleteClient({ WebSocketImpl: FakeSocket, onStatus: () => {} });
        client.connect({ completeWs: 'ws://127.0.0.1:8765/v1/complete?token=tok' });
        const pending = client.request({ type: 'complete', id: '9', content: 'a', cursor: { line: 0, character: 1 } }, { isCancellationRequested: false, onCancellationRequested: () => {} });
        client.close();
        assert.strictEqual(await pending, null);
        assert.strictEqual(FakeSocket.latest.sent.length, 0);
    });

    test('resolves null when cancelled before the socket opens', async () => {
        const client = createCompleteClient({ WebSocketImpl: FakeSocket, onStatus: () => {} });
        client.connect({ completeWs: 'ws://127.0.0.1:8765/v1/complete?token=tok' });
        const pending = client.request({ type: 'complete', id: '10', content: 'a', cursor: { line: 0, character: 1 } }, { isCancellationRequested: true, onCancellationRequested: () => {} });
        assert.strictEqual(await pending, null);
        assert.strictEqual(FakeSocket.latest.sent.length, 0);
        client.close();
    });
});

suite('agent mcp client', () => {
    test('lists the tools of the server and calls one of them', async () => {
        const calls = [];
        const client = createMcpClient({
            fetchImpl: async (url, options) => {
                const body = JSON.parse(options.body);
                calls.push({ url, body, options });
                if (body.method === 'tools/list') {
                    return {
                        ok: true,
                        json: async () => ({
                            jsonrpc: '2.0',
                            id: body.id,
                            result: {
                                tools: [
                                    { name: 'read_file', description: 'Read a file.', inputSchema: { type: 'object' } },
                                    { name: 'vscode__list_files', description: 'The files of the editor.', inputSchema: { type: 'object' } },
                                ],
                            },
                        }),
                    };
                }
                return {
                    ok: true,
                    json: async () => ({
                        jsonrpc: '2.0',
                        id: body.id,
                        result: { content: [{ type: 'text', text: 'the body of the file' }], isError: false },
                    }),
                };
            },
        });
        client.connect({ url: 'http://127.0.0.1:8765/mcp', token: 'tok' });
        const tools = await client.listTools();
        assert.deepStrictEqual(tools.map((tool) => tool.name), ['read_file', 'vscode__list_files']);
        assert.strictEqual(calls[0].url, 'http://127.0.0.1:8765/mcp');
        assert.strictEqual(calls[0].body.method, 'tools/list');
        assert.strictEqual(calls[0].options.headers.Authorization, 'Bearer tok');
        const answer = await client.callTool('read_file', { path: 'a.js' });
        assert.strictEqual(answer.text, 'the body of the file');
        assert.strictEqual(answer.isError, false);
        assert.strictEqual(calls[1].body.method, 'tools/call');
        assert.deepStrictEqual(calls[1].body.params, { name: 'read_file', arguments: { path: 'a.js' } });
        client.close();
    });

    test('says nothing when the server is not there', async () => {
        const client = createMcpClient({ fetchImpl: async () => { throw new Error('no server'); } });
        client.close();
        assert.deepStrictEqual(await client.listTools(), []);
        const answer = await client.callTool('read_file', {});
        assert.strictEqual(answer.text, '');
        assert.strictEqual(answer.isError, false);
    });

    test('reports a refusal of the server', async () => {
        const statuses = [];
        const client = createMcpClient({
            onStatus: (detail) => statuses.push(detail),
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'There is no tool named x.' } }),
            }),
        });
        client.connect({ url: 'http://127.0.0.1:8765/mcp', token: 'tok' });
        assert.deepStrictEqual(await client.listTools(), []);
        assert.strictEqual(statuses.length, 1);
        assert.match(statuses[0], /There is no tool named x/);
        client.close();
    });
});

suite('agent mcp server', () => {
    test('says hello and gives the tools of the editor', async () => {
        const server = createMcpServer({
            listTools: async () => [{ name: 'read_file', description: 'Read a file.', inputSchema: { type: 'object' } }],
        });
        const hello = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
        assert.strictEqual(hello.result.protocolVersion, '2025-03-26');
        assert.strictEqual(hello.result.serverInfo.name, 'vext-vscode');
        assert.ok(hello.result.capabilities.tools);
        const ping = await server.handle({ jsonrpc: '2.0', id: 2, method: 'ping' });
        assert.deepStrictEqual(ping.result, {});
        const list = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
        assert.deepStrictEqual(list.result.tools.map((tool) => tool.name), ['read_file']);
        const unknown = await server.handle({ jsonrpc: '2.0', id: 4, method: 'tools/nope' });
        assert.strictEqual(unknown.error.code, -32601);
    });

    test('calls a tool and refuses an unknown one', async () => {
        const calls = [];
        const server = createMcpServer({
            listTools: async () => [{ name: 'read_file', inputSchema: { type: 'object' } }],
            callTool: async (name, args) => {
                calls.push({ name, args });
                return { text: 'body of a.js', isError: false };
            },
        });
        const answer = await server.handle({
            jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'a.js' } },
        });
        assert.deepStrictEqual(answer.result, { content: [{ type: 'text', text: 'body of a.js' }], isError: false });
        assert.deepStrictEqual(calls, [{ name: 'read_file', args: { path: 'a.js' } }]);
        const missing = await server.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope' } });
        assert.strictEqual(missing.error.code, -32602);
        assert.match(missing.error.message, /There is no tool named nope/);
        const noName = await server.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: {} });
        assert.strictEqual(noName.error.code, -32602);
    });

    test('answers a failure of the tool as a text of the answer', async () => {
        const server = createMcpServer({
            listTools: async () => [{ name: 'read_file', inputSchema: { type: 'object' } }],
            callTool: async () => {
                throw new Error('Файл не найден.');
            },
        });
        const answer = await server.handle({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'read_file' } });
        assert.strictEqual(answer.result.isError, true);
        assert.strictEqual(answer.result.content[0].text, 'Файл не найден.');
    });

    test('reads the resources and the prompts of the server', async () => {
        const server = createMcpServer({ listTools: async () => [] });
        const resources = await server.handle({ jsonrpc: '2.0', id: 9, method: 'resources/list' });
        assert.deepStrictEqual(resources.result.resources.map((item) => item.uri), ['vscode://tools']);
        const read = await server.handle({ jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 'vscode://tools' } });
        assert.strictEqual(read.result.contents[0].mimeType, 'application/json');
        const missing = await server.handle({ jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: 'other://x' } });
        assert.strictEqual(missing.error.code, -32602);
        const prompts = await server.handle({ jsonrpc: '2.0', id: 12, method: 'prompts/list' });
        assert.deepStrictEqual(prompts.result.prompts, []);
    });

    test('says nothing to a notification and answers a broken line', async () => {
        const server = createMcpServer({ listTools: async () => [] });
        assert.strictEqual(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
        const lines = [];
        const output = { write: (text) => lines.push(text) };
        const handlers = {};
        const input = {
            setEncoding() {},
            on(event, handler) { handlers[event] = handler; },
            off() {},
            resume() {},
        };
        const stdio = startStdioServer({ server, input, output });
        await handlers.data('{ not json\n');
        await handlers.data('{"jsonrpc":"2.0","id":13,"method":"ping"}\n');
        const answers = lines.map((line) => JSON.parse(line.trim()));
        assert.strictEqual(answers[0].error.code, -32700);
        assert.deepStrictEqual(answers[1].result, {});
        stdio.close();
    });

    test('keeps the tools of the editor and drops the tools of the server', async () => {        const client = {
            listTools: async () => [
                { name: 'read_file', description: 'The tool of the package.', inputSchema: { type: 'object' } },
                { name: 'vscode__read_file', description: 'A file of the editor.', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
                { name: 'vscode__write_file', description: 'A file of the editor.', inputSchema: { type: 'object' } },
            ],
            callTool: async (name, args) => {
                client.called = { name, args };
                return { text: 'ok', isError: false };
            },
        };
        const provider = createEditorToolProvider({ client });
        const tools = await provider.listTools();
        assert.deepStrictEqual(tools.map((tool) => tool.name), ['read_file', 'write_file']);
        assert.strictEqual(tools[0].description, 'A file of the editor.');
        const answer = await provider.callTool('read_file', { path: 'a.js' });
        assert.deepStrictEqual(client.called, { name: 'vscode__read_file', args: { path: 'a.js' } });
        assert.deepStrictEqual(answer, { text: 'ok', isError: false });
    });

    test('publishes exactly the tools the editor can run', () => {
        const published = protocolTest.CLIENT_TOOLS.map((tool) => tool.name).sort();
        // The catalog of the editor holds the names of the catalog of the server: the
        // model calls `vscode__replace_in_file`.
        assert.deepStrictEqual(published, toolNames().sort());
        // The list of the claim is wider by the old name of the monolith: the server
        // accepts it and maps it to the name of the catalog itself.
        for (const name of published) {
            assert.ok(PROCESSABLE.includes(name), `the claim must hold ${name}`);
        }
        assert.ok(PROCESSABLE.includes('replace_text'));
        for (const tool of protocolTest.CLIENT_TOOLS) {
            assert.strictEqual(typeof tool.description, 'string');
            assert.ok(tool.description.length > 0);
            assert.strictEqual(tool.parameters?.type, 'object');
        }
    });

    test('names a binary that runs the program of the server', () => {
        const electron = mcpServerConfiguration({
            execPath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe',
            serverPath: 'C:\\ext\\dist\\agent-mcp.mjs',
            env: { AI_SERVE_HOME: 'C:\\home' },
        });
        assert.strictEqual(electron.mcpServers.vscode.command, 'C:\\Program Files\\Microsoft VS Code\\Code.exe');
        assert.strictEqual(electron.mcpServers.vscode.env.ELECTRON_RUN_AS_NODE, '1');
        assert.strictEqual(electron.mcpServers.vscode.env.AI_SERVE_HOME, 'C:\\home');
        assert.deepStrictEqual(electron.mcpServers.vscode.args, ['C:\\ext\\dist\\agent-mcp.mjs']);

        const node = mcpServerConfiguration({
            execPath: 'C:\\Program Files\\nodejs\\node.exe',
            serverPath: 'C:\\ext\\dist\\agent-mcp.mjs',
            env: { AI_AGENT_HOME: 'C:\\old' },
        });
        assert.strictEqual(node.mcpServers.vscode.env.ELECTRON_RUN_AS_NODE, undefined);
        assert.strictEqual(node.mcpServers.vscode.env.AI_AGENT_HOME, 'C:\\old');

        const plain = mcpServerConfiguration({ serverPath: '/ext/agent-mcp.mjs', env: {} });
        assert.strictEqual(plain.mcpServers.vscode.command, 'node');
        assert.deepStrictEqual(plain.mcpServers.vscode.env, {});
    });

    test('the program of the server writes its temporary files into the RAM disk', () => {
        const config = mcpServerConfiguration({
            execPath: 'C:\\Program Files\\nodejs\\node.exe',
            serverPath: 'C:\\ext\\dist\\agent-mcp.mjs',
            env: {},
            tempDir: 'R:\\Temp',
        });
        assert.strictEqual(config.mcpServers.vscode.env.TEMP, 'R:\\Temp');
        assert.strictEqual(config.mcpServers.vscode.env.TMP, 'R:\\Temp');
    });
});

suite('agent panel', () => {
    test('renders the modes of the work and a locked down csp', () => {
        const html = agentHtml({
            cssHref: 'https://vscode.local/webview.css',
            scriptHref: 'https://vscode.local/agent.mjs',
            nonce: 'abc',
            cspSource: 'https://vscode.local',
        });
        assert.match(html, /default-src 'none'/);
        assert.match(html, /script-src https:\/\/vscode\.local 'nonce-abc'/);
        // The modes of the interface become the commands of the bus of the server.
        assert.match(html, /data-mode="ask" data-command="ask"/);
        assert.match(html, /data-mode="plan" data-command="ask"/);
        assert.match(html, /data-mode="code" data-command="run"/);
        assert.match(html, /data-mode="auto" data-command="run"/);
        assert.match(html, /id="reconnect"/);
        assert.match(html, /id="stop"/);
        assert.match(html, /id="cancel"/);
        assert.match(html, /id="prompt"/);
        assert.match(html, /id="log"/);
        assert.match(html, /agent-body/);
        assert.match(html, /ph-arrow-clockwise/);
        assert.match(html, /ph-paper-plane-tilt/);
    });

    test('takes the theme of the editor by default', () => {
        const html = agentHtml({
            cssHref: 'https://vscode.local/webview.css',
            scriptHref: 'https://vscode.local/agent.mjs',
            nonce: 'abc',
            cspSource: 'https://vscode.local',
        });
        // The scheme `native` is the default: the panel takes the colours of the theme
        // of the editor itself.
        assert.match(html, /data-theme="native"/);
        const light = agentHtml({
            cssHref: 'a', scriptHref: 'b', nonce: 'c', cspSource: 'd', theme: 'light',
        });
        assert.match(light, /data-theme="light"/);
        const broken = agentHtml({
            cssHref: 'a', scriptHref: 'b', nonce: 'c', cspSource: 'd', theme: 'nonsense',
        });
        assert.match(broken, /data-theme="native"/);
    });
});

suite('agent attachments', () => {
    const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
    );

    test('the bytes decide what a file is', () => {
        // A picture that came as a binary is a picture: the name of the file is only a
        // claim, and the bytes are the fact.
        const picture = detectKind(png, 'application/octet-stream');
        assert.strictEqual(picture.kind, 'image');
        assert.strictEqual(picture.mime, 'image/png');
        const jpeg = detectKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]), '');
        assert.strictEqual(jpeg.kind, 'image');
        assert.strictEqual(jpeg.mime, 'image/jpeg');
        const webp = detectKind(Buffer.concat([
            Buffer.from([0x52, 0x49, 0x46, 0x46]), Buffer.from([0, 0, 0, 0]),
            Buffer.from('WEBP'), Buffer.alloc(8),
        ]), '');
        assert.strictEqual(webp.kind, 'image');
        assert.strictEqual(webp.mime, 'image/webp');
    });

    test('a text is a text, and an SVG is one too', () => {
        const text = detectKind(Buffer.from('# hello'), '');
        assert.strictEqual(text.kind, 'text');
        assert.strictEqual(text.mime, 'text/plain');
        assert.strictEqual(text.text, '# hello');
        // The SVG is XML: a model cannot draw from it as an image, so it goes as the
        // document itself.
        const svg = detectKind(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml');
        assert.strictEqual(svg.kind, 'text');
        assert.strictEqual(svg.mime, 'image/svg+xml');
        assert.match(svg.text, /<svg/);
        const json = detectKind(Buffer.from('{"a":1}'), '');
        assert.strictEqual(json.kind, 'text');
        assert.strictEqual(json.mime, 'application/json');
    });

    test('a binary is a file', () => {
        const binary = detectKind(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]), 'application/octet-stream');
        assert.strictEqual(binary.kind, 'file');
        assert.strictEqual(binary.mime, 'application/octet-stream');
    });

    test('a file is read through the API of the editor', async () => {
        const bytes = png;
        const vscode = {
            Uri: { file: (fsPath) => ({ fsPath, scheme: 'file' }) },
            workspace: {
                fs: {
                    async readFile(uri) {
                        assert.strictEqual(uri.fsPath, 'C:\\work\\pixel.png');
                        return bytes;
                    },
                },
            },
        };
        const attachment = await readAttachment(vscode, 'C:\\work\\pixel.png');
        assert.strictEqual(attachment.name, 'pixel.png');
        assert.strictEqual(attachment.kind, 'image');
        assert.strictEqual(attachment.mime, 'image/png');
        assert.strictEqual(attachment.bytes, bytes.length);
        assert.strictEqual(attachment.data, bytes.toString('base64'));
        // A file that cannot be read is no attachment.
        assert.strictEqual(await readAttachment(vscode, ''), null);
    });
});

suite('agent models', () => {
    const config = {
        model: 'minimax/minimax-m3.1-flash',
        completion: { model: 'deepseek/deepseek-v4.1-flash' },
        modelGroups: {
            small: [{ model: 'openai/gpt-6-luna' }, 'anthropic/claude-haiku-5.5'],
        },
        modelFamilies: {
            gemini: ['google/gemini-4-hydrogen'],
        },
    };

    test('the list of the agent holds the model of the house and the groups', () => {
        const names = modelNames(config, 'agent');
        assert.strictEqual(names[0], 'minimax/minimax-m3.1-flash');
        assert.ok(names.includes('openai/gpt-6-luna'));
        assert.ok(names.includes('anthropic/claude-haiku-5.5'));
        assert.ok(names.includes('google/gemini-4-hydrogen'));
    });

    test('the list of the completion holds the model of the completion', () => {
        const names = modelNames(config, 'completion');
        // The model of the completion comes first: it is the model of the ghost text.
        assert.strictEqual(names[0], 'deepseek/deepseek-v4.1-flash');
        assert.ok(names.includes('openai/gpt-6-luna'));
    });

    test('the groups and the families are the shortcuts of the picker', () => {
        const options = modelOptions(config, 'agent');
        // The shortcuts come first: the server picks the member of them that fits.
        assert.strictEqual(options[0].id, 'group:small');
        assert.strictEqual(options[0].group, true);
        assert.match(options[0].label, /группа: small/);
        assert.ok(options.some((option) => option.id === 'family:gemini' && option.group === true));
        // And the concrete models after them.
        const model = options.find((option) => option.id === 'minimax/minimax-m3.1-flash');
        assert.strictEqual(model.group, false);
    });

    test('the label of a model is the name without the vendor', () => {
        const options = modelOptions(config, 'agent');
        const deepseek = options.find((option) => option.id === 'minimax/minimax-m3.1-flash');
        assert.strictEqual(deepseek.label, 'minimax-m3.1-flash');
        assert.strictEqual(deepseek.title, 'minimax/minimax-m3.1-flash');
    });

    test('the DeepSeek of the 14th of December is a model of the agent, and the completion may name it', () => {
        // The server publishes the model in a family of its own: the agent picks it by name,
        // and the label keeps the date — the two DeepSeek differ by it.
        const house = {
            ...config,
            modelFamilies: { ...config.modelFamilies, deepseek: ['deepseek/deepseek-v4.1-flash-1214'] },
        };
        const agent = modelOptions(house, 'agent');
        const flash = agent.find((option) => option.id === 'deepseek/deepseek-v4.1-flash-1214');
        assert.strictEqual(flash.label, 'deepseek-v4.1-flash-1214');
        assert.strictEqual(flash.title, 'deepseek/deepseek-v4.1-flash-1214');
        assert.strictEqual(flash.group, false);
        assert.ok(agent.some((option) => option.id === 'family:deepseek' && option.group === true));
        // The completion may name the same model, and it keeps its own model first.
        const completion = modelOptions(house, 'completion');
        assert.ok(completion.some((option) => option.id === 'deepseek/deepseek-v4.1-flash-1214'));
        assert.strictEqual(modelNames(house, 'completion')[0], 'deepseek/deepseek-v4.1-flash');
        // The settings take the name as it is — for the agent and for the completion alike.
        const both = (key) => (key === 'vext.agent.model' || key === 'vext.agent.completion.model' ? 'deepseek/deepseek-v4.1-flash-1214' : undefined);
        const named = readAgentSettings(both);
        assert.strictEqual(named.model, 'deepseek/deepseek-v4.1-flash-1214');
        assert.strictEqual(named.completionModel, 'deepseek/deepseek-v4.1-flash-1214');
        // Without a choice of its own the completion keeps its default — the other DeepSeek.
        const agentOnly = readAgentSettings((key) => (key === 'vext.agent.model' ? 'deepseek/deepseek-v4.1-flash-1214' : undefined));
        assert.strictEqual(agentOnly.completionModel, 'deepseek/deepseek-v4.1-flash');
    });

    test('the catalog is read from the configuration of the server', async () => {
        const client = {
            async readResource(uri) {
                assert.strictEqual(uri, 'ai-serve://config');
                return JSON.stringify(config);
            },
        };
        const catalog = await readModelCatalog(client);
        assert.strictEqual(catalog.model, 'minimax/minimax-m3.1-flash');
        assert.ok(catalog.agent.some((option) => option.id === 'openai/gpt-6-luna'));
        assert.ok(catalog.completion.some((option) => option.id === 'deepseek/deepseek-v4.1-flash'));
        // A server that says nothing gives an empty list, not an error.
        const broken = await readModelCatalog({
            async readResource() { return 'not json'; },
        });
        assert.deepStrictEqual(broken.agent, []);
        assert.deepStrictEqual(broken.completion, []);
        const none = await readModelCatalog(null);
        assert.deepStrictEqual(none.agent, []);
    });
});

suite('agent settings', () => {
    test('reads defaults and spawn inputs', async () => {
        const values = new Map([
            ['vext.agent.port', 8765],
            ['vext.agent.token', ''],
            ['vext.agent.openaiBaseUrl', 'https://example.test/v1'],
            ['vext.agent.openaiApiKey', ''],
            ['vext.agent.launch', false],
            ['vext.agent.command', 'ai'],
            ['vext.agent.server', 'auto'],
            ['vext.agent.approve', 'nope'],
            ['vext.agent.completion.enabled', true],
            ['vext.agent.completion.debounceMs', 350],
        ]);
        const settings = readAgentSettings((key) => values.get(key));
        assert.strictEqual(settings.port, 8765);
        assert.strictEqual(settings.debounceMs, 350);
        assert.strictEqual(settings.completionModel, 'deepseek/deepseek-v4.1-flash');
        assert.strictEqual(settings.command, 'ai');
        assert.strictEqual(settings.server, 'auto');
        // The shell of the 0.3.0 is a dashboard: the service runs headless.
        assert.deepStrictEqual(spawnArgs({ ...settings, server: 'ai-serve' }), ['serve', '--headless', '--port', '8765']);
        assert.deepStrictEqual(spawnArgs({ ...settings, server: 'ai' }), ['serve', '--port', '8765']);
        assert.deepStrictEqual(spawnArgs({ ...settings, port: 0 }), ['serve']);
        const env = await spawnEnv({ PATH: 'C:\\bin' }, { ...settings, openaiApiKey: 'secret' });
        assert.strictEqual(env.OPENAI_BASE_URL, 'https://example.test/v1');
        assert.strictEqual(env.OPENAI_API_KEY, 'secret');
        // The PATH of the machine comes first, and the entries of the base stay: a program
        // installed after the editor started has to be found.
        assert.ok(env.PATH.includes('C:\\bin'), 'the entries of the base stay');
        const untouched = await spawnEnv({ PATH: 'C:\\bin' }, { ...settings, openaiBaseUrl: '', openaiApiKey: '' });
        assert.strictEqual(untouched.OPENAI_API_KEY, undefined);
    });

    test('the budget of the turns is the setting of the user', () => {
        // The setting of the user **is** the budget — not a multiplier. The user knows
        // his project better than the house does.
        assert.strictEqual(budgetOfTurns(40, 0), 40, 'the setting of zero leaves the budget');
        assert.strictEqual(budgetOfTurns(40, 120), 120, 'the setting of 120 gives 120 turns');
        assert.strictEqual(budgetOfTurns(40, 200), 200);
        // The ceiling of the server: `AI_SERVE_MAX_TURNS` is 200.
        assert.strictEqual(budgetOfTurns(40, 500), 200);
        // The budget of the mode is the floor: a smaller setting would cut the work
        // short.
        assert.strictEqual(budgetOfTurns(40, 10), 40);
        assert.strictEqual(budgetOfTurns(8, 1), 8);
        // A broken budget is no budget.
        assert.strictEqual(budgetOfTurns(0, 120), undefined);
        assert.strictEqual(budgetOfTurns(-1, 120), undefined);
        assert.strictEqual(budgetOfTurns('40', 120), undefined);
        assert.strictEqual(budgetOfTurns(undefined, 120), undefined);
    });

    test('the server keeps the keys of the machine', async () => {
        // The keys of the house live in the environment of the machine, and the config
        // of the house names them (`{"env": "ROUTERAI_API_KEY"}`). The server is a child
        // of the editor, so it must see them — an empty base took them away, and the
        // server answered with `401`.
        const machine = { PATH: 'C:\\bin', ROUTERAI_API_KEY: 'key-of-the-house' };
        const env = await spawnEnv(machine, { openaiBaseUrl: '', openaiApiKey: '' });
        assert.strictEqual(env.ROUTERAI_API_KEY, 'key-of-the-house');
        assert.ok(env.PATH.includes('C:\\bin'), 'the entries of the base stay');
        // The settings of the editor win over the environment of the machine.
        const overridden = await spawnEnv(machine, { openaiBaseUrl: 'https://example.test/v1', openaiApiKey: 'secret' });
        assert.strictEqual(overridden.OPENAI_BASE_URL, 'https://example.test/v1');
        assert.strictEqual(overridden.OPENAI_API_KEY, 'secret');
        // The key of the house is still there: the server may have several backends.
        assert.strictEqual(overridden.ROUTERAI_API_KEY, 'key-of-the-house');
        // An environment without a base has no keys of its own — and the PATH of the
        // machine is there anyway: the machine is always the machine.
        const bare = await spawnEnv(undefined, { openaiBaseUrl: '', openaiApiKey: '' });
        assert.strictEqual(bare.OPENAI_API_KEY, undefined);
        assert.strictEqual(typeof bare.PATH, 'string');
    });

    test('the temp of the house goes into the environment of the server', async () => {
        // The server and everything under it write their temporary files into the RAM
        // disk of the machine — the SSD of the user is not worn out by a run.
        const settings = readAgentSettings((key) => (key === 'vext.tempDir' ? 'R:\\Temp' : undefined));
        assert.strictEqual(settings.tempDir, path.resolve('R:\\Temp'));
        const env = await spawnEnv({ PATH: 'C:\\bin' }, settings);
        assert.strictEqual(env.TEMP, path.resolve('R:\\Temp'));
        assert.strictEqual(env.TMP, path.resolve('R:\\Temp'));
        // The keys of the machine are still there.
        assert.ok(env.PATH.includes('C:\\bin'), 'the entries of the base stay');
    });

    test('an empty completion model falls back to the model of the server', () => {
        const settings = readAgentSettings((key) => (key === 'vext.agent.completion.model' ? '  ' : undefined));
        assert.strictEqual(settings.completionModel, 'deepseek/deepseek-v4.1-flash');
    });

    test('the completion model is any name the server knows', () => {
        // The list of the setting is a suggestion: a model of a gateway that the house
        // does not know yet still works, and the server refuses the names it does not.
        const settings = readAgentSettings((key) => (key === 'vext.agent.completion.model' ? 'some/new-model-v2' : undefined));
        assert.strictEqual(settings.completionModel, 'some/new-model-v2');
        const group = readAgentSettings((key) => (key === 'vext.agent.completion.model' ? 'group:small' : undefined));
        assert.strictEqual(group.completionModel, 'group:small');
    });

    test('the model of the agent is empty by default', () => {
        // Empty means the model of the house: the server picks it, and the panel may
        // name another one for a run.
        const empty = readAgentSettings(() => undefined);
        assert.strictEqual(empty.model, '');
        const named = readAgentSettings((key) => (key === 'vext.agent.model' ? 'deepseek/deepseek-v4.1-flash' : undefined));
        assert.strictEqual(named.model, 'deepseek/deepseek-v4.1-flash');
    });

    test('tries the package first and the monolith after', () => {
        assert.deepStrictEqual(serverCommands({ server: 'auto', command: '' }), ['ai-serve', 'ai']);
        assert.deepStrictEqual(serverCommands({ server: 'ai-serve', command: '' }), ['ai-serve']);
        assert.deepStrictEqual(serverCommands({ server: 'ai', command: '' }), ['ai']);
        assert.deepStrictEqual(serverCommands({ server: 'auto', command: 'D:\\bin\\ai.exe' }), ['D:\\bin\\ai.exe']);
        assert.deepStrictEqual(serverCommands({}), ['ai-serve', 'ai']);
    });

    test('every completion model enum id round-trips through readAgentSettings', () => {
        const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
        const ids = pkg.contributes.configuration.properties['vext.agent.completion.model'].enum;
        for (const id of ids) {
            const settings = readAgentSettings((key) => (key === 'vext.agent.completion.model' ? id : undefined));
            assert.strictEqual(settings.completionModel, id);
        }
    });

    test('a completion setting change does not reconnect the agent', () => {
        const reconnects = (changed) => shouldReconnectAgent((section) => changed.includes(section));
        assert.strictEqual(reconnects(['vext.agent.completion.model']), false);
        assert.strictEqual(reconnects(['vext.agent.completion.enabled']), false);
        assert.strictEqual(reconnects(['vext.agent.completion.debounceMs']), false);
        assert.strictEqual(reconnects(['vext.agent.approve']), false);
        assert.strictEqual(reconnects(['vext.agent.port']), true);
        assert.strictEqual(reconnects(['vext.agent.token']), true);
        assert.strictEqual(reconnects(['vext.agent.openaiBaseUrl']), true);
        assert.strictEqual(reconnects(['vext.agent.openaiApiKey']), true);
        assert.strictEqual(reconnects(['vext.agent.server']), true);
        assert.strictEqual(reconnects(['vext.agent.command']), true);
        assert.strictEqual(reconnects(['vext.agent.launch']), true);
        assert.strictEqual(reconnects(['vext.agent.command']), true);
        // The temp of the house is the environment of the server: it is a new server.
        assert.strictEqual(reconnects(['vext.tempDir']), true);
    });

    function host() {
        let provider = null;
        const vscode = {
            Range: class Range {
                constructor(startLine, startCharacter, endLine, endCharacter) {
                    this.start = { line: startLine, character: startCharacter };
                    this.end = { line: endLine, character: endCharacter };
                }
            },
            languages: {
                registerInlineCompletionItemProvider(_selector, value) {
                    provider = value;
                    return { dispose() {} };
                },
            },
        };
        return {
            vscode,
            provider: () => provider,
        };
    }

    test('ghost text inserts at the cursor and sends the whole document', async () => {
        let sent = null;
        const client = { request(body) { sent = body; return Promise.resolve('next'); } };
        const { vscode, provider } = host();
        registerAgentCompletion(vscode, client, () => ({
            completionEnabled: true, debounceMs: 0, completionModel: 'x-ai/grok-4.7',
        }));
        const items = await provider().provideInlineCompletionItems(
            { languageId: 'javascript', uri: { scheme: 'untitled' }, version: 1, getText: () => 'const n = ' },
            { line: 0, character: 10 },
            {},
            { isCancellationRequested: false },
        );
        // The contract of the bridge of the 0.3.0: the file, the caret, the path, the
        // language and the model. The model of the completion is the one of the user,
        // and it is separate from the model of the agent.
        assert.strictEqual(sent.type, 'complete');
        assert.strictEqual(sent.content, 'const n = ');
        assert.strictEqual(sent.cursor.line, 0);
        assert.strictEqual(sent.cursor.character, 10);
        assert.strictEqual(sent.model, 'x-ai/grok-4.7');
        assert.strictEqual(sent.files, undefined);
        assert.strictEqual(sent.references, undefined);
        assert.strictEqual(sent.problems, undefined);
        assert.strictEqual(items.items[0].insertText, 'next');
        assert.strictEqual(items.items[0].filterText, 'next');
        assert.deepStrictEqual(items.items[0].range.start, { line: 0, character: 10 });
        assert.deepStrictEqual(items.items[0].range.end, { line: 0, character: 10 });
    });

    test('the whole document goes to the server, and the caret is the true one', async () => {
        let sent = null;
        const client = { request(body) { sent = body; return Promise.resolve('length'); } };
        const { vscode, provider } = host();
        const focused = {
            languageId: 'javascript',
            uri: { scheme: 'file', fsPath: 'C:\\work\\src\\a.js', toString() { return 'file:///C:/work/src/a.js'; } },
            version: 1,
            getText: () => 'import x from "./util.js";\n\nconst n = ',
        };
        const other = {
            languageId: 'javascript',
            uri: { scheme: 'file', fsPath: 'C:\\work\\src\\util.js', toString() { return 'file:///C:/work/src/util.js'; } },
            getText: () => 'export function total(items) {\n  return items.length;\n}\n',
        };
        vscode.window = { visibleTextEditors: [{ document: focused }, { document: other }] };
        vscode.workspace = { workspaceFolders: [{ uri: { fsPath: 'C:\\work' } }] };
        registerAgentCompletion(vscode, client, () => ({
            completionEnabled: true, debounceMs: 0, completionModel: 'gpt-6-luna',
        }));
        const items = await provider().provideInlineCompletionItems(
            focused,
            { line: 2, character: 10 },
            {},
            { isCancellationRequested: false },
        );
        assert.strictEqual(sent.content, 'import x from "./util.js";\n\nconst n = ');
        assert.strictEqual(sent.path, 'C:\\work\\src\\a.js');
        assert.strictEqual(sent.cursor.line, 2);
        assert.strictEqual(sent.cursor.character, 10);
        assert.strictEqual(items.items[0].insertText, 'length');
        assert.deepStrictEqual(items.items[0].range.start, { line: 2, character: 10 });
        assert.deepStrictEqual(items.items[0].range.end, { line: 2, character: 10 });
    });

    test('a later cursor is not dropped while an older request is in flight', async () => {
        let release = () => {};
        const sent = [];
        const client = {
            request(body) {
                sent.push(body.cursor.character);
                if (body.cursor.character === 1) {
                    return new Promise((resolve) => { release = () => resolve('stale'); });
                }
                return Promise.resolve('fresh');
            },
        };
        const { vscode, provider } = host();
        registerAgentCompletion(vscode, client, () => ({
            completionEnabled: true, debounceMs: 0, completionModel: 'gpt-6-luna',
        }));
        const doc = { languageId: 'javascript', uri: { scheme: 'untitled' }, version: 1, getText: () => 'a' };
        const first = provider().provideInlineCompletionItems(doc, { line: 0, character: 1 }, {}, { isCancellationRequested: false });
        const until = Date.now() + 1000;
        while (sent.length < 1 && Date.now() < until) await new Promise((resolve) => queueMicrotask?.(resolve));
        const second = await provider().provideInlineCompletionItems(
            { ...doc, getText: () => 'ab' },
            { line: 0, character: 2 },
            {},
            { isCancellationRequested: false },
        );
        release();
        assert.strictEqual(await first, undefined);
        assert.deepStrictEqual(sent, [1, 2]);
        assert.strictEqual(second.items[0].insertText, 'fresh');
        assert.strictEqual(second.items[0].filterText, 'fresh');
        assert.deepStrictEqual(second.items[0].range.start, { line: 0, character: 2 });
        assert.deepStrictEqual(second.items[0].range.end, { line: 0, character: 2 });
    });

    test('a suggestion is not shown after an unrelated edit', async () => {
        let ready = false;
        let release = () => {};
        const client = {
            request() {
                return new Promise((resolve) => {
                    ready = true;
                    release = () => resolve('1');
                });
            },
        };
        const { vscode, provider } = host();
        const doc = {
            languageId: 'javascript',
            uri: { scheme: 'untitled', fsPath: 'mem' },
            version: 1,
            getText: () => 'const a = ',
        };
        vscode.window = {
            activeTextEditor: { document: doc, selection: { active: { line: 0, character: 10 } } },
        };
        registerAgentCompletion(vscode, client, () => ({
            completionEnabled: true, debounceMs: 0, completionModel: 'gpt-6-luna',
        }));
        const pending = provider().provideInlineCompletionItems(doc, { line: 0, character: 10 }, {}, { isCancellationRequested: false });
        const until = Date.now() + 1000;
        while (!ready && Date.now() < until) await new Promise((resolve) => queueMicrotask?.(resolve));
        assert.strictEqual(ready, true);
        doc.version = 2;
        doc.getText = () => 'let other = 1;\n';
        vscode.window.activeTextEditor.selection.active = { line: 0, character: 0 };
        release();
        assert.strictEqual(await pending, undefined);
    });

    test('typed text that matches the suggestion leaves only the rest as ghost text', async () => {
        let ready = false;
        let release = () => {};
        const client = {
            request() {
                return new Promise((resolve) => {
                    ready = true;
                    release = () => resolve('1;');
                });
            },
        };
        const { vscode, provider } = host();
        const doc = {
            languageId: 'javascript',
            uri: { scheme: 'untitled', fsPath: 'mem' },
            version: 1,
            getText: () => 'const a = ',
        };
        vscode.window = {
            activeTextEditor: { document: doc, selection: { active: { line: 0, character: 10 } } },
        };
        registerAgentCompletion(vscode, client, () => ({
            completionEnabled: true, debounceMs: 0, completionModel: 'gpt-6-luna',
        }));
        const pending = provider().provideInlineCompletionItems(doc, { line: 0, character: 10 }, {}, { isCancellationRequested: false });
        const until = Date.now() + 1000;
        while (!ready && Date.now() < until) await new Promise((resolve) => queueMicrotask?.(resolve));
        assert.strictEqual(ready, true);
        doc.version = 2;
        doc.getText = () => 'const a = 1';
        vscode.window.activeTextEditor.selection.active = { line: 0, character: 11 };
        release();
        const items = await pending;
        assert.strictEqual(items.items[0].insertText, ';');
        assert.strictEqual(items.items[0].filterText, ';');
        assert.deepStrictEqual(items.items[0].range.start, { line: 0, character: 11 });
        assert.deepStrictEqual(items.items[0].range.end, { line: 0, character: 11 });
    });

    test('a cancelled completion does not publish an empty list', async () => {
        const client = { request() { return Promise.resolve('next'); } };
        const { vscode, provider } = host();
        registerAgentCompletion(vscode, client, () => ({
            completionEnabled: true, debounceMs: 0, completionModel: 'gpt-6-luna',
        }));
        const items = await provider().provideInlineCompletionItems(
            { languageId: 'javascript', uri: { scheme: 'untitled' }, version: 1, getText: () => 'a' },
            { line: 0, character: 1 },
            {},
            { isCancellationRequested: true },
        );
        assert.strictEqual(items, undefined);
    });

    test('does not adopt a launch the user stopped', () => {
        const found = { pid: 42 };
        const spawnError = new Error('spawn ai ENOENT');
        assert.strictEqual(launchOutcome({ cancelled: false, spawnError: null, found }), 'adopt');
        assert.strictEqual(launchOutcome({ cancelled: true, spawnError: null, found }), 'cancelled');
        assert.strictEqual(launchOutcome({ cancelled: true, spawnError: null, found: null }), 'cancelled');
        assert.strictEqual(launchOutcome({ cancelled: false, spawnError: null, found: null }), 'timeout');
        assert.strictEqual(launchOutcome({ cancelled: false, spawnError, found: null }), 'spawn-error');
        assert.strictEqual(launchOutcome({ cancelled: true, spawnError, found }), 'spawn-error');
    });

    test('kills the owned live pid even when the shell pid differs', () => {
        assert.strictEqual(shouldKillSpawnedPid({ ownPid: 42, spawnedPid: 42, livePid: 42 }), true);
        assert.strictEqual(shouldKillSpawnedPid({ ownPid: 42, spawnedPid: 7, livePid: 42 }), true);
        assert.strictEqual(shouldKillSpawnedPid({ ownPid: 42, spawnedPid: 7, livePid: 99 }), false);
        assert.strictEqual(shouldKillSpawnedPid({ ownPid: 42, spawnedPid: 42, livePid: 99 }), false);
        assert.strictEqual(shouldKillSpawnedPid({ ownPid: 7, spawnedPid: 42, livePid: 42 }), false);
        assert.strictEqual(shouldKillSpawnedPid({ ownPid: null, spawnedPid: null, livePid: 42 }), false);
        assert.strictEqual(shouldKillSpawnedPid({ ownPid: 42, spawnedPid: 42, livePid: null }), false);
    });

    test('package.json contributes the agent view, commands, and settings', () => {
        const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
        const ids = pkg.contributes.commands.map((command) => command.command);
        assert.ok(ids.includes('vext.agent.start'));
        assert.ok(ids.includes('vext.agent.stop'));
        assert.ok(ids.includes('vext.agent.reconnect'));
        assert.ok(ids.includes('vext.agent.tools'));
        assert.ok(ids.includes('vext.agent.mcp'));
        assert.ok(pkg.contributes.views.agentView.some((view) => view.id === 'vext.agentView'));
        assert.strictEqual(pkg.contributes.configuration.properties['vext.agent.port'].default, 0);
        assert.strictEqual(pkg.contributes.configuration.properties['vext.agent.launch'].default, false);
        assert.strictEqual(pkg.contributes.configuration.properties['vext.agent.completion.debounceMs'].default, 350);
        const completionModel = pkg.contributes.configuration.properties['vext.agent.completion.model'];
        // The model of the completion is separate from the model of the agent.
        assert.strictEqual(completionModel.default, 'deepseek/deepseek-v4.1-flash');
        assert.ok(completionModel.enum.includes('deepseek/deepseek-v4.1-flash'));
        // The DeepSeek of the agent is fit for the ghost text too: it is in the list, and the
        // default of the completion stays the other DeepSeek.
        assert.ok(completionModel.enum.includes('deepseek/deepseek-v4.1-flash-1214'));
        assert.ok(completionModel.enum.includes('group:small'));
        assert.match(completionModel.description, /separate from the model of the agent/);
        const server = pkg.contributes.configuration.properties['vext.agent.server'];
        assert.deepStrictEqual(server.enum, ['auto', 'ai-serve', 'ai']);
        assert.strictEqual(server.default, 'auto');
        assert.strictEqual(pkg.contributes.configuration.properties['vext.agent.command'].default, '');
        for (const key of ['vext.agent.command', 'vext.agent.server', 'vext.agent.launch', 'vext.agent.openaiBaseUrl', 'vext.agent.openaiApiKey', 'vext.agent.approve']) {
            assert.strictEqual(pkg.contributes.configuration.properties[key].scope, 'machine');
        }
    });
});

suite('agent processing', () => {
    const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vext-process-'));
    const diskIo = (root) => {
        const fsp = fs.promises;
        return {
            root,
            async readFile(abs) {
                try {
                    return await fsp.readFile(abs);
                } catch (error) {
                    if (error?.code === 'ENOENT') {
                        return null;
                    }
                    throw error;
                }
            },
            async writeFile(abs, text) {
                await fsp.mkdir(path.dirname(abs), { recursive: true });
                await fsp.writeFile(abs, text, 'utf8');
            },
            async deleteFile(abs) {
                await fsp.unlink(abs);
            },
            async stat(abs) {
                try {
                    const info = await fsp.stat(abs);
                    return { isFile: info.isFile(), isDirectory: info.isDirectory(), isSymbolicLink: false, size: info.size };
                } catch (error) {
                    if (error?.code === 'ENOENT') {
                        return null;
                    }
                    throw error;
                }
            },
            async readdir(abs) {
                const entries = await fsp.readdir(abs, { withFileTypes: true });
                return entries.map((entry) => ({
                    name: entry.name,
                    isFile: entry.isFile(),
                    isDirectory: entry.isDirectory(),
                    isSymbolicLink: entry.isSymbolicLink(),
                }));
            },
            async copy(from, to, { isDirectory = false } = {}) {
                if (isDirectory) {
                    await fsp.cp(from, to, { recursive: true });
                    return;
                }
                await fsp.mkdir(path.dirname(to), { recursive: true });
                await fsp.copyFile(from, to);
            },
            spawn() {
                throw new Error('Терминал редактора недоступен.');
            },
        };
    };

    test('processing host does not import node fs or child_process', () => {
        const source = fs.readFileSync(new URL('../src/agent/processing.mjs', import.meta.url), 'utf8');
        assert.doesNotMatch(source, /node:fs|node:child_process|node:path/);
        const launch = fs.readFileSync(new URL('../src/agent/index.mjs', import.meta.url), 'utf8');
        assert.doesNotMatch(launch, /node:fs|node:child_process|node:path/);
        const endpoint = fs.readFileSync(new URL('../src/agent/endpoint.mjs', import.meta.url), 'utf8');
        assert.doesNotMatch(endpoint, /node:fs|node:os|node:path/);
        // The one exception is the transport of the Agent Client Protocol: the protocol
        // is a stream of lines over the standard input of a child process, and there is
        // no API of the editor that speaks it.
        const acp = fs.readFileSync(new URL('../src/agent/acp.mjs', import.meta.url), 'utf8');
        assert.doesNotMatch(acp, /node:fs|node:path/);
    });

    test('reads, edits, and deletes inside the work directory', async () => {
        const dir = temp();
        try {
            fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
            fs.mkdirSync(path.join(dir, 'sub'));
            fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'needle');
            const io = diskIo(dir);
            const read = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(read.output, /# a\.txt — строки 1-1 из 1/);
            assert.match(read.output, /1\| hello/);
            assert.strictEqual(read.summary, 'a.txt: строки 1-1/1');
            const replaced = await executeProcessing({
                name: 'replace_text', args: { path: 'a.txt', search: 'hello', replacement: 'hi', all: false },
            }, io);
            assert.deepStrictEqual(replaced.changes, [{ op: 'edit', path: 'a.txt' }]);
            assert.strictEqual(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hi');
            const created = await executeProcessing({
                name: 'write_file', args: { path: 'sub/c.txt', content: 'new', overwrite: false },
            }, io);
            assert.deepStrictEqual(created.changes, [{ op: 'create', path: 'sub/c.txt' }]);
            const blocked = await executeProcessing({
                name: 'write_file', args: { path: 'a.txt', content: 'no', overwrite: false },
            }, io);
            assert.match(blocked.error, /overwrite=false/);
            const found = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: null, regex: false, scope: 'all' } }, io);
            assert.match(found.output, /sub\/b\.txt:1: needle/);
            const listed = await executeProcessing({ name: 'list_files', args: { path: '.', depth: 2, include_hidden: false } }, io);
            assert.match(listed.output, /sub\//);
            assert.match(listed.output, /a\.txt/);
            const removed = await executeProcessing({ name: 'delete_file', args: { path: 'a.txt' } }, io);
            assert.deepStrictEqual(removed.changes, [{ op: 'delete', path: 'a.txt' }]);
            assert.strictEqual(fs.existsSync(path.join(dir, 'a.txt')), false);
            const outside = await executeProcessing({ name: 'read_file', args: { path: '../secret' } }, io);
            assert.match(outside.error, /вне рабочего каталога/);
            const secret = await executeProcessing({ name: 'read_file', args: { path: '.env' } }, io);
            assert.match(secret.error, /секретами/);
            const crlf = path.join(dir, 'win.txt');
            fs.writeFileSync(crlf, 'one\r\ntwo\r\nthree');
            // The search with the line endings of the model is applied to the CRLF file,
            // and the file keeps its CRLF endings.
            const lineEnding = await executeProcessing({
                name: 'replace_text', args: { path: 'win.txt', search: 'one\ntwo', replacement: 'x', all: false },
            }, io);
            assert.ok(!lineEnding.error, `the LF search is applied to the CRLF file: ${lineEnding.error}`);
            assert.strictEqual(fs.readFileSync(crlf, 'utf8'), 'x\r\nthree');
            // The indentation lost by the model is tolerated, the found indentation is kept.
            const indent = path.join(dir, 'indent.js');
            fs.writeFileSync(indent, '  if (a) {\n    run();\n  }\n');
            const squared = await executeProcessing({
                name: 'replace_text', args: { path: 'indent.js', search: 'if (a) {\nrun();\n}', replacement: 'if (a) {\nconst next = 1;\n}', all: false },
            }, io);
            assert.ok(!squared.error, `the trimmed search is applied: ${squared.error}`);
            // The replacement is aligned to the indentation of the found lines.
            assert.strictEqual(fs.readFileSync(indent, 'utf8'), '  if (a) {\n  const next = 1;\n  }\n');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('uses an open editor buffer for read and replace', async () => {
        const dir = temp();
        try {
            const abs = path.join(dir, 'a.txt');
            fs.writeFileSync(abs, 'disk');
            let saved = 0;
            let applied = null;
            const doc = {
                uri: { scheme: 'file', fsPath: abs },
                isDirty: true,
                getText: () => 'alpha beta',
                positionAt: (offset) => ({ line: 0, character: offset }),
                save: async () => {
                    saved += 1;
                    return true;
                },
            };
            const vscode = {
                Uri: { file: (file) => ({ fsPath: file, scheme: 'file' }) },
                Position: class { constructor(line, character) { this.line = line; this.character = character; } },
                Range: class { constructor(start, end) { this.start = start; this.end = end; } },
                WorkspaceEdit: class { replace(uri, range, text) { this.uri = uri; this.range = range; this.text = text; } },
                workspace: {
                    workspaceFolders: [{ uri: { scheme: 'file', fsPath: dir } }],
                    textDocuments: [doc],
                    applyEdit: async (edit) => {
                        applied = edit;
                        return true;
                    },
                    fs: {
                        stat: async () => ({ type: 1, size: 4 }),
                        readFile: async () => {
                            throw new Error('workspace.fs.readFile');
                        },
                        writeFile: async () => {
                            throw new Error('workspace.fs.writeFile');
                        },
                        createDirectory: async () => {},
                        delete: async () => {
                            throw new Error('workspace.fs.delete');
                        },
                        readDirectory: async () => [],
                    },
                },
                window: {},
            };
            const io = createWorkspaceIo(vscode, dir);
            const read = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(read.output, /alpha beta/);
            assert.doesNotMatch(read.output, /disk/);
            const replaced = await executeProcessing({
                name: 'replace_text', args: { path: 'a.txt', search: 'alpha', replacement: 'gamma', all: false },
            }, io);
            assert.strictEqual(applied.text, 'gamma beta');
            assert.strictEqual(saved, 1);
            assert.deepStrictEqual(replaced.changes, [{ op: 'edit', path: 'a.txt' }]);
            assert.strictEqual(fs.readFileSync(abs, 'utf8'), 'disk');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('reports a command from the editor terminal', async () => {
        const dir = temp();
        try {
            const io = diskIo(dir);
            let launched = null;
            io.spawn = async (spec) => {
                launched = spec;
                return { exitCode: 0, timedOut: false, cancelled: false, durationMs: 4, truncated: false, stdout: 'hi\n', stderr: '', error: null };
            };
            const result = await executeProcessing({
                name: 'run_command', args: { command: 'echo hi', shell: '', cwd: null, timeout_seconds: 5, reason: 'test' },
            }, io);
            assert.match(launched.commandLine, /echo hi/);
            assert.match(result.output, /exit code 0/);
            assert.match(result.output, /hi/);
            assert.strictEqual(result.summary, 'exit code 0');
            fs.writeFileSync(path.join(dir, 'hi.cmd'), '@echo off\r\n');
            const script = await executeProcessing({
                name: 'run_script', args: { path: 'hi.cmd', args: ['--x'], shell: '', cwd: null, timeout_seconds: null, reason: 'test' },
            }, io);
            assert.strictEqual(script.summary, 'exit code 0');
            assert.match(launched.commandLine, /hi\.cmd/);
            assert.match(launched.commandLine, /--x/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('writes through workspace.fs and runs in the integrated terminal', async () => {
        const written = [];
        let execution = null;
        let endListener = null;
        const vscode = {
            Uri: {
                file: (file) => ({ fsPath: file, scheme: 'file' }),
                joinPath: (base, ...parts) => ({ fsPath: [base.fsPath, ...parts].join('/'), scheme: base.scheme }),
            },
            workspace: {
                workspaceFolders: [{ uri: { scheme: 'file', fsPath: 'C:\\work' } }],
                textDocuments: [],
                fs: {
                    stat: async (uri) => {
                        if (uri.fsPath.replace(/\\/g, '/').toLowerCase().endsWith('/a.txt')) {
                            const error = new Error('missing');
                            error.code = 'FileNotFound';
                            throw error;
                        }
                        return { type: 2, size: 0 };
                    },
                    readDirectory: async () => [['a.txt', 1]],
                    createDirectory: async () => {},
                    writeFile: async (uri, bytes) => {
                        written.push({ uri, text: new TextDecoder().decode(bytes) });
                    },
                    readFile: async () => new TextEncoder().encode('a'),
                    delete: async () => {},
                },
            },
            window: {
                createTerminal() {
                    return {
                        shellIntegration: {
                            executeCommand(line) {
                                execution = {
                                    line,
                                    read: async function* read() {
                                        yield 'hi\n';
                                    },
                                };
                                queueMicrotask(() => endListener?.({ execution, exitCode: 0 }));
                                return execution;
                            },
                        },
                        dispose() {},
                    };
                },
                onDidEndTerminalShellExecution(listener) {
                    endListener = listener;
                    return { dispose() {} };
                },
            },
        };
        const io = createWorkspaceIo(vscode, 'C:\\work');
        const created = await executeProcessing({
            name: 'write_file', args: { path: 'a.txt', content: 'hi', overwrite: true },
        }, io);
        assert.deepStrictEqual(created.changes, [{ op: 'create', path: 'a.txt' }]);
        assert.strictEqual(written[0].text, 'hi');
        const ran = await executeProcessing({
            name: 'run_command', args: { command: 'echo hi', shell: 'cmd', cwd: null, timeout_seconds: 5, reason: 'test' },
        }, io);
        assert.match(execution.line, /echo hi/);
        assert.match(ran.output, /hi/);
        assert.strictEqual(ran.summary, 'exit code 0');
    });

    test('waits for the command to really finish', async () => {
        // The command of a real terminal ends **seconds** later: the event of the editor
        // comes in a macrotask, not in a microtask. A wait that gives up in a microtask
        // reports every command as timed out, and the work of the agent is lost.
        let execution = null;
        let endListener = null;
        let integrationListener = null;
        let theTerminal = null;
        const vscode = {
            Uri: {
                file: (file) => ({ fsPath: file, scheme: 'file' }),
                joinPath: (base, ...parts) => ({ fsPath: [base.fsPath, ...parts].join('/'), scheme: base.scheme }),
            },
            workspace: {
                workspaceFolders: [{ uri: { scheme: 'file', fsPath: 'C:\\work-wait' } }],
                textDocuments: [],
                fs: { stat: async () => ({ type: 2, size: 0 }) },
            },
            window: {
                createTerminal() {
                    // The shell of the terminal is not ready the moment it is made: the
                    // integration comes later.
                    theTerminal = { shellIntegration: undefined, dispose() {} };
                    return theTerminal;
                },
                onDidChangeTerminalShellIntegration(listener) {
                    integrationListener = listener;
                    return { dispose() {} };
                },
                onDidEndTerminalShellExecution(listener) {
                    endListener = listener;
                    return { dispose() {} };
                },
            },
        };
        const io = createWorkspaceIo(vscode, 'C:\\work-wait');
        const running = executeProcessing({
            name: 'run_command', args: { command: 'echo hi', shell: 'cmd', cwd: null, timeout_seconds: 5, reason: 'test' },
        }, io);

        // The integration of the shell arrives — in a macrotask, as it does in the
        // editor.
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.ok(integrationListener, 'the editor must announce the integration of the shell');
        theTerminal.shellIntegration = {
            executeCommand(line) {
                execution = {
                    line,
                    read: async function* read() {
                        yield 'hi\n';
                    },
                };
                // The command ends in a macrotask: the shell of the editor needs
                // real time to run it.
                setTimeout(() => endListener?.({ execution, exitCode: 0 }), 30);
                return execution;
            },
        };
        integrationListener({ terminal: theTerminal, shellIntegration: theTerminal.shellIntegration });

        const ran = await running;
        assert.match(execution.line, /echo hi/);
        // The command is not a timeout and not a cancellation: it ended with its own
        // code, and the output of it came back.
        assert.doesNotMatch(ran.summary, /таймаут/);
        assert.doesNotMatch(ran.summary, /отменена/);
        assert.strictEqual(ran.summary, 'exit code 0');
        assert.match(ran.output, /hi/);
    });

    test('a command that outlives its timeout is answered, not left hanging', async () => {
        // The read of the output is a stream that ends with the command. A command that
        // keeps running (a hung check, a server) must not leave the tool waiting forever:
        // the timeout closes the terminal and the tool reports the timeout.
        let endListener = null;
        let disposed = 0;
        const vscode = {
            Uri: {
                file: (file) => ({ fsPath: file, scheme: 'file' }),
                joinPath: (base, ...parts) => ({ fsPath: [base.fsPath, ...parts].join('/'), scheme: base.scheme }),
            },
            workspace: {
                workspaceFolders: [{ uri: { scheme: 'file', fsPath: 'C:\\work-hang' } }],
                textDocuments: [],
                fs: { stat: async () => ({ type: 2, size: 0 }) },
            },
            window: {
                createTerminal() {
                    return {
                        shellIntegration: {
                            executeCommand() {
                                return {
                                    // The stream never ends while the command hangs.
                                    read: async function* read() {
                                        yield 'partial\n';
                                        await new Promise(() => {});
                                    },
                                };
                            },
                        },
                        dispose() { disposed += 1; },
                    };
                },
                onDidEndTerminalShellExecution(listener) {
                    endListener = listener;
                    return { dispose() {} };
                },
            },
        };
        const io = createWorkspaceIo(vscode, 'C:\\work-hang');
        const started = Date.now();
        const ran = await executeProcessing({
            name: 'run_command', args: { command: 'check', shell: 'cmd', cwd: null, timeout_seconds: 1, reason: 'test' },
        }, io);
        assert.ok(Date.now() - started < 5000, 'the tool must answer at the timeout');
        assert.match(ran.summary, /таймаут/);
        assert.match(ran.output, /partial/);
        assert.ok(disposed > 0, 'the hung terminal is closed');
        assert.equal(endListener !== null, true);
    });

    test('the terminal of the agent is visible', async () => {
        // A hidden terminal breaks the integration of the shell: the `executeCommand`
        // needs a shell that is really running.
        let created = null;
        const vscode = {
            Uri: {
                file: (file) => ({ fsPath: file, scheme: 'file' }),
                joinPath: (base, ...parts) => ({ fsPath: [base.fsPath, ...parts].join('/'), scheme: base.scheme }),
            },
            workspace: {
                workspaceFolders: [{ uri: { scheme: 'file', fsPath: 'C:\\work-visible' } }],
                textDocuments: [],
                fs: { stat: async () => ({ type: 2, size: 0 }) },
            },
            window: {
                createTerminal(options) {
                    created = options;
                    return {
                        shellIntegration: {
                            executeCommand() {
                                const execution = { read: async function* read() { yield ''; } };
                                return execution;
                            },
                        },
                        dispose() {},
                    };
                },
                onDidEndTerminalShellExecution() {
                    return { dispose() {} };
                },
            },
        };
        const io = createWorkspaceIo(vscode, 'C:\\work-visible');
        await executeProcessing({
            name: 'run_command', args: { command: 'echo hi', shell: 'cmd', cwd: null, timeout_seconds: 1, reason: 'test' },
        }, io);
        assert.ok(created, 'the terminal must be made');
        assert.notStrictEqual(created.hideFromUser, true, 'the terminal of the agent must be visible');
    });

    test('the search of the editor finds the file by its path', async () => {
        // The pattern with the double star must find the file by its path — the model
        // asked for `**/*.tsx`, got "0 совпадений", and read the files of the project
        // one by one until the budget of the turns was gone.
        const dir = temp();
        try {
            fs.mkdirSync(path.join(dir, 'src', 'components', 'menu'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'src', 'components', 'menu', 'menu.tsx'), 'export const menu = 1;\n');
            const io = diskIo(dir);
            const result = await executeProcessing({
                name: 'search_files',
                args: { query: 'menu', path: 'src', glob: '**/*.tsx' },
            }, io);
            assert.ok(!result?.error, `the search must not fail: ${result?.error}`);
            assert.match(String(result?.output ?? ''), /menu\.tsx/, 'the search must find the file');
            // The plain pattern of the name of the file must work too.
            const plain = await executeProcessing({
                name: 'search_files',
                args: { query: 'menu', path: 'src', glob: '*.tsx' },
            }, io);
            assert.match(String(plain?.output ?? ''), /menu\.tsx/, 'the search must find the file by its name');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the search handles a file path, glob alternations, exclusions and string booleans', async () => {
        // The model writes the path of a file, composes globs with alternatives and joins
        // them, excludes folders with `!`, sends `"false"` as text and searches inside
        // files larger than a megabyte — each of these used to give "0 совпадений".
        const dir = temp();
        try {
            fs.mkdirSync(path.join(dir, 'src', 'lib'), { recursive: true });
            fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
            fs.mkdirSync(path.join(dir, '.ai', 'logs'), { recursive: true });
            fs.mkdirSync(path.join(dir, '.cursor'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'src', 'root-file.ts'), 'export const needle = 1;\n');
            fs.writeFileSync(path.join(dir, 'src', 'lib', 'nested.ts'), 'export const needle = 2;\n');
            fs.writeFileSync(path.join(dir, 'src', 'lib', 'nested.svelte'), '<script>const needle = 3;</script>\n');
            fs.writeFileSync(path.join(dir, 'tests', 'a.test.ts'), 'needle in test\n');
            fs.writeFileSync(path.join(dir, 'big.txt'), `${'x'.repeat(1_500_000)}\nneedle at end\n`);
            fs.writeFileSync(path.join(dir, 'multi.txt'), 'alpha\nbeta\nneedle one\nneedle two\n');
            fs.writeFileSync(path.join(dir, '.ai', 'logs', 'run.md'), 'noise needle in logs\n');
            fs.writeFileSync(path.join(dir, '.cursor', 'memory.md'), 'needle in memory\n');
            const io = diskIo(dir);

            // A file as the path.
            const byFile = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: 'src/lib/nested.ts' } }, io);
            assert.match(String(byFile.output ?? ''), /nested\.ts:1: export const needle = 2/);
            assert.doesNotMatch(String(byFile.output ?? ''), /nested\.svelte/);

            // Braces and comma lists.
            const braces = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: 'src', glob: '*.{ts,svelte}' } }, io);
            assert.match(String(braces.output ?? ''), /nested\.svelte/);
            assert.match(String(braces.output ?? ''), /root-file\.ts/);
            const list = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: 'src', glob: '*.ts, *.svelte' } }, io);
            assert.match(String(list.output ?? ''), /nested\.ts/);
            const deep = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: 'src', glob: '**/*.{ts,svelte}' } }, io);
            assert.match(String(deep.output ?? ''), /nested\.ts/);

            // An exclusion and backslashes.
            const excluded = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: null, glob: '!tests/**' } }, io);
            assert.match(String(excluded.output ?? ''), /nested\.ts/);
            assert.doesNotMatch(String(excluded.output ?? ''), /tests\/a\.test\.ts/);
            const windowsGlob = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: 'src', glob: 'lib\\*.ts' } }, io);
            assert.match(String(windowsGlob.output ?? ''), /nested\.ts/);

            // String booleans and a multiline query.
            const plain = await executeProcessing({ name: 'search_files', args: { query: 'needle (one', path: null, regex: 'false' } }, io);
            assert.match(String(plain.output ?? ''), /Совпадений не найдено/);
            const paths = await executeProcessing({ name: 'search_files', args: { query: 'nested', path: 'src', inContent: 'false' } }, io);
            assert.match(String(paths.output ?? ''), /src\/lib\/nested\.ts/);
            const multiline = await executeProcessing({ name: 'search_files', args: { query: 'needle one\nneedle two', path: null } }, io);
            assert.match(String(multiline.output ?? ''), /multi\.txt:3:/);

            // A big file is still read; the house's own folders are skipped unless asked for.
            const big = await executeProcessing({ name: 'search_files', args: { query: 'needle at end', path: null } }, io);
            assert.match(String(big.output ?? ''), /big\.txt/);
            const noise = await executeProcessing({ name: 'search_files', args: { query: 'noise needle', path: null } }, io);
            assert.doesNotMatch(String(noise.output ?? ''), /\.ai\/logs/);
            const hidden = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: '.cursor' } }, io);
            assert.match(String(hidden.output ?? ''), /\.cursor\/memory\.md/);

            // A missing path is an error, not "0 совпадений".
            const missing = await executeProcessing({ name: 'search_files', args: { query: 'needle', path: 'src/nope' } }, io);
            assert.match(String(missing.error ?? ''), /не найден/i);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the questions of the rights die with the run', async () => {
        // The run is over: the server has forgotten the ids of the requests. A question
        // that lives after the run ends answers a request the server does not know —
        // "The requestId is unknown." — and the run goes on with a tool that failed.
        const ended = [];
        let made = null;
        const bus = createBus({
            WebSocketImpl: class {
                constructor() {
                    this.readyState = 1;
                    this.onopen = null;
                    this.onmessage = null;
                    this.onclose = null;
                    made = this;
                }

                send() { }

                close() { }
            },
            onMessage: () => { },
            onStatus: () => { },
            onRunEnded: (runId) => ended.push(runId),
        });
        bus.connect({ url: 'ws://127.0.0.1:1', token: 't' });
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.ok(made, 'the bus must make a socket');
        assert.strictEqual(typeof made.onmessage, 'function', 'the bus must listen to the socket');
        made.onmessage({
            data: JSON.stringify({ type: 'run.ended', runId: 'r1', status: 'completed', exitCode: 0 }),
        });
        assert.deepStrictEqual(ended, ['r1'], 'the host must know that the run is over');
    });

    test('the shell of the commands is the default of the machine', () => {
        // The model writes the commands of the shell it knows, and the terminal of the
        // editor has its own default. So the shell is named — and the model is told
        // which one it is.
        const powerShell = {
            workspace: {
                getConfiguration: () => ({ get: (key, fallback) => (key === 'defaultProfile.windows' ? 'PowerShell' : fallback) }),
            },
        };
        assert.strictEqual(defaultShell(powerShell), 'powershell');
        const bash = {
            workspace: {
                getConfiguration: () => ({ get: (key, fallback) => (key === 'defaultProfile.windows' ? 'Git Bash' : fallback) }),
            },
        };
        assert.strictEqual(defaultShell(bash), 'bash');
        const cmd = {
            workspace: {
                getConfiguration: () => ({ get: (key, fallback) => (key === 'defaultProfile.windows' ? 'Command Prompt' : fallback) }),
            },
        };
        assert.strictEqual(defaultShell(cmd), 'cmd');
    });

    test('the second reading of a file is answered from the memory', async () => {
        // The model reads the same file again and again: the context of the run grows,
        // and the model loses the thread of what it has seen. So the memory holds the
        // **content** of the file — and the second reading returns it, without the disk.
        const dir = temp();
        try {
            fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
            const io = diskIo(dir);
            io.readMemory = new Map();
            io.readSeen = new Map();
            io.note = (rel) => (io.readMemory.has(rel) ? 'ram' : 'disk');
            const first = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(String(first?.output ?? ''), /hello/, 'the first reading returns the text');
            // The file is on the disk — and the memory may hold it.
            assert.strictEqual(io.readMemory.has('a.txt'), true, 'the file goes into the memory');
            assert.strictEqual(io.note('a.txt'), 'ram', 'the note of the file is the memory');
            // The file is gone from the disk: the reading is answered from the memory — with
            // a short note that the file is already read and unchanged, not the text again.
            fs.rmSync(path.join(dir, 'a.txt'));
            const second = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(String(second?.output ?? ''), /уже прочитан/, 'the second reading comes from the memory');
            assert.doesNotMatch(String(second?.output ?? ''), /hello/, 'the text is not repeated, it is above in the history');
            // The writing of the file makes the memory stale.
            fs.writeFileSync(path.join(dir, 'a.txt'), 'bye\n');
            await executeProcessing({
                name: 'write_file',
                args: { path: 'a.txt', content: 'bye\n' },
            }, io);
            const third = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(String(third?.output ?? ''), /bye/, 'the reading after the writing returns the new text');
            // And the second read after the write is answered with the note again.
            const fourth = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(String(fourth?.output ?? ''), /уже прочитан/);
            assert.doesNotMatch(String(fourth?.output ?? ''), /bye/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the read memory is not trusted after the file changed on disk', async () => {
        // The preload fills the memory before the run. A file edited later by the user, a
        // command or another tool must be read again: the model would otherwise see the
        // old lines and its edits would not match the file.
        const dir = temp();
        try {
            const file = path.join(dir, 'a.txt');
            fs.writeFileSync(file, 'before\n');
            const io = diskIo(dir);
            io.readMemory = new Map();
            io.readSeen = new Map();
            const first = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(String(first?.output ?? ''), /before/);
            // The file changes on the disk; the stat reports a new mtime and size.
            fs.writeFileSync(file, 'after\nextra\n');
            const past = new Date(Date.now() + 5000);
            fs.utimesSync(file, past, past);
            const second = await executeProcessing({ name: 'read_file', args: { path: 'a.txt' } }, io);
            assert.match(String(second?.output ?? ''), /after/, 'the changed file is read from the disk again');
            assert.doesNotMatch(String(second?.output ?? ''), /before/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the preload puts the code of the project into the memory', async () => {
        // The file system of the run is flat: the memory first, the disk after. The
        // manifests of the project and its source go into the memory before the run, and
        // the noisy folders are walked past.
        const dir = temp();
        try {
            fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
            fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "demo" }\n');
            fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'const a = 1;\n');
            fs.writeFileSync(path.join(dir, 'node_modules', 'big.js'), 'x'.repeat(4096));
            const io = createWorkspaceIo({
                Uri: {
                    file: (p) => ({ fsPath: p, scheme: 'file', path: String(p).replace(/\\/g, '/') }),
                    joinPath: (base, ...parts) => ({
                        fsPath: path.join(base.fsPath, ...parts),
                        scheme: base.scheme,
                        path: path.join(base.fsPath, ...parts).replace(/\\/g, '/'),
                    }),
                },
                workspace: {
                    workspaceFolders: [{ uri: { fsPath: dir, scheme: 'file' } }],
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
            }, dir);
            const card = await io.preload();
            assert.ok(card.files >= 2, `the files of the project go into the memory: ${card.files}`);
            assert.ok(card.bytes > 0, 'the memory holds the bytes of the files');
            // The note of a path: the memory or the disk.
            assert.strictEqual(io.note('package.json'), 'ram');
            assert.strictEqual(io.note('src/a.ts'), 'ram');
            assert.strictEqual(io.note('never-read.js'), 'disk');
            // The noisy folders are not the code of the project.
            assert.strictEqual(io.note('node_modules/big.js'), 'disk');
            // The file of the memory is answered from it.
            fs.rmSync(path.join(dir, 'package.json'));
            const read = await executeProcessing({ name: 'read_file', args: { path: 'package.json' } }, io);
            assert.ok(!read?.error, `the reading must not fail: ${read?.error}`);
            assert.match(String(read?.output ?? ''), /name/, 'the file of the memory is answered from it');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('the question that continues names the run to continue', () => {
        // The server keeps the conversation of a run that stopped, so the work continues
        // from the point where it stopped. The question that continues says so.
        assert.strictEqual(continuesRun('Продолжи с того места, где остановился.', 'run-1'), 'run-1');
        assert.strictEqual(continuesRun('продолжай', 'run-1'), 'run-1');
        assert.strictEqual(continuesRun('давай дальше', 'run-1'), 'run-1');
        assert.strictEqual(continuesRun('continue the work', 'run-1'), 'run-1');
        // A new work is not a continuation.
        assert.strictEqual(continuesRun('Сделай меню-боковушку', 'run-1'), '');
        // Without a run there is nothing to continue.
        assert.strictEqual(continuesRun('продолжи', ''), '');
        assert.strictEqual(continuesRun('', 'run-1'), '');
    });

    test('the commands of the agent stay out of the history of the system', async () => {
        // The command of the agent goes into the terminal with a **space** in front of
        // it, and the shell is taught to keep the lines that start with a space out of
        // the history. The terminal is transient, so the shell of the agent does not
        // come back with the next start of the editor.
        const sent = [];
        let created = null;
        const vscode = {
            Uri: {
                file: (file) => ({ fsPath: file, scheme: 'file' }),
                joinPath: (base, ...parts) => ({ fsPath: [base.fsPath, ...parts].join('/'), scheme: base.scheme }),
            },
            workspace: {
                workspaceFolders: [{ uri: { scheme: 'file', fsPath: 'C:\\work-history' } }],
                textDocuments: [],
                fs: { stat: async () => ({ type: 2, size: 0 }) },
            },
            window: {
                createTerminal(options) {
                    created = options;
                    return {
                        shellIntegration: {
                            executeCommand(line) {
                                sent.push(line);
                                return { read: async function* read() { yield ''; } };
                            },
                        },
                        dispose() {},
                    };
                },
                onDidEndTerminalShellExecution() {
                    return { dispose() {} };
                },
            },
        };
        const io = createWorkspaceIo(vscode, 'C:\\work-history');
        io.suppressHistory = true;
        await executeProcessing({
            name: 'run_command', args: { command: 'echo hi', shell: 'cmd', cwd: null, timeout_seconds: 1, reason: 'test' },
        }, io);
        // The preamble teaches the shell, and the command goes with the space.
        assert.ok(sent.length >= 2, 'the preamble and the command must go out');
        assert.match(sent[0], /HISTCONTROL|PSReadLine/);
        assert.ok(sent[1].startsWith(' '), 'the command must start with a space');
        assert.match(sent[1], /echo hi/);
        // The terminal is transient: it must not come back with the editor.
        assert.strictEqual(created.isTransient, true);
    });

    test('the history may be kept, when the user wants it', () => {
        assert.strictEqual(historyLine('echo hi', true), ' echo hi');
        assert.strictEqual(historyLine('echo hi', false), 'echo hi');
        // The preamble of the shell: bash and PowerShell know it apart.
        assert.match(historyPreamble('bash'), /HISTCONTROL/);
        assert.match(historyPreamble('pwsh'), /PSReadLine/);
    });

    test('copies a file and refuses a copy into itself', async () => {
        const dir = temp();
        try {
            fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
            const io = diskIo(dir);
            const copied = await executeProcessing({
                name: 'copy_path', args: { source: 'a.txt', destination: 'b.txt' },
            }, io);
            assert.deepStrictEqual(copied.changes, [{ op: 'create', path: 'b.txt' }]);
            assert.strictEqual(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'hello');
            // The destination may not exist.
            const again = await executeProcessing({
                name: 'copy_path', args: { source: 'a.txt', destination: 'b.txt' },
            }, io);
            assert.match(again.error, /уже существует/);
            // A folder into itself never ends.
            fs.mkdirSync(path.join(dir, 'sub'));
            const inside = await executeProcessing({
                name: 'copy_path', args: { source: 'sub', destination: 'sub/inner' },
            }, io);
            assert.match(inside.error, /в саму себя/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('searches the paths of the files when the text is not wanted', async () => {
        const dir = temp();
        try {
            fs.mkdirSync(path.join(dir, 'src'));
            fs.writeFileSync(path.join(dir, 'src', 'needle.js'), 'const a = 1;');
            const io = diskIo(dir);
            const byText = await executeProcessing({
                name: 'search_files', args: { query: 'const a', path: null, regex: false, inContent: true },
            }, io);
            assert.match(byText.output, /src\/needle\.js:1/);
            const byPath = await executeProcessing({
                name: 'search_files', args: { query: 'needle', path: null, regex: false, inContent: false },
            }, io);
            assert.match(byPath.output, /src\/needle\.js/);
            assert.doesNotMatch(byPath.output, /:1:/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

suite('agent approval', () => {
    test('the reading tools go free and the writing ones ask', async () => {
        const asked = [];
        const gate = createApprovalGate({
            ask: async (request) => {
                asked.push(request.name);
                return 'yes';
            },
        });
        assert.strictEqual(gate.needs('read_file', 'read'), false);
        assert.strictEqual(gate.needs('write_file', 'write'), true);
        assert.strictEqual(gate.needs('run_command', 'exec'), true);
        assert.strictEqual(await gate.request({ name: 'read_file', category: 'read' }), true);
        assert.deepStrictEqual(asked, []);
        assert.strictEqual(await gate.request({ name: 'write_file', category: 'write' }), true);
        assert.deepStrictEqual(asked, ['write_file']);
    });

    test('a remembered decision lives for the tool and the category', async () => {
        const asked = [];
        const gate = createApprovalGate({
            ask: async (request) => {
                asked.push(request.name);
                return 'always';
            },
        });
        assert.strictEqual(await gate.request({ name: 'write_file', category: 'write' }), true);
        assert.strictEqual(await gate.request({ name: 'write_file', category: 'write' }), true);
        assert.deepStrictEqual(asked, ['write_file']);
        // The decision of the writing of a file says nothing about the command.
        assert.strictEqual(gate.needs('run_command', 'exec'), true);
        assert.strictEqual(await gate.request({ name: 'run_command', category: 'exec' }), true);
        assert.deepStrictEqual(asked, ['write_file', 'run_command']);
        assert.strictEqual(gate.size(), 2);
        gate.forget();
        assert.strictEqual(gate.size(), 0);
    });

    test('a broken answer is a refusal', async () => {
        const gate = createApprovalGate({
            ask: async () => {
                throw new Error('the panel is gone');
            },
        });
        assert.strictEqual(await gate.request({ name: 'write_file', category: 'write' }), false);
        const quiet = createApprovalGate({ ask: async () => 'no' });
        assert.strictEqual(await quiet.request({ name: 'write_file', category: 'write' }), false);
        assert.strictEqual(await quiet.request({ name: 'write_file', category: 'write' }), false);
    });

    test('the key of a decision names the tool and the category', () => {
        assert.strictEqual(approvalKey('write_file', 'write'), 'write_file::write');
    });
});

suite('agent acp', () => {
    /** The child process of the agent: a stream of lines and a way to answer them. */
    function fakeAgent() {
        const state = { sent: [], killed: false, listeners: {}, stdin: [] };
        const child = {
            stdout: {
                setEncoding() {},
                on(event, listener) {
                    state.listeners[`stdout:${event}`] = listener;
                },
            },
            stderr: {
                setEncoding() {},
                on(event, listener) {
                    state.listeners[`stderr:${event}`] = listener;
                },
            },
            stdin: {
                write(text) {
                    state.stdin.push(text);
                    return true;
                },
            },
            on(event, listener) {
                state.listeners[event] = listener;
            },
            kill() {
                state.killed = true;
            },
        };
        return { child, state };
    }

    /** The answer of the agent to the request that is waiting for it. */
    function answer(state, result) {
        const line = state.stdin[state.stdin.length - 1] ?? '';
        const request = JSON.parse(line.trim());
        state.listeners['stdout:data'](`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
    }

    test('the command of the agent is quoted for the shell', () => {
        // The shell of the machine knows the shims of npm — `ai-serve` is `ai-serve.cmd`
        // — and the spawn of the standard library does not: it fails with `ENOENT`. So
        // the agent starts through the shell, and the shell is given the command in the
        // form it understands.
        assert.strictEqual(shellCommand('ai-serve', ['acp']), 'ai-serve acp');
        // A path with spaces in it needs the quotes: without them the shell cuts the
        // command at the first space and the agent never starts.
        assert.strictEqual(
            shellCommand('C:\\Program Files\\ai-serve\\agent.cmd', ['acp']),
            '"C:\\Program Files\\ai-serve\\agent.cmd" acp',
        );
        // The arguments of the protocol are quoted too.
        assert.strictEqual(shellCommand('ai-serve', ['acp', 'a b']), 'ai-serve acp "a b"');
    });

    test('greets the agent and opens a session', async () => {
        const { child, state } = fakeAgent();
        const messages = [];
        const client = createAcpClient({
            spawn: () => child,
            onMessage: (message) => messages.push(message),
        });
        const connecting = client.connect();
        // The greeting goes out first.
        await Promise.resolve();
        const hello = JSON.parse(state.stdin[0].trim());
        assert.strictEqual(hello.method, 'initialize');
        assert.strictEqual(hello.params.clientCapabilities.fs.readTextFile, true);
        answer(state, { agentCapabilities: { promptCapabilities: { embeddedContext: true } } });
        await Promise.resolve();
        await Promise.resolve();
        const opened = JSON.parse(state.stdin[1].trim());
        assert.strictEqual(opened.method, 'session/new');
        answer(state, { sessionId: 'sess_1', modes: { currentModeId: 'auto', availableModes: [{ id: 'auto' }] } });
        await connecting;
        assert.strictEqual(client.isOpen(), true);
        assert.strictEqual(client.session(), 'sess_1');
    });

    test('the words of the user become a prompt of the session', async () => {
        const { child, state } = fakeAgent();
        const messages = [];
        const client = createAcpClient({
            spawn: () => child,
            onMessage: (message) => messages.push(message),
        });
        const connecting = client.connect();
        await Promise.resolve();
        answer(state, { agentCapabilities: {} });
        await Promise.resolve();
        await Promise.resolve();
        answer(state, { sessionId: 'sess_1' });
        await connecting;
        const prompting = client.prompt('fix the tests');
        await Promise.resolve();
        const request = JSON.parse(state.stdin[state.stdin.length - 1].trim());
        assert.strictEqual(request.method, 'session/prompt');
        assert.strictEqual(request.params.sessionId, 'sess_1');
        assert.strictEqual(request.params.prompt[0].text, 'fix the tests');
        answer(state, { stopReason: 'end_turn' });
        await prompting;
    });

    test('the answer of the agent becomes the words of the panel', async () => {
        const { child, state } = fakeAgent();
        const messages = [];
        const client = createAcpClient({
            spawn: () => child,
            onMessage: (message) => messages.push(message),
        });
        const connecting = client.connect();
        await Promise.resolve();
        answer(state, { agentCapabilities: {} });
        await Promise.resolve();
        await Promise.resolve();
        answer(state, { sessionId: 'sess_1' });
        await connecting;
        state.listeners['stdout:data'](`${JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
                sessionId: 'sess_1',
                update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'готово' } },
            },
        })}\n`);
        assert.deepStrictEqual(messages.at(-1), { type: 'text', text: 'готово' });
    });

    test('the file system of the editor answers the request of the agent', async () => {
        const { child, state } = fakeAgent();
        const read = [];
        const client = createAcpClient({
            spawn: () => child,
            readTextFile: async (file) => {
                read.push(file);
                return 'the buffer';
            },
        });
        const connecting = client.connect();
        await Promise.resolve();
        answer(state, { agentCapabilities: {} });
        await Promise.resolve();
        await Promise.resolve();
        answer(state, { sessionId: 'sess_1' });
        await connecting;
        // The agent asks the **client** for the file: the editor answers it from the
        // buffer, and the unsaved changes are what the model sees.
        state.listeners['stdout:data'](`${JSON.stringify({
            jsonrpc: '2.0',
            id: 'req-1',
            method: 'fs/read_text_file',
            params: { sessionId: 'sess_1', path: 'src/a.js' },
        })}\n`);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        const answerLine = state.stdin.find((line) => line.includes('req-1'));
        assert.ok(answerLine, 'the client must answer the request of the agent');
        assert.deepStrictEqual(JSON.parse(answerLine.trim()).result, { content: 'the buffer' });
        assert.deepStrictEqual(read, ['src/a.js']);
    });

    test('the question of the rights keeps the options of the agent', async () => {
        const { child, state } = fakeAgent();
        const messages = [];
        const client = createAcpClient({
            spawn: () => child,
            onMessage: (message) => messages.push(message),
        });
        const connecting = client.connect();
        await Promise.resolve();
        answer(state, { agentCapabilities: {} });
        await Promise.resolve();
        await Promise.resolve();
        answer(state, { sessionId: 'sess_1' });
        await connecting;
        state.listeners['stdout:data'](`${JSON.stringify({
            jsonrpc: '2.0',
            id: 'perm-1',
            method: 'session/request_permission',
            params: {
                sessionId: 'sess_1',
                toolCall: { toolCallId: 'call-1', title: 'wrote a.js', kind: 'edit' },
                options: [
                    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
                    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
                ],
            },
        })}\n`);
        const asked = messages.at(-1);
        assert.strictEqual(asked.type, 'approval');
        assert.strictEqual(asked.requestId, 'perm-1');
        assert.strictEqual(asked.options.length, 2);
        assert.strictEqual(client.permit('perm-1', 'allow-once'), true);
        assert.strictEqual(client.permit('perm-1', 'allow-once'), false);
        const answered = state.stdin.find((line) => line.includes('perm-1'));
        assert.ok(answered);
        assert.deepStrictEqual(JSON.parse(answered.trim()).result.outcome.optionId, 'allow-once');
    });
});

suite('the target of a command of the editor', () => {
    const fakeIo = (overrides = {}) => {
        const calls = [];
        return {
            calls,
            root: process.cwd(),
            shell: 'powershell',
            serverHost: '',
            stat: async () => ({ isFile: true, isSymbolicLink: false }),
            realpath: async (target) => target,
            async spawn(spec, options = {}) {
                calls.push({ commandLine: spec.commandLine, cwd: options.cwd });
                return { exitCode: 0, stdout: 'ok', stderr: '', durationMs: 1, timedOut: false, cancelled: false, truncated: false, error: null };
            },
            ...overrides,
        };
    };

    test('a command runs on the machine of the window by default', async () => {
        const io = fakeIo();
        const result = await executeProcessing({ name: 'run_command', args: { command: 'echo hi' } }, io);
        assert.ok(!result?.error, result?.error);
        assert.ok(!io.calls[0].commandLine.includes('ssh '), io.calls[0].commandLine);
        assert.match(io.calls[0].commandLine, /echo hi/);
    });

    test('a command of an SSH host goes through ssh, with the directory of that machine', async () => {
        const io = fakeIo();
        const result = await executeProcessing({
            name: 'run_command',
            args: { command: 'uname -srm', target: 'remote', host: 'u2re-dev@192.168.0.200', cwd: '/home/u2re-dev/TestDir' },
        }, io);
        assert.ok(!result?.error, result?.error);
        const line = io.calls[0].commandLine;
        assert.match(line, /^ssh -o BatchMode=yes u2re-dev@192\.168\.0\.200 -- /);
        // The remote line is one argument of ssh, quoted for the shell of the terminal.
        assert.ok(line.includes('cd ') && line.includes('/home/u2re-dev/TestDir') && line.includes('&& uname -srm'), line);
        assert.match(String(result.output), /^machine: u2re-dev@192\.168\.0\.200/);
    });

    test('a port of the host is passed to ssh', async () => {
        const io = fakeIo();
        await executeProcessing({ name: 'run_command', args: { command: 'uptime', target: 'remote', host: 'box:2222' } }, io);
        assert.match(io.calls[0].commandLine, /^ssh -o BatchMode=yes -p 2222 box -- /);
    });

    test('the machine of the server is another machine only when it is not this one', async () => {
        const remote = fakeIo({ serverHost: 'U2RE@192.168.0.110' });
        await executeProcessing({ name: 'run_command', args: { command: 'ver', target: 'server' } }, remote);
        assert.match(remote.calls[0].commandLine, /^ssh -o BatchMode=yes U2RE@192\.168\.0\.110 -- /);
        const local = fakeIo({ serverHost: '127.0.0.1' });
        await executeProcessing({ name: 'run_command', args: { command: 'ver', target: 'server' } }, local);
        assert.ok(!local.calls[0].commandLine.includes('ssh '), local.calls[0].commandLine);
    });

    test('a remote command without a host is refused, and so is an unknown target', async () => {
        const io = fakeIo();
        const noHost = await executeProcessing({ name: 'run_command', args: { command: 'x', target: 'remote' } }, io);
        assert.match(String(noHost?.error), /host/);
        const unknown = await executeProcessing({ name: 'run_command', args: { command: 'x', target: 'moon' } }, io);
        assert.match(String(unknown?.error), /target/);
        assert.strictEqual(io.calls.length, 0, 'nothing ran');
    });

    test('a script of this machine does not run on another one', async () => {
        const io = fakeIo();
        const result = await executeProcessing({ name: 'run_script', args: { path: 'build.sh', target: 'remote', host: 'box' } }, io);
        assert.match(String(result?.error), /на другой/);
        assert.strictEqual(io.calls.length, 0, 'nothing ran');
    });
});
