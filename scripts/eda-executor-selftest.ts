import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { chatWithAi } from '../src/flow/ai';
import { diagnoseEda, edaLastRoute, executeEda } from '../src/flow/eda-executor';
import { isValidAiMcpUrl, normalizeAiMcpConfig, publicAiMcpConfig } from '../src/flow/mcp-client';

if (!globalThis.crypto)
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
const target = { projectId: 'project', documentUuid: 'page', documentType: 1 };
const config = normalizeAiMcpConfig({ token: 'fixture-token', mode: 'prefer' });
const only = normalizeAiMcpConfig({ mode: 'cli' }, config);
const native = normalizeAiMcpConfig({ enabled: false }, config);
assert.equal(native.mode, 'native');
assert.equal(only.token, config.token);
assert.equal(normalizeAiMcpConfig({ url: 'http://localhost:9000' }, config).token, '');
assert(!JSON.stringify(publicAiMcpConfig(config)).includes(config.token));
assert(!isValidAiMcpUrl('http://127.0.0.1:3030@remote.test'));
let calls = 0;
let mutations = 0;
let ticket = '';
let offline = false;
let ambiguous = false;
let active = { ...target };
const sent: any[] = [];
const storage = new Map<string, any>();
const host = {
	dmt_Project: { getCurrentProjectInfo: () => ({ uuid: active.projectId, name: 'same title', data: [] }) },
	dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: active.documentUuid, parentProjectUuid: active.projectId, documentType: active.documentType }) },
	sch_Document: { waitForAllDocsConsistent: () => ({ ok: true }) },
	sch_PrimitiveComponent: { getAll: () => [] },
	sch_PrimitiveWire: { getAll: () => [] },
	sys_Storage: {
		getExtensionUserConfig: (key: string) => key === 'powerBudget.ai' ? { apiKey: 'model-key', model: 'mock', mcp: config } : storage.get(key),
		setExtensionUserConfig: async (key: string, value: any) => { storage.set(key, value); return true; },
		deleteExtensionUserConfig: async (key: string) => storage.delete(key),
	},
	sys_ClientUrl: { request: async (url: string, _method: string, raw: string, options: any) => {
		if (url !== `${config.url}/mcp`) {
			const payload = JSON.parse(raw);
			sent.push(payload);
			assert(!raw.includes(config.token));
			const content = sent.length === 1 ? '```powerbudget-tool-call\n{"tool":"sch.summary","arguments":{}}\n```' : '已读取';
			return { ok: true, status: 200, text: () => JSON.stringify({ choices: [{ message: { content } }] }) };
		}
		calls++;
		assert.equal(options.headers.Authorization, `Bearer ${config.token}`);
		assert.equal(options.redirect, 'error');
		if (offline)
			throw new Error('network unreachable');
		const rpc = JSON.parse(raw);
		const { path, input } = rpc.params.arguments;
		let data: any;
		if (path === 'doctor')
			data = { connected: true, versionMatch: true, bridgeVersion: '4.1.128' };
		else if (path === 'session.list')
			data = ['other', 'right'].map(sessionId => ({ status: 'alive', sessionId, title: 'same title' }));
		else if (input.args?.ticket) {
			assert.equal(input.session, 'right');
			ticket = input.args.ticket;
			const stored = storage.get(`powerBudget.cliTask.${ticket}`);
			assert(stored && stored.ticket === ticket && stored.target.documentUuid === target.documentUuid);
			storage.delete(`powerBudget.cliTask.${ticket}`);
			data = stored.task.method === 'probe' ? true : stored.task.method === 'live:sch.summary'
				? { tool: 'sch.summary', target, unit: '10mil', total: 0, components: [], wireCount: 0, netCount: 0, nets: [] }
				: stored.task.params?.fixtureResult;
		}
		else {
			data = input.session === 'right' || ambiguous ? active : { ...active, projectId: 'other' };
		}
		const response = { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, path, data }) }] } };
		return { status: 200, text: () => `event: message\ndata: ${JSON.stringify(response)}\n\n` };
	} },
};
(globalThis as any).eda = host;
const write = async () => ++mutations;
assert.equal((await diagnoseEda(config)).sessionId, 'right');
assert.equal(storage.size, 0, 'one-shot mailbox must be deleted after dispatch');
assert.equal(await executeEda(only, 'draw', target, write, { remote: { method: 'fixture', params: { fixtureResult: 1 } } }), 1);
assert.equal(edaLastRoute()?.route, 'cli');
assert.equal(await executeEda(config, 'draw', target, write, { remote: { method: 'fixture', params: { fixtureResult: 2 } } }), 2);
assert.equal(mutations, 0, 'CLI mode must not run native closure');
ambiguous = true;
await assert.rejects(executeEda(only, 'draw', target, write, { remote: { method: 'fixture' } }), /唯一定位/);
ambiguous = false;
active = { ...target, documentUuid: 'different' };
await assert.rejects(executeEda(config, 'draw', target, write, { remote: { method: 'fixture' } }), /变化/);
active = { ...target };
offline = true;
await assert.rejects(executeEda(only, 'draw', target, write, { remote: { method: 'fixture' } }), /MCP/);
assert.equal(await executeEda(config, 'draw', target, write), 1);
assert.equal(edaLastRoute()?.route, 'native');
const previous = calls;
assert.equal(await executeEda(native, 'draw', target, write), 2);
assert.equal(calls, previous);
offline = false;
const result = await chatWithAi({ context: { contextType: 'fullAccess', project: { projectId: 'project', pageUuid: 'page' }, flowchart: { nodes: [], edges: [] } }, messages: [{ role: 'user', content: '读取当前原理图' }] });
assert.equal(result.toolTrace?.[0].ok, true);
assert.equal(edaLastRoute()?.route, 'cli');
assert.match(sent[0].messages[0].content, /sch\.component/);
assert.ok(sent[0].messages.some((m: any) => m.content.includes('wireCount')));
console.log('EDA executor: exact target, single-use mailbox, strict/native/fallback, proactive and on-demand reads passed');
