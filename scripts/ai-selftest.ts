import { chatWithAi, getAiConfig, saveAiConfig } from '../src/flow/ai';

const storage = new Map<string, any>();
const requests: Array<{ url: string; method: string; data: string; options: any }> = [];
let responder: () => Promise<any> = async () => ({ ok: true, status: 200, text: async () => '{}' });

(globalThis as any).eda = {
	sys_Storage: {
		getExtensionUserConfig: (key: string) => storage.get(key),
		setExtensionUserConfig: async (key: string, value: any) => {
			storage.set(key, value);
			return true;
		},
	},
	sys_ClientUrl: {
		request: async (url: string, method: string, data: string, options: any) => {
			requests.push({ url, method, data, options });
			return responder();
		},
	},
};

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

const initial = getAiConfig();
assert(initial.configured === false && initial.hasApiKey === false, 'initial config should be unconfigured');
assert(!('apiKey' in initial), 'public config must not expose apiKey');

const saved = await saveAiConfig({ baseUrl: 'https://example.test/v1/', apiKey: 'sk-test', model: 'model-a' });
assert(saved.configured && saved.hasApiKey, 'saved config should be configured');
assert(saved.baseUrl === 'https://example.test/v1', 'base url should be normalized');
assert(!('apiKey' in saved), 'saved public config must not expose apiKey');
assert((storage.get('powerBudget.ai') as any).apiKey === 'sk-test', 'api key should be stored');

const updated = await saveAiConfig({ baseUrl: 'https://example.test/v1', apiKey: '', model: 'model-b' });
assert(updated.model === 'model-b' && updated.hasApiKey, 'blank key should preserve the stored key');
assert((storage.get('powerBudget.ai') as any).apiKey === 'sk-test', 'stored key should remain');

requests.length = 0;
responder = async () => ({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({ model: 'mock-model', choices: [{ message: { content: '测试回复' } }], usage: { total_tokens: 12 } }),
});
const context = { flowchartTitle: '测试', nodes: [{ id: 'n1', role: 'positive', title: '电池' }] };
const result = await chatWithAi({ messages: [{ role: 'user', content: '检查预算' }], context });
assert(result.content === '测试回复', 'assistant content should be extracted');
assert(requests.length === 1, 'one AI request should be made');
const req = requests[0];
assert(req.url === 'https://example.test/v1/chat/completions', `unexpected endpoint: ${req.url}`);
assert(req.method === 'POST', 'request should use POST');
assert(req.options.headers.Authorization === 'Bearer sk-test', 'authorization header should use stored key');
const body = JSON.parse(req.data);
assert(body.model === 'model-b', 'model should be sent');
assert(body.messages[0].role === 'system' && body.messages[0].content.includes('流程图上下文'), 'system context should be included');
assert(body.messages[1].content === '检查预算', 'user message should be sent');

responder = async () => ({
	ok: false,
	status: 401,
	text: async () => JSON.stringify({ error: { message: 'Incorrect API key provided' } }),
});
let failure = '';
try {
	await chatWithAi({ messages: [{ role: 'user', content: 'hello' }] });
}
catch (error) {
	failure = String((error as any).message || error);
}
assert(failure.includes('401') && failure.includes('Incorrect API key provided'), 'HTTP errors should be surfaced');

storage.delete('powerBudget.ai');
responder = async () => ({ ok: true, status: 200, text: async () => '{}' });
let unconfigured = '';
try {
	await chatWithAi({ messages: [{ role: 'user', content: 'hello' }] });
}
catch (error) {
	unconfigured = String((error as any).message || error);
}
assert(unconfigured.includes('使用预算助手前请先配置'), 'unconfigured chat should be rejected with prompt');

console.log(JSON.stringify({ ok: true, saved, updated, result, failure, unconfigured }, null, 2));
