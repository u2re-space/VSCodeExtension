/**
 * The probe of the time of the model.
 *
 * The probe asks the configured backend the same question the agent asks, and measures
 * the time: the time to the headers, the time to the first piece of the answer and the
 * time of the whole answer. The timeout of the transport is 120 s — and the answer of
 * a reasoning model can be longer.
 *
 *   node scripts/probe-model-time.mjs
 */
const baseURL = process.env.ROUTERAI_BASE ?? 'https://routerai.ru/api/v1';
const key = process.env.ROUTERAI_API_KEY ?? '';
const model = process.env.PROBE_MODEL ?? 'minimax/minimax-m3.1-flash';

if (!key) {
    console.log('the key of the backend is not in the environment');
    process.exit(1);
}

const body = {
    model,
    instructions: 'You are a careful assistant. Answer in Russian.',
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Расскажи подробно, как работает Web Animation API в браузере: привязка по timeline к реальному времени, CSS-переменные и rotate стрелок часов.' }] }],
    reasoning: { effort: 'medium', summary: 'auto' },
    stream: true,
};

const started = Date.now();
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 600_000);

let headersAt = 0;
let firstAt = 0;
let chunks = 0;
let text = '';

try {
    const res = await fetch(`${baseURL}/responses`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
    });
    headersAt = Date.now() - started;
    console.log('the status      :', res.status);
    console.log('the time to the headers:', headersAt, 'ms');

    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
        chunks += 1;
        if (!firstAt) {
            firstAt = Date.now() - started;
            console.log('the time to the first piece:', firstAt, 'ms');
        }
        text += decoder.decode(chunk, { stream: true });
    }
    console.log('the whole time  :', Date.now() - started, 'ms');
    console.log('the pieces      :', chunks);
    console.log('the bytes       :', text.length);
    console.log('the answer      :', text.slice(0, 400).replace(/\n/g, ' '));
} catch (error) {
    console.log('the failure     :', error?.name, error?.message);
    console.log('the time        :', Date.now() - started, 'ms');
    console.log('the pieces      :', chunks);
} finally {
    clearTimeout(timer);
}
