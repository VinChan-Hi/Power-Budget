import assert from 'node:assert/strict';
import { classifyAiRateLimit, createAiRequestQueue, normalizeAiConcurrency } from '../src/flow/ai-request-queue';
import { cancelAiChatGeneration, chatWithAi, getAiChatProgress, saveAiConfig } from '../src/flow/ai';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
assert.equal(normalizeAiConcurrency(undefined), 3, '默认本地模型并发应为 3');
assert.equal(normalizeAiConcurrency(2), 2, '已保存的并发 2 保持不变');
const runtime = { limit: 2, deadlineAt: Date.now() + 10000 };
const queue = createAiRequestQueue();
let running = 0;
let peak = 0;
let waitingExecuted = false;
const events: string[] = [];
let release!: () => void;
const hold = new Promise<void>(resolve => { release = resolve; });
const batch = [1, 2].map(i => queue({ ...runtime, async attempt() { running++; peak = Math.max(peak, running); await hold; running--; return i; } }));
let cancelled = false;
const waiting = queue({ ...runtime, cancelled: () => cancelled, progress: text => events.push(text), async attempt() { waitingExecuted = true; } });
const rejected = assert.rejects(waiting, /暂停/);
const follower = queue({ ...runtime, async attempt() { return 3; } });
await sleep(10);
assert.equal(running, 2);
cancelled = true;
await rejected; // 必须在前面的请求释放之前取消
assert.equal(waitingExecuted, false);
release();
assert.deepEqual(await Promise.all([...batch, follower]), [1, 2, 3]);
assert.equal(peak, 2);
assert.match(events.join(' '), /排队/);
assert.equal(classifyAiRateLimit(429, 'insufficient_quota'), undefined);
assert.equal(classifyAiRateLimit(401, 'rate limit exceeded'), undefined);
assert.equal(classifyAiRateLimit(429, 'Too many requests', '2')?.retryAfterMs, 2000);
assert.ok(classifyAiRateLimit(200, 'Concurrency limit exceeded for user, please retry later'));

const limitMessage = 'Concurrency limit exceeded for user, please retry later';
const ok = { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '恢复正常' } }] }) };
let call = 0;
let respond = async (): Promise<any> => ++call === 1
	? { ok: true, status: 200, text: async () => JSON.stringify({ error: { message: limitMessage } }) }
	: ok;
const storage = new Map<string, any>();
(globalThis as any).eda = {
	sys_Storage: { getExtensionUserConfig: (key: string) => storage.get(key), setExtensionUserConfig: async (key: string, value: any) => { storage.set(key, value); return true; } },
	sys_ClientUrl: { request: () => respond() },
};
assert.equal((await saveAiConfig({ apiKey: 'test-only', modelConcurrency: 4 })).modelConcurrency, 4);
await assert.rejects(saveAiConfig({ modelConcurrency: 9 }), /1–8/);
const params = { messages: [{ role: 'user', content: '验证' }] };
const reply = await chatWithAi({ ...params, requestId: 'retry-stream' });
assert.equal(reply.content, '恢复正常');
assert.equal(call, 2);
assert.ok(reply.thinkingSteps?.some(step => step.text.includes('限流')));

call = 0;
respond = async () => {
	call++;
	const chunks = [JSON.stringify({ choices: [{ delta: { content: '已有输出' } }] }), JSON.stringify({ error: { message: limitMessage } })];
	return { ok: true, status: 200, body: { getReader: () => ({ read: async () => chunks.length ? { done: false, value: new TextEncoder().encode(`data: ${chunks.shift()}\n\n`) } : { done: true }, cancel: async () => {} }) } };
};
await assert.rejects(chatWithAi({ ...params, requestId: 'partial-no-replay' }), /Concurrency limit/);
assert.equal(call, 1);
assert.equal(getAiChatProgress('partial-no-replay')?.content, '已有输出');

call = 0;
respond = async () => {
	call++;
	return { ok: false, status: 429, headers: { get: () => '2' }, text: async () => limitMessage };
};
const pause = chatWithAi({ ...params, requestId: 'pause-in-backoff' });
for (let i = 0; i < 100 && !getAiChatProgress('pause-in-backoff')?.status.includes('限流'); i++)
	await sleep(10);
assert.equal(call, 1);
cancelAiChatGeneration('pause-in-backoff');
assert.equal((await pause).stopReason, 'user');
assert.equal(call, 1);

// 非流式入口同样排队及重试，重试不回放该轮前面已执行的工具。
call = 0;
respond = async () => ++call === 1 ? { ok: false, status: 429, text: async () => limitMessage } : ok;
assert.equal((await chatWithAi(params)).content, '恢复正常');
assert.equal(call, 2);
console.log('AI retry: parallel slots, queued cancellation, HTTP 200 limit, Retry-After, no partial replay, pause and non-stream recovery passed');
