/**
 * The check of the catalog of the models against the real server.
 *
 * The panel shows the list of the models of the house: the editor reads it from the MCP
 * server of the package, which publishes its configuration as `ai-serve://config`. The
 * check reads it the same way, and shows what the panel will show.
 *
 *   node scripts/check-models.mjs [url] [token]
 */
import { createMcpClient } from '../src/agent/mcpclient.mjs';
import { readModelCatalog } from '../src/agent/models.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';
const httpURL = url.replace(/^ws:/, 'http:').replace(/\/$/, '');

const client = createMcpClient({});
client.connect({ url: `${httpURL}/mcp`, token });

const catalog = await readModelCatalog(client);

console.log('the model of the agent:', catalog.model ?? '(none)');
console.log('the models of the agent:');
for (const option of catalog.agent) {
    console.log(`  ${option.label.padEnd(26)} ${option.id}`);
}
console.log('the models of the completion:');
for (const option of catalog.completion) {
    console.log(`  ${option.label.padEnd(26)} ${option.id}`);
}

if (!catalog.agent.length) {
    console.error('FAIL: the catalog of the models is empty.');
    process.exit(1);
}
console.log('ok  the catalog of the models is read from the server');
process.exit(0);
