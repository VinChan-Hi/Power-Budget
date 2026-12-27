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
const viewer = 'chrome-extension://bnjoienjhhclcabnkbhhfndecoipmcdg/background/jgpdf/layout/index.html?file=';
const tiPdf = 'https://www.ti.com/lit/ds/symlink/lm74700-q1.pdf';
assert.equal((await downloadDatasheet(viewer + tiPdf.slice(0, -1), client)).url, tiPdf);
assert.equal((await downloadDatasheet(viewer + encodeURIComponent(tiPdf), client)).url, tiPdf);
await assert.rejects(downloadDatasheet(viewer + 'file:///private.pdf', client), /HTTPS/);
assert.equal(calls.at(-1)?.url, tiPdf);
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

// 最小真页结构：只选预览 iframe，忽略被签名的下载接口、认证附件和其他嵌入标签。
const lcsc = 'https://item.szlcsc.com/datasheet/';
const attachment = 'https://atta.szlcsc.com/upload/public/pdf/source/';
const landing1 = `${lcsc}ACM1513-551-2PL-TLHF/112698.html`;
const landing2 = `${lcsc}SMBJ10CA-E3%2F5B/2071386.html`;
const embedded1 = `${attachment}20241219/8F2ADFFF428C51A6BDEB93B8272F9382.pdf`;
const embedded2 = `${attachment}20210504/294C802C60AB6C7A75E8934FCA9AC73C.pdf`;
const iframe = (src: string) => `<iframe id="myPdfIframe" src="${src}#page=1&amp;view=fitH" class="h-screen w-full border-0"></iframe>`;
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const recentCalls = (from: number) => calls.slice(from).map(call => call.url);
for (const [landing, embedded] of [[landing1, embedded1], [landing2, embedded2]]) {
	const from = calls.length;
	reply = () => calls.at(-1)?.url === landing
		? html(`<!DOCTYPE html><h1>数据手册</h1>${iframe(embedded)}<script id="__NEXT_DATA__" type="application/json">{"pdfFileDetailVO":{"fileUrl":"${embedded}","urlSign":"?Signature=private"},"certification":"${attachment}20261110/B90B8C61375A8603C23ECEE3CED9BB01.pdf"}</script>`)
		: new Response(pdf, { headers: { 'Content-Type': 'application/pdf' } });
	assert.deepEqual(await downloadDatasheet(`${landing}#page=9`, client), {
		base64: Buffer.from(pdf).toString('base64'), url: landing, resolvedUrl: embedded, title: embedded.split('/').at(-1),
	});
	assert.deepEqual(recentCalls(from), [landing, embedded]);
	for (const call of calls.slice(from)) {
		assert.equal(call.method, 'GET');
		assert.equal(call.data, undefined);
		assert.equal(call.options.redirect, 'error');
		assert.equal(call.options.credentials, 'omit');
		assert.equal(call.options.referrerPolicy, 'no-referrer');
		assert.equal(call.options.headers.Authorization, undefined);
	}
}
// A different supported landing uses the actual iframe, not an ID/model guess or static mapping.
const otherLanding = `${lcsc}OTHER-PART/123456.html`;
let from = calls.length;
reply = () => calls.at(-1)?.url === otherLanding
	? html(`<!-- ${iframe(embedded2)} --><template>${iframe(embedded2)}</template><textarea>${iframe(embedded2)}</textarea><script>const fake = '${iframe(embedded2)}';</script>${iframe(embedded1)}`)
	: new Response(pdf);
assert.equal((await downloadDatasheet(otherLanding, client)).resolvedUrl, embedded1);
assert.deepEqual(recentCalls(from), [otherLanding, embedded1]);

// 新版 item 页面：没有 myPdfIframe id 的静态 iframe 仍是预览；多个预览 iframe 取第一份。
for (const [body, expected] of [
	[`<iframe src="${embedded1}#page=1&amp;view=fitH" title="PDF"></iframe>`, embedded1],
	[`<iframe id="other" src="${embedded1}"></iframe>`, embedded1],
	[`<iframe data-id="myPdfIframe" src="${embedded1}"></iframe>`, embedded1],
	[iframe(embedded1) + iframe(embedded2), embedded1],
] as Array<[string, string]>) {
	const from = calls.length;
	reply = () => calls.at(-1)?.url === otherLanding ? html(body) : new Response(pdf);
	assert.equal((await downloadDatasheet(otherLanding, client)).resolvedUrl, expected);
	assert.deepEqual(recentCalls(from), [otherLanding, expected]);
}

const nextData = (webData: any, body = '') => html(`${body}<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { webData } } })}</script>`);
const certPdf = `${attachment}20260509/5411F3E4F9AA6BF72B2F7B74FB06A492.pdf`;
const firstSpec = `${attachment}20150811/1457707344439.pdf`;
const secondSpec = `${attachment}20250928/4AA512EBCD0C7EB8C4707099713CC8DA.pdf`;
const relativeSpec = (url: string) => url.slice('https://atta.szlcsc.com'.length);
// 认证资料排在规格书前、规格书有多份、iframe 指向别的手册时：必须从 Next 数据选择 pdf_property 第一份。
from = calls.length;
reply = () => calls.at(-1)?.url === otherLanding
	? nextData({
		datasheetData: {
			fileTypeVOList: [
				{ fileType: 'certification_data_property', detailVOList: [{ fileUrl: relativeSpec(certPdf) }] },
				{ fileType: 'industry_information', detailVOList: [{ fileUrl: relativeSpec(secondSpec) }] },
				{ fileType: 'pdf_property', detailVOList: [{ fileUrl: relativeSpec(firstSpec) }, { fileUrl: relativeSpec(secondSpec) }] },
			],
		},
	}, `<iframe src="${embedded2}#page=1&amp;view=fitH"></iframe>`)
	: new Response(pdf);
assert.equal((await downloadDatasheet(otherLanding, client)).resolvedUrl, firstSpec);
assert.deepEqual(recentCalls(from), [otherLanding, firstSpec]);

// 只有认证资料/行业资料、没有 pdf_property 时不下载其他 PDF。
from = calls.length;
reply = () => calls.at(-1)?.url === otherLanding
	? nextData({ datasheetData: { fileTypeVOList: [
		{ fileType: 'certification_data_property', detailVOList: [{ fileUrl: relativeSpec(certPdf) }] },
		{ fileType: 'industry_information', detailVOList: [{ fileUrl: relativeSpec(secondSpec) }] },
	] } })
	: new Response(pdf);
await assert.rejects(downloadDatasheet(otherLanding, client), /公开 PDF 地址.*本地导入/);
assert.deepEqual(recentCalls(from), [otherLanding]);

// 没有规格书分组时，遗留 productpdf/fileList 仍作为规格书兜底（不取认证资料）。
from = calls.length;
reply = () => calls.at(-1)?.url === otherLanding
	? nextData({ datasheetData: {
		fileTypeVOList: [{ fileType: 'certification_data_property', detailVOList: [{ fileUrl: relativeSpec(certPdf) }] }],
		fileList: [{ annexType: 'productpdf', annexUrl: relativeSpec(firstSpec) }, { annexType: 'certification', annexUrl: relativeSpec(certPdf) }],
	} })
	: new Response(pdf);
assert.equal((await downloadDatasheet(otherLanding, client)).resolvedUrl, firstSpec);
assert.deepEqual(recentCalls(from), [otherLanding, firstSpec]);

// Browser CORS may hide the HTML. Only the exact reviewed full model and ID may use the unsigned known PDF.
for (const [landing, embedded] of [[landing1, embedded1], [landing2, embedded2], ...['%2f', '%252F', '%252f'].map(slash => [landing2.replace('%2F', slash), embedded2])]) {
	const from = calls.length;
	reply = () => {
		if (calls.at(-1)?.url === landing)
			throw new TypeError('Failed to fetch (CORS)');
		return new Response(pdf);
	};
	const result = await downloadDatasheet(landing, client);
	assert.equal(result.url, landing);
	assert.equal(result.resolvedUrl, embedded);
	assert.deepEqual(recentCalls(from), [landing, embedded]);
}
for (const landing of [otherLanding, landing1.replace('112698', '112699'), landing1.replace('ACM1513', 'ACM1514'), landing2.replace('%2F', '%25252F'), `${landing2}?other=value`]) {
	const from = calls.length;
	reply = () => { throw new Error(`Network ${apiKey}`); };
	await assert.rejects(downloadDatasheet(landing, client), (error: Error) => /CORS/.test(error.message) && !error.message.includes(apiKey));
	assert.deepEqual(recentCalls(from), [landing]);
}
from = calls.length;
reply = () => { throw new TypeError('CORS blocked'); };
await assert.rejects(downloadDatasheet(otherLanding, client), /CORS.*本地导入/);
assert.deepEqual(recentCalls(from), [otherLanding]);

for (const body of [
	`<a href="${embedded1}">PDF</a>`,
	`<pre>&lt;iframe id="myPdfIframe" src="${embedded1}"&gt;</pre>`,
	`<iframe id="myPdfIframe" src="${embedded1}" src="${embedded1}"></iframe>`,
	`<iframe id="myPdfIframe" src="${embedded1}"/><iframe id="myPdfIframe" src="${embedded2}"></iframe>`,
	iframe('https://evil.example.com/a.pdf'),
	iframe(embedded1.replace('atta.szlcsc.com', 'atta.szlcsc.com.evil.example.com')),
	iframe(embedded1.replace('/source/', '/source/../')),
	iframe(embedded1.replace('/source/', '/source/x%2F')),
	iframe(`${embedded1}?Signature=private`),
	iframe(`${embedded1}?tracking=1`),
]) {
	const from = calls.length;
	reply = () => html(body);
	await assert.rejects(downloadDatasheet(landing1, client), /公开 PDF 地址.*本地导入/);
	assert.deepEqual(recentCalls(from), [landing1]);
}

for (const invalid of [
	() => new Response('', { status: 302, headers: { Location: embedded1 } }),
	() => new Response('', { status: 403 }),
	() => ({ status: 200, url: embedded1 }),
	() => new Response(iframe(embedded1), { headers: { 'Content-Type': 'text/plain' } }),
	() => html(' '.repeat(512 * 1024 + 1)),
]) {
	const from = calls.length;
	reply = invalid;
	await assert.rejects(downloadDatasheet(landing1, client), /本地导入/);
	assert.deepEqual(recentCalls(from), [landing1]);
}
for (const invalid of [
	() => html('<html>Not PDF</html>'),
	() => new Response('', { status: 302, headers: { Location: 'https://evil.example.com/a.pdf' } }),
	() => new Response(pdf, { headers: { 'Content-Length': '20971521' } }),
]) {
	const from = calls.length;
	reply = () => calls.at(-1)?.url === landing1 ? html(iframe(embedded1)) : invalid();
	await assert.rejects(downloadDatasheet(landing1, client), /本地导入/);
	assert.deepEqual(recentCalls(from), [landing1, embedded1]);
}
from = calls.length;
const unrelated = 'https://example.com/datasheet/ACM1513-551-2PL-TLHF/112698.html';
reply = () => html(iframe(embedded1));
await assert.rejects(downloadDatasheet(unrelated, client), /PDF 签名/);
assert.deepEqual(recentCalls(from), [unrelated]);

const originalTimeout = globalThis.setTimeout;
try {
	(globalThis as any).setTimeout = (fn: () => void) => originalTimeout(fn, 1);
	reply = () => new Promise(() => {});
	await assert.rejects(downloadDatasheet(pdfUrl, client), /超时/);
	assert.equal(calls.at(-1)?.options.signal.aborted, true);
	const from = calls.length;
	await assert.rejects(downloadDatasheet(landing1, client), /超时.*本地导入/);
	assert.deepEqual(recentCalls(from), [landing1]);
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
const projectNames = new Map([[projectId, '主工程'], ['project-b', '外工程']]);
const device = { model: ' ABC-123 ', supplierId: 'c123' };
const mockStorage = new Map<string, any>();
(globalThis as any).eda = {
	dmt_Project: {
		getCurrentProjectInfo: async () => ({ uuid: current, friendlyName: projectNames.get(current) || '' }),
		getProjectInfo: async (uuid: string) => ({ uuid, friendlyName: projectNames.get(uuid) || '' }),
	},
	sys_ClientUrl: client,
	sys_Storage: {
		getExtensionUserConfig: (key: string) => mockStorage.get(key),
		getExtensionAllUserConfigs: () => Object.fromEntries(mockStorage),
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
	for (const action of ['project', 'visionConfig', 'saveVisionConfig', 'search', 'download', 'save', 'list', 'pdf', 'access', 'query', 'figure', 'delete', 'listSaved', 'savedPdf', 'savedQuery']) {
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
	const page = new Uint8Array(Buffer.from(iframe(embedded2), 'utf8'));
	reply = () => calls.at(-1)?.url === landing2
		? { status: 200, url: landing2, headers: { get: () => 'text/html; charset=utf-8' }, arrayBuffer: async () => page.buffer }
		: { status: 200, url: embedded2, arrayBuffer: async () => pdf.buffer };
	const resolved = await invoke('download', { url: landing2 }, true);
	assert.equal(resolved.url, landing2);
	assert.equal(resolved.resolvedUrl, embedded2);
	assert.equal(resolved.base64, Buffer.from(pdf).toString('base64'));
	reply = () => ({ status: 200, url: pdfUrl, arrayBuffer: async () => pdf.buffer });
	const downloaded = await invoke('download', { url: `${pdfUrl}#page=2` }, true);
	assert.equal(downloaded.base64, Buffer.from(pdf).toString('base64'));
	assert.equal(calls.at(-1)?.options.signal, undefined);
	assert.deepEqual(await invoke('listSaved'), [], '搜索和下载候选在保存前不进入全部手册目录');
	const inputDoc = { ...device, ...downloaded, pages: ['第一页', '第二页'], allowAi: true };
	const saved = await invoke('save', inputDoc);
	const doc = { ...device, id: saved.id };
	assert.equal(saved.allowAi, true);
	assert.equal(saved.supplierId, 'C123');
	assert.equal(await invoke('pdf', doc), downloaded.base64);

	// 新入口无需当前器件；归属只用于显式读取持久资料，不扩展旧操作的工程或写入范围。
	calls.length = 0;
	current = 'project-b';
	const foreignDevice = { model: 'OTHER-456', supplierId: 'C456' };
	const foreignInput = { ...inputDoc, ...foreignDevice, projectId: current, pages: ['另一个工程的全文'] };
	const foreign = await invoke('save', foreignInput);
	await invoke('access', { ...foreignDevice, projectId: current, id: foreign.id, allowAi: false });
	const hostStorage = (globalThis as any).eda.sys_Storage;
	const originalWrite = hostStorage.setExtensionUserConfig;
	hostStorage.setExtensionUserConfig = async () => false;
	const temporary = await invoke('save', foreignInput);
	hostStorage.setExtensionUserConfig = originalWrite;
	assert.equal(temporary.temporary, true);
	current = projectId;
	const document = { projectId: 'project-b', ...foreignDevice, id: foreign.id };
	const request = { tool: 'readDatasheetPages', pages: [1] };
	const savedList = await invoke('listSaved');
	assert.deepEqual(new Set(savedList.map((meta: any) => meta.id)), new Set([saved.id, foreign.id]));
	assert.equal(savedList.find((meta: any) => meta.id === saved.id).projectName, '主工程');
	assert.equal(savedList.find((meta: any) => meta.id === foreign.id).projectName, '外工程');
	assert.equal(await invoke('savedPdf', { document }), downloaded.base64);
	assert.equal((await invoke('savedQuery', { document, request, forAi: true })).pages[0].text, '另一个工程的全文');
	for (const invalid of [
		undefined, null, [], {}, { ...document, projectId: 5 }, { ...document, projectId: ' project-b ' },
		{ ...document, model: '' }, { ...document, supplierId: 123 }, { ...document, supplierId: 'c456' },
		{ ...document, id: '' }, { ...document, id: '../pdf' }, { ...document, temporary: true },
		{ ...document, id: temporary.id }, { ...document, projectId }, { ...document, model: 'ABC-123' },
	]) {
		await assert.rejects(invoke('savedPdf', { document: invalid }));
		await assert.rejects(invoke('savedQuery', { document: invalid, request }));
	}
	const readonlySnapshot = new Map(mockStorage);
	for (const action of ['save', 'access', 'delete', 'figure', 'saveVisionConfig', 'autoComplete', 'pdf', 'query', 'list'])
		await assert.rejects(invoke(action, { ...inputDoc, id: saved.id, document, request }), /归属标识/);
	await assert.rejects(invoke('pdf', { ...foreignDevice, id: foreign.id }));
	await assert.rejects(invoke('query', { ...foreignDevice, id: foreign.id, request }));
	assert.deepEqual((await invoke('list', device)).map((meta: any) => meta.id), [saved.id]);
	assert.deepEqual(mockStorage, readonlySnapshot, '外工程归属不能导致误写当前工程或配置');
	const originalRead = hostStorage.getExtensionUserConfig;
	const originalEnumeration = hostStorage.getExtensionAllUserConfigs;
	for (const action of ['listSaved', 'savedPdf', 'savedQuery']) {
		hostStorage.getExtensionUserConfig = (name: string) => {
			current = 'project-b';
			return originalRead(name);
		};
		hostStorage.getExtensionAllUserConfigs = () => {
			current = 'project-b';
			return originalEnumeration();
		};
		await assert.rejects(invoke(action, action === 'listSaved' ? {} : { document, request }), /工程/);
		current = projectId;
	}
	hostStorage.getExtensionUserConfig = originalRead;
	hostStorage.getExtensionAllUserConfigs = originalEnumeration;
	assert.equal(calls.length, 0, '本地浏览不能触发网络或模型');
	current = 'project-b';
	await invoke('delete', { ...foreignDevice, projectId: current, id: temporary.id });
	current = projectId;
	await invoke('deleteSaved', { projectId, document });
	assert.equal((await invoke('listSaved')).some((meta: any) => meta.id === foreign.id), false);
	await assert.rejects(invoke('deleteSaved', { projectId, document: { ...document, projectId: projectId } }));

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
	assert.equal(fresh.allowAi, true);
	assert.deepEqual(fresh.figurePages, []);
	assert.equal((await readFigure()).pages[0].figure, undefined);
	await invoke('delete', doc);
	assert.deepEqual(await invoke('saveVisionConfig', { clear: true }), disabled);
}
finally {
	Object.assign(globalThis, globals);
}
console.log('datasheet-network selftest OK: anonymous PDF, LCSC landing and CORS fallback, timeout, redirects, sandbox host, project, search, vision consent and races');
