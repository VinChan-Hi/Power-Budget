import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { invokeDatasheetHost } from '../src/flow/datasheet-host';
import { analyzeDatasheetFigure, downloadDatasheet, getVisionConfig, saveVisionConfig } from '../src/flow/datasheet-network';

// 只注入离线存储和合成 Response；测试过程不接入工程、网络或真实模型。
const storage = new Map<string, any>();
storage.set('powerBudget.ai', { apiKey: 'never-use-chat-key' });
let storageOk = true;
(globalThis as any).eda = { sys_Storage: {
	getExtensionUserConfig: (key: string) => storage.get(key),
	setExtensionUserConfig: async (key: string, value: any) => {
		if (storageOk)
			storage.set(key, JSON.stringify(value));
		return storageOk;
	},
} };
const calls: Array<{ url: string; method: string; data?: string; options: any }> = [];
let reply: () => any = () => {
	throw new Error('unexpected network');
};
const client = { request: async (url: string, method: string, data: string | undefined, options: any) => {
	calls.push({ url, method, data, options });
	return reply();
} };
const pdfUrl = 'https://files.example.com/%E6%89%8B%E5%86%8C.pdf?rev=3';
const config = { baseUrl: 'https://vision.example.com/v1', model: 'vision-pro' };
const disabled = { baseUrl: '', model: '', configured: false, hasApiKey: false };
const apiKey = 'private-vision-secret';
const figure = { image: 'data:image/jpeg;base64,/9j/4AAB/9k=', page: 7, title: '手册.pdf', model: 'ABC-123' };
assert.deepEqual(getVisionConfig(), disabled);
await assert.rejects(analyzeDatasheetFigure(figure, client), /配置/);

const invalidUrls = [
	'file:///c:/a.pdf',
	'http://files.example.com/file',
	'https://client/api',
	'https://localhost',
	'https://a.localhost',
	'https://host.local',
	'https://metadata.google.internal',
	'https://a.localdomain',
	'https://a.lan',
	'https://router.home.arpa',
	'https://127.0.0.1.',
	'https://127.1',
	'https://0x7f000001',
	'https://2130706433',
	'https://0177.0.0.1',
	'https://%31%32%37.0.0.1',
	'https://[::1]',
	'https://[::ffff:192.168.1.1]',
	'https://10.1.2.3',
	'https://172.16.1.1',
	'https://192.168.1.10',
	'https://169.254.169.254',
	'https://100.64.1.1',
	'https://127.0.0.1.nip.io',
	'https://a.sslip.io',
	'https://user:pass@files.example.com',
	'https://@files.example.com',
	'https://files.example.com:4443',
	'https://example.com/?access_token=private',
	'https://example.com/?%61pi-key=secret',
	'https://example.com/?X-Amz-Signature=secret',
	'https://%65xample.com',
	'https://a..example.com',
	'https://example.com:443@localhost',
	'https://example.com\\@other.com',
	'https://example.com/../v1',
	'https://example.com/%2e./v1',
	'https://example.com/%zz',
	'https://example.com/a%0ab',
	'https://example.com/a?%2561pi-key=secret',
	'https://example.com/%5c@host',
	'https://example.com/a?ok=1;token=secret',
];
for (const url of invalidUrls) {
	await assert.rejects(downloadDatasheet(url, client), url);
	await assert.rejects(saveVisionConfig({ ...config, baseUrl: url, apiKey }), url);
}
assert.equal(calls.length, 0);
assert.deepEqual(getVisionConfig(), disabled);
const enabled = { ...config, configured: true, hasApiKey: true };
assert.deepEqual(await saveVisionConfig({ ...config, baseUrl: `${config.baseUrl}/chat/completions/`, apiKey }), enabled);
assert.deepEqual(getVisionConfig(), enabled);
assert.deepEqual(await saveVisionConfig({ ...config, model: 'vision-next', apiKey: '' }), { ...enabled, model: 'vision-next' });
await assert.rejects(saveVisionConfig({ ...config, apiKey: 'header\r\ninjection' }), /Key/);
assert.deepEqual(await saveVisionConfig({ ...config, baseUrl: `${config.baseUrl}/proxy` }), { ...config, baseUrl: `${config.baseUrl}/proxy`, configured: false, hasApiKey: false });
assert.equal(await saveVisionConfig(config).then(s => s.configured), false);
await assert.rejects(analyzeDatasheetFigure(figure, client), /配置/);
await saveVisionConfig({ ...config, apiKey });
storageOk = false;
await assert.rejects(saveVisionConfig({ ...config, clear: true }), /存储/);
storageOk = true;
assert.deepEqual(getVisionConfig(), enabled);

const pdf = new TextEncoder().encode('%PDF-1.7\n测试\n%%EOF');
for (const length of [pdf.length, pdf.length + 1, pdf.length + 2, 131072, 20 * 1024 * 1024]) {
	const bytes = new Uint8Array(length);
	bytes.set(pdf);
	reply = () => new Response(bytes);
	const result = await downloadDatasheet(`${pdfUrl}#page=7`, client);
	assert.equal(result.base64, Buffer.from(bytes).toString('base64'));
	assert.equal(result.url, pdfUrl);
	assert.equal(result.title, '手册.pdf');
	const call = calls.at(-1)!;
	assert.equal(call.method, 'GET');
	assert.equal(call.url, pdfUrl);
	assert.equal(call.data, undefined);
	assert.equal(call.options.redirect, 'error');
	assert.equal(call.options.credentials, 'omit');
	assert.deepEqual(call.options.headers, { Accept: 'application/pdf' });
	assert.ok(!JSON.stringify(call).includes(apiKey));
}
reply = () => ({ status: 200, arrayBuffer: async () => pdf.buffer });
assert.equal((await downloadDatasheet(pdfUrl, client)).base64, Buffer.from(pdf).toString('base64'));
reply = () => new Response('<html>', { headers: { 'Content-Type': 'application/pdf' } });
await assert.rejects(downloadDatasheet(pdfUrl, client), /PDF 签名/);
reply = () => new Response(pdf, { status: 404 });
await assert.rejects(downloadDatasheet(pdfUrl, client), /404/);
reply = () => new Response(pdf, { status: 302 });
await assert.rejects(downloadDatasheet(pdfUrl, client), /重定向/);
reply = () => ({ status: 200, redirected: true, url: pdfUrl, arrayBuffer: () => pdf.buffer });
await assert.rejects(downloadDatasheet(pdfUrl, client), /重定向/);
reply = () => ({ status: 200, url: 'https://127.0.0.1/', arrayBuffer: () => pdf.buffer });
await assert.rejects(downloadDatasheet(pdfUrl, client), /重定向/);
reply = () => new Response(pdf, { headers: { 'Content-Length': '20971521' } });
await assert.rejects(downloadDatasheet(pdfUrl, client), /20 MiB/);
let cancelled = false;
reply = () => new Response(new ReadableStream({
	start(controller) {
		controller.enqueue(pdf);
		controller.enqueue(new Uint8Array(20 * 1024 * 1024));
	},
	cancel() { cancelled = true; },
}));
await assert.rejects(downloadDatasheet(pdfUrl, client), /20 MiB/);
assert.ok(cancelled);

const originalTimeout = globalThis.setTimeout;
try {
	(globalThis as any).setTimeout = (fn: () => void) => originalTimeout(fn, 1);
	reply = () => new Promise(() => {});
	await assert.rejects(downloadDatasheet(pdfUrl, client), /超时/);
	assert.equal(calls.at(-1)?.options.signal.aborted, true);
	reply = () => ({ status: 200, arrayBuffer: () => new Promise(() => {}) });
	await assert.rejects(downloadDatasheet(pdfUrl, client), /超时/);
	reply = () => ({ status: 200, text: () => new Promise(() => {}) });
	await assert.rejects(analyzeDatasheetFigure(figure, client), /超时/);
}
finally {
	globalThis.setTimeout = originalTimeout;
}

calls.length = 0;
for (const image of [
	'https://example.com/a.jpg',
	'data:image/png;base64,/9j/4AAB/9k=',
	'data:image/jpeg;base64,AABBCCDD',
	'data:image/jpeg;base64,/9j/0000',
	'data:image/jpeg;base64,/9j/4!AB/9k=',
	figure.image + figure.image,
	`data:image/jpeg;base64,${Buffer.from('ffd8ffe00001ffd9ffd8ffe00001ffd9', 'hex').toString('base64')}`,
	`data:image/jpeg;base64,/9j/${'A'.repeat(6 * 1024 * 1024)}/9k=`,
]) {
	await assert.rejects(analyzeDatasheetFigure({ ...figure, image }, client), /JPEG/);
}
for (const page of [0, 1.5, -1, Number.NaN])
	await assert.rejects(analyzeDatasheetFigure({ ...figure, page }, client), /页码/);
assert.equal(calls.length, 0);
const answer = '图 1，VIN：1，电容值不确定。';
reply = () => Response.json({ choices: [{ message: { content: answer } }] });
assert.equal(await analyzeDatasheetFigure(figure, client), answer);
const vision = calls[0];
assert.equal(vision.url, `${config.baseUrl}/chat/completions`);
assert.equal(vision.method, 'POST');
assert.equal(vision.options.headers.Authorization, `Bearer ${apiKey}`);
assert.equal(vision.options.redirect, 'error');
assert.equal(vision.options.credentials, 'omit');
const input = JSON.parse(vision.data!);
assert.equal(input.model, config.model);
assert.equal(input.tools, undefined);
assert.equal(input.messages.length, 2);
assert.match(input.messages[0].content, /禁止臆造/);
assert.match(input.messages[1].content[0].text, /ABC-123.*手册.pdf.*7/);
assert.deepEqual(input.messages[1].content.slice(1), [{ type: 'image_url', image_url: { url: figure.image } }]);
assert.ok(!vision.data!.includes(apiKey));
assert.ok(!vision.data!.includes('never-use-chat-key'));
reply = () => ({ status: 200, text: () => JSON.stringify({ choices: [{ message: { content: [{ type: 'text', text: answer }, { type: 'tool_call', text: 'bad' }] } }] }) });
assert.equal(await analyzeDatasheetFigure(figure, client), answer);
reply = () => Response.json({ choices: [{ message: { tool_calls: [{ name: 'doNotRun' }] } }] });
await assert.rejects(analyzeDatasheetFigure(figure, client), /识图文本/);
reply = () => Response.json({ choices: [{ message: { content: apiKey } }] });
assert.ok(!(await analyzeDatasheetFigure(figure, client)).includes(apiKey));
for (const fail of [
	() => { throw new Error(apiKey); },
	() => new Response(apiKey, { status: 401 }),
	() => new Response(apiKey),
	() => ({ redirected: true, status: 200 }),
	() => Response.json({ error: apiKey }),
]) {
	reply = fail;
	await assert.rejects(analyzeDatasheetFigure(figure, client), (e: Error) => !e.message.includes(apiKey));
}
assert.deepEqual(await saveVisionConfig({ ...config, clear: true }), disabled);
assert.deepEqual(getVisionConfig(), disabled);
assert.ok(!JSON.stringify(Array.from(storage.values())).includes(apiKey));

// 走面板实际宿主分派，并模拟 EDA 入口不可用的浏览器全局。存储既支持字符串块也支持配置对象。
const projectId = 'project-a';
let current = projectId;
const device = { model: ' ABC-123 ', supplierId: 'c123' };
const mockStorage = new Map<string, any>();
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: current }) },
	sys_ClientUrl: client,
	sys_Storage: {
		getExtensionUserConfig: (key: string) => mockStorage.get(key),
		setExtensionUserConfig: async (key: string, value: any) => {
			mockStorage.set(key, value);
			return true;
		},
		deleteExtensionUserConfig: async (key: string) => mockStorage.delete(key),
	},
};
const invoke = (action: string, params: Record<string, unknown> = {}, webAccess = false) => invokeDatasheetHost({ projectId, action, ...params }, { webAccess });
const globals = { URL, URLSearchParams, AbortController, Response, TextDecoder };
const visionBytes = Buffer.from(JSON.stringify({ choices: [{ message: { content: answer } }] }));
const success = () => ({ status: 200, arrayBuffer: async () => visionBytes });
try {
	for (const name of Object.keys(globals))
		(globalThis as any)[name] = undefined;
	calls.length = 0;
	for (const action of ['project', 'visionConfig', 'saveVisionConfig', 'search', 'download', 'save', 'list', 'pdf', 'access', 'query', 'figure', 'delete']) {
		for (const wrong of [undefined, 'project-b'])
			await assert.rejects(invoke(action, { ...device, projectId: wrong }, true), /工程/);
	}
	assert.equal(mockStorage.size, 0);
	assert.deepEqual(await invoke('project'), { projectId });
	assert.deepEqual(await invoke('visionConfig'), disabled);
	for (const url of invalidUrls) {
		await assert.rejects(invoke('download', { url }, true));
		await assert.rejects(invoke('saveVisionConfig', { ...config, baseUrl: url, apiKey }));
	}
	assert.deepEqual(await invoke('saveVisionConfig', { ...config, baseUrl: 'HTTPS://VISION.example.com:443/v1/', apiKey }), enabled);
	assert.deepEqual(await invoke('visionConfig'), enabled);
	await assert.rejects(invoke('download', { url: pdfUrl }), /关闭/);
	await assert.rejects(invoke('search', device), /关闭/);
	assert.equal(calls.length, 0);
	// 首个引擎无结果，不依赖 URL 全局也能回退；只外发型号，不携带工程或供应商编号。
	reply = () => ({ status: 200, text: async () => calls.length === 1 ? '<rss/>' : `<item><title>ABC</title><link>${pdfUrl}</link></item>` });
	const search = await invoke('search', device, true);
	assert.equal(search.query, 'ABC-123 datasheet filetype:pdf');
	assert.equal(search.results[0].url, pdfUrl);
	assert.equal(calls.length, 2);
	for (const call of calls)
		assert.ok(call.url.endsWith(`q=${encodeURIComponent(search.query)}`));
	reply = () => ({ status: 200, url: pdfUrl, arrayBuffer: async () => pdf.buffer });
	const downloaded = await invoke('download', { url: `${pdfUrl}#page=2` }, true);
	assert.equal(downloaded.base64, Buffer.from(pdf).toString('base64'));
	assert.equal(calls.at(-1)?.options.signal, undefined);
	const inputDoc = { ...device, ...downloaded, pages: ['第一页', '第二页'], allowAi: true };
	const saved = await invoke('save', inputDoc);
	const doc = { ...device, id: saved.id };
	assert.equal(saved.allowAi, false);
	assert.equal(saved.supplierId, 'C123');
	assert.equal(await invoke('pdf', doc), downloaded.base64);
	const confirmed = { ...doc, page: 2, image: figure.image, updatedAt: saved.updatedAt, baseUrl: config.baseUrl, visionModel: config.model };
	calls.length = 0;
	await assert.rejects(invoke('saveFigure', { ...doc, page: 1, summary: '伪造' }), /未知/);
	for (const invalid of [
		{ id: 'bad' },
		{ model: 'other' },
		{ supplierId: 'C124' },
		{ page: '2' },
		{ page: 0 },
		{ page: 3 },
		{ page: 1.5 },
		{ updatedAt: undefined },
		{ updatedAt: 'stale' },
		{ baseUrl: undefined },
		{ visionModel: undefined },
		{ baseUrl: 'https://other.example.com' },
		{ visionModel: 'wrong' },
		{ image: 'https://example.org/image.jpg' },
	]) {
		await assert.rejects(invoke('figure', { ...confirmed, ...invalid }));
	}
	assert.equal(calls.length, 0);
	reply = success;
	const { meta, summary } = await invoke('figure', { ...confirmed, title: '不可伪造标题' });
	assert.equal(summary, answer);
	assert.ok(meta.updatedAt > saved.updatedAt);
	assert.deepEqual(meta.figurePages, [2]);
	assert.equal(calls.length, 1);
	assert.match(calls[0].data!, /ABC-123.*页码.*2/);
	assert.doesNotMatch(calls[0].data!, /手册.pdf|不可伪造标题|C123|project-a/);
	const readFigure = () => invoke('query', { ...doc, request: { tool: 'readDatasheetFigure', page: 2 } });
	assert.equal((await readFigure()).pages[0].figure, answer);
	await assert.rejects(invoke('figure', confirmed), /版本/);
	assert.equal(calls.length, 1);
	const next = { ...confirmed, updatedAt: meta.updatedAt, page: 1 };
	reply = () => {
		current = 'project-b';
		return success();
	};
	await assert.rejects(invoke('figure', next), /工程/);
	current = projectId;
	assert.deepEqual(await invoke('list', device), [meta]);
	reply = async () => {
		await invoke('access', { ...doc, allowAi: true });
		return success();
	};
	await assert.rejects(invoke('figure', next), /版本/);
	const [allowed] = await invoke('list', device);
	assert.equal(allowed.allowAi, true);
	assert.deepEqual(allowed.figurePages, [2]);
	reply = async () => {
		await invoke('save', { ...inputDoc, id: saved.id, title: '新 PDF' });
		return success();
	};
	await assert.rejects(invoke('figure', { ...confirmed, updatedAt: allowed.updatedAt }), /版本/);
	const [fresh] = await invoke('list', device);
	assert.equal(fresh.allowAi, false);
	assert.deepEqual(fresh.figurePages, []);
	assert.equal((await readFigure()).pages[0].figure, undefined);
	await invoke('delete', doc);
	assert.deepEqual(await invoke('saveVisionConfig', { clear: true }), disabled);
}
finally {
	Object.assign(globalThis, globals);
}
console.log('datasheet-network selftest OK: anonymous PDF, timeout, redirects, sandbox host, project, search, vision consent and races');
