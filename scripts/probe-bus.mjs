/**
 * The probe of the bus: what happens to the connection after the greeting.
 *
 * The probe says `hello`, then publishes the tools of the editor — and watches the
 * connection. The close of it без close-кадра (1006) means, что кто-то разорвал связь
 * на полпути.
 *
 *   node scripts/probe-bus.mjs <url> <token>
 */
import { helloFrame, toolsRegisterFrame, clientToolsFor } from '../src/agent/protocol.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8765';
const token = process.argv[3] || '';

const socket = new globalThis.WebSocket(url);
const frames = [];

socket.addEventListener('open', () => {
    console.log('the socket is open');
    socket.send(JSON.stringify(helloFrame(token)));
    console.log('the hello is sent');
});

socket.addEventListener('message', (event) => {
    let frame = null;
    try {
        frame = JSON.parse(event.data);
    } catch {
        console.log('the frame is not JSON');
        return;
    }
    frames.push(frame);
    console.log('the frame:', frame.type, frame.code ?? '', frame.message ?? '');
    if (frame.type === 'ready') {
        const register = toolsRegisterFrame(clientToolsFor('powershell'));
        console.log('the tools of the editor:', register.tools.length);
        socket.send(JSON.stringify(register));
        console.log('the register is sent');
    }
});

socket.addEventListener('error', () => {
    console.log('the socket failed');
});

socket.addEventListener('close', (event) => {
    console.log('the socket closed:', event.code, event.reason, event.wasClean);
    process.exit(0);
});

setTimeout(() => {
    console.log('the frames:', frames.map((frame) => frame.type).join(', '));
    process.exit(0);
}, 8_000);
