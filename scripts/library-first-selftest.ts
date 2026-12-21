import assert from 'node:assert/strict';
import { executeAiToolCall } from '../src/flow/ai-tools';
import { chatWithAi } from '../src/flow/ai';

const traffic: string[] = [];
const device = { name: 'LM74700QDBVTQ1', uuid: 'dev', libraryUuid: 'lib', otherProperty: { 'Supplier Part': 'C2653623' } };
const manual = 'https://www.ti.com/lit/ds/symlink/lm74700-q1.pdf';
const web = 'https://www.ti.com/product/LM74700-Q1';
const lib = {
	search: async () => { throw new Error('must use exact lookup for a C number'); },
	searchByProperties: async () => { traffic.push('library'); return [{ ...device, otherProperty: { 'Supplier Part': 'C99' } }, device]; },
	get: async (uuid: string, libraryUuid: string) => {
		traffic.push('detail');
		return { uuid, libraryUuid, association: { symbol: { uuid: 'symbol', libraryUuid: 'symbol-lib' } }, property: { supplierId: 'C2653623', otherProperty: { Datasheet: manual, '数据手册': 'https://127.0.0.1/local.pdf', unrelated: 'https://example.org/ignored.pdf' } } };
	},
};
const text = (value: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) });
const call = (tool: string, args: Record<string, unknown>) => `\`\`\`powerbudget-tool-call\n${JSON.stringify({ tool, arguments: args })}\n\`\`\``;
const answers = [call('webFetch', { url: web }), call('devicePins', { supplierId: 'C2653623' }), '按库里的链接导入手册，当前尚未读取正文。'];
const client = { async request(url: string, method: string, body?: string) {
	if (method === 'POST') {
		const next = answers.shift();
		assert.ok(next);
		if (answers.length === 1)
			assert.match(body || '', /器件任务须先查嘉立创库/);
		if (!answers.length) {
			assert.match(body || '', /lm74700-q1\.pdf/);
			assert.match(body || '', /bodyRead/);
		}
		return text({ choices: [{ message: { content: next } }] });
	}
	traffic.push(url);
	return { ok: true, status: 200, text: async () => '<title>TI</title><p>Product page.</p>' };
} };
(globalThis as any).eda = {
	lib_Device: lib,
	lib_Symbol: { getGeometry: async (id: string, library: string) => {
		assert.deepEqual([id, library], ['symbol', 'symbol-lib']);
		return { pins: [{ pinNumber: 1, pinName: 'ANODE' }] };
	} },
	sys_Storage: { getExtensionUserConfig: () => ({ apiKey: 'mock', model: 'mock' }) },
	sys_ClientUrl: client,
};
const result = await chatWithAi({ messages: [{ role: 'user', content: '补绘电路，核对 LM74700 数据手册' }] });
assert.match(result.content, /尚未读取/);
assert.deepEqual(traffic, ['library', 'detail']);
assert.equal(result.toolTrace?.find(x => x.tool === 'devicePins')?.ok, true);
assert.deepEqual((result.toolTrace?.find(x => x.tool === 'devicePins')?.data as any).datasheet.links, [manual]);
const original = globalThis.URL;
try {
	(globalThis as any).URL = undefined;
	const page = await executeAiToolCall({ tool: 'webFetch', arguments: { url: web } }, client);
	assert.equal(page.ok, true);
	assert.match(JSON.stringify(page.data), /Product page/);
	assert.equal(traffic.at(-1), web);
	for (const url of ['https://127.0.0.1/test', 'https://a.test@10.0.0.1/test', 'https://shared.internal/test'])
		assert.equal((await executeAiToolCall({ tool: 'webFetch', arguments: { url } }, client)).ok, false);
	const count = traffic.length;
	const pdf = await executeAiToolCall({ tool: 'webFetch', arguments: { url: manual } }, client);
	assert.match(JSON.stringify(pdf.data), /不是|不要假装/);
	assert.equal(traffic.length, count);
}
finally {
	globalThis.URL = original;
}
console.log('Library-first: exact C number, detail links, search priority, sandbox URL and PDF handoff passed');
