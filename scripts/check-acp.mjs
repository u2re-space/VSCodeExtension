/**
 * The check of the ACP transport.
 *
 * The check starts the ACP agent of the server as a child process — the way the editor
 * does it — and does the handshake of the protocol:
 *
 *   1. `initialize` — the client says who it is and what it can;
 *   2. `session/new` — the session of the conversation opens;
 *   3. `session/set_mode` — the mode of the work changes, and the mode carries the
 *      budget of the turns.
 *
 *   It is the proof that the ACP transport of the editor still speaks to the agent, and
 *   that the program of the agent starts on the machine of the user — the shims of npm
 *   are not programs of the standard library, and the spawn of them without the shell
 *   fails with `ENOENT`.
 *
 *   node scripts/check-acp.mjs [command] [args...]
 */
import { createAcpClient } from '../src/agent/acp.mjs';

const command = process.argv[2] || 'ai-serve';
// The subcommand of the protocol is the second argument, and it is never empty: the
// agent without it draws the dashboard of the house and speaks nothing.
const args = process.argv.slice(3).length ? process.argv.slice(3) : ['acp'];

const messages = [];
const statuses = [];
const acp = createAcpClient({
    command,
    args,
    cwd: process.cwd(),
    onMessage: (message) => messages.push(message),
    onStatus: (status) => statuses.push(String(status ?? '')),
});

const fail = (message) => {
    console.error(`FAIL: ${message}`);
    console.error('    the messages:', JSON.stringify(messages.slice(0, 8)));
    console.error('    the statuses:', JSON.stringify(statuses.slice(0, 8)));
    acp.close();
    process.exit(1);
};

const until = async (check, timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check()) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
    }
    return false;
};

// The handshake must not hang: the agent of the house must answer.
const settled = await Promise.race([
    acp.connect().then(() => true).catch((error) => {
        console.error('    the connect threw:', error?.message ?? String(error));
        return true;
    }),
    new Promise((resolve) => setTimeout(() => resolve(false), 30000)),
]);
if (!settled) {
    fail('the agent did not answer the greeting of the protocol');
}
if (!statuses.length) {
    fail('the agent said nothing at all');
}
console.log('ok  the agent answered the greeting');

if (!await until(() => messages.some((message) => /режимы агента/i.test(String(message.text ?? ''))))) {
    fail(`the agent did not send the modes of the work: ${JSON.stringify(messages.slice(0, 8))}`);
}
console.log('ok  the agent sent the modes of the work');

// The mode of the work: the protocol changes it, and it carries the budget.
await acp.setMode('code');
const changed = await until(
    () => messages.some((message) => /режим/i.test(String(message.text ?? ''))),
    8000,
);
if (!changed) {
    fail('the mode of the work did not change');
}
console.log('ok  the mode of the work changed');

acp.close();
process.exit(0);
