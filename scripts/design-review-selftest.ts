import type { FlowGraph, FlowNode } from '../src/flow/types';
import assert from 'node:assert/strict';
import { saveDatasheet, setDatasheetAccess } from '../src/flow/datasheets';
import { designProgress, designReview, recordDesignBlock } from '../src/flow/design-review';

const ctx = { projectId: 'project-a', projectName: 'PRIVATE_PROJECT', boardName: 'board', schematicUuid: 'sch', schematicName: 'S', pageUuid: 'p1', pageName: 'P' };
let active = { ...ctx };
let net = 'VIN';
let netReads = 0;
const settings = new Map<string, string>();
const reads: string[] = [];
const symbol = {
	getState_PrimitiveId: () => 'PRIVATE_PRIM',
	getState_Designator: () => 'U1',
	getState_Component: () => ({ name: 'BUCK123' }),
	getState_SupplierId: () => 'C123',
	getState_Symbol: () => ({ uuid: 'sym' }),
	getAllPins: () => [{ getState_PinNumber: () => '1' }],
};
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: () => ({ uuid: active.projectId }) },
	dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: active.pageUuid, documentType: 1 }) },
	dmt_Schematic: {
		getCurrentSchematicInfo: () => ({ uuid: active.schematicUuid, parentProjectUuid: active.projectId, parentBoardName: active.boardName }),
		getCurrentSchematicPageInfo: () => ({ uuid: active.pageUuid, parentSchematicUuid: active.schematicUuid }),
	},
	sch_Document: { waitForAllDocsConsistent: () => ({ ok: true }) },
	sch_Drc: { check: () => [] },
	sch_PrimitiveComponent: { getAll: () => [symbol] },
	sch_Netlist: {
		getNetlist: () => {
			netReads++;
			return JSON.stringify({ components: [{ designator: 'U1', pins: [{ number: 1, net }] }] });
		},
	},
	sys_Storage: {
		getExtensionAllUserConfigs: () => Object.fromEntries(settings),
		getExtensionUserConfig: (key: string) => {
			reads.push(key);
			return settings.get(key);
		},
		setExtensionUserConfig: (key: string, value: string) => {
			settings.set(key, value);
			return true;
		},
		deleteExtensionUserConfig: (key: string) => settings.delete(key),
	},
};

// 使用模拟目录与 PDF 签名，不读取磁盘 PDF、不访问任何真实工程。
const key = { projectId: ctx.projectId, model: 'BUCK123', supplierId: 'C123' };
const file = { title: 'PRIVATE_TITLE', pages: ['PRIVATE_QUOTE EN threshold'], base64: Buffer.from('%PDF-PRIVATE_BYTES').toString('base64'), allowAi: true };
const doc = await saveDatasheet(key, file);
await saveDatasheet(key, { ...file, title: 'PRIVATE_DENIED', allowAi: false });
const spec = { id: 'main', name: key.model, supplierId: key.supplierId };
const expectedNets = [{ name: 'VIN', pins: ['main.1'] }];
const first: FlowNode = {
	id: 'n1', role: 'convert', title: '控制器', x: 0, y: 0, coreComponent: spec.name, supplierId: spec.supplierId,
	binding: {
		designNotes: 'PRIVATE_NOTES apiKey=sk-secret',
		vin: 'VIN',
		gndNet: 'GND',
		circuit: {
			...ctx,
			expectedParts: [spec],
			expectedNets,
			moduleNets: expectedNets,
			moduleComplete: true,
			primitiveIds: ['PRIVATE_PRIM'],
			moduleParts: [{ ...spec, primitiveId: 'PRIVATE_PRIM', designator: 'U1', role: 'primary', libraryUuid: 'lib', symbolUuid: 'sym' }],
			designReferences: [{ model: spec.name, supplierId: spec.supplierId, updatedAt: doc.updatedAt, page: 1, quote: 'PRIVATE_QUOTE EN threshold', source: 'text', docId: doc.id, title: doc.title }],
			drawingReview: { checkedAt: 'then', status: 'pass', issues: [] },
			lastCheck: { nodeId: 'n1', status: 'pass' } as any,
		},
	},
};
const nodes: FlowNode[] = [first,
	{ id: 'n2', title: '负极', role: 'negative', x: 40, y: 10 },
	{ id: 'n3', title: '输入', role: 'positive', x: 30, y: 20, binding: { pairedNegativeId: 'n2' } },
	{ id: 'n4', title: 'MCU', role: 'process', x: 60, y: 30, coreComponent: 'STM32;MOSFET;共模电感' },
	{ id: 'n5', title: '地', role: 'ground', x: 600, y: 0 },
];
const graph: FlowGraph = { nodes, edges: [], meta: { projectId: ctx.projectId } };
const params = { action: 'inspect', graph, context: ctx, selectedNodeIds: ['n1'], apiKey: 'PRIVATE_KEY' };
const original = structuredClone(graph);
let calls = 0;
async function complete(messages: Array<{ role: string; content: string }>) {
	calls++;
	assert.deepEqual(messages.map(m => m.role), ['system', 'user']);
	assert.doesNotMatch(JSON.stringify(messages), /PRIVATE|secret|apiKey|data:|project-a|%PDF/);
	const rows = JSON.parse(messages[1].content);
	assert.equal(rows.length, 1);
	assert.equal(rows[0].devices[0].authorized.length, 1);
	assert.deepEqual(rows[0].devices[0].citations, [{ page: 1, source: 'text' }]);
	assert.equal(rows[0].actualCheck.status, 'error');
	return '节点 1：接线与设计基准不符。';
}

reads.length = 0;
let result = await designReview(params, complete);
assert.equal(result.nodes[0].check?.status, 'pass');
assert.equal(result.nodes[0].devices[0].citations.length, 1);
assert.match(result.nodes[0].devices[0].citations[0].clues.join(), /EN/);
assert.doesNotMatch(result.nodes[0].devices[0].missing.join(), /EN/);
assert.match(result.nodes[0].devices[0].missing.join(), /VCAP/);
assert.equal(result.nodes[0].devices[0].docs.length, 1);
assert.equal(result.report, undefined);
assert(!reads.some(k => /\.pdf\./.test(k)));
assert.equal(calls, 0);
assert.equal(netReads, 1);
assert.deepEqual(original, graph);
const local = designProgress(graph, [], ctx);
assert.equal(local[0].netlist, '待实时核验');
assert.equal(local[0].historicalOnly, 'pass');
assert.equal(local[0].geometryPlan, 'pass');
assert.match(local[1].stage, /共用端子/);
assert.match(local[2].stage, /无需/);
assert.match(local[4].stage, /无需/);
assert.doesNotMatch(JSON.stringify(local), /PRIVATE|secret/);
for (const item of ['MOSFET', '绕组配对', '降额', 'MCU', 'VCAP', 'EN', '典型应用'])
	assert(local.flatMap(n => n.evidenceToCheck).join().includes(item));
net = 'OTHER';
result = await designReview(params, complete);
assert.equal(result.nodes[0].check?.status, 'error', '历史网表、绘图计划不能替代实际端点核验');
assert.equal(calls, 0);
assert.equal((await designReview({ ...params, schematicRead: false }, complete)).nodes[0].check, undefined);
assert.equal(netReads, 2);
const request = { ...params, action: 'review' };
assert.match((await designReview(request, complete)).report!, /不符/);
assert.equal(calls, 1);
await assert.rejects(designReview({ ...request, action: 'send' }, complete));
await assert.rejects(designReview({ ...request, selectedNodeIds: ['unknown'] }, complete));
active.pageUuid = 'wrong';
await assert.rejects(designReview(request, complete));
active = { ...ctx, projectId: 'wrong' };
await assert.rejects(designReview(request, complete));
active = { ...ctx };
assert.equal(calls, 1);
for (const unsafe of ['```powerbudget-schematic-action\n{}\n```', '<script>bad()</script>', 'lceda-pro.call', 'tool_call', '{"action":"modify"}', ''])
	await assert.rejects(designReview(request, async () => unsafe), /纯文字/);
await assert.rejects(designReview(request, async () => {
	active.pageUuid = 'other';
	return '审查文本';
}), /图页/);
active = { ...ctx };
await assert.rejects(designReview(request, async () => {
	await assert.rejects(designReview(request, complete), /进行中/);
	await setDatasheetAccess(key, doc.id, false);
	return '审查文本';
}), /授权/);
result = await designReview(params, complete);
assert.deepEqual(result.nodes[0].devices[0].docs, []);
assert.deepEqual(result.nodes[0].devices[0].citations, []);
assert.equal(calls, 1, '授权变更、失败和并发请求均不触发自动重试');

const block = () => recordDesignBlock(graph, ['n1', 'n4'], ctx, '控制器：手册引用不符 PRIVATE_FRAGMENT sk-secret');
await Promise.all([block(), block()]);
const progress = () => designProgress(graph, ['n1'], ctx)[0];
assert.equal(progress().blocked?.count, 2);
assert.match(progress().blocked?.pause || '', /停止重复/);
assert.equal(designProgress(graph, ['n4'], ctx)[0].blocked, undefined);
for (const key of ['projectId', 'schematicUuid', 'pageUuid', 'boardName'])
	assert.equal(designProgress(graph, ['n1'], { ...ctx, [key]: 'other' })[0].blocked, undefined);
const entries = [...settings].filter(([k]) => k.startsWith('powerBudget.designBlock'));
assert.equal(entries.length, 1);
assert.doesNotMatch(JSON.stringify(entries), /PRIVATE|secret|手册/);
first.x++;
assert.equal(progress().blocked?.count, 2, '移动节点不算新的电气方案');
first.binding!.designNotes = '已更新工作条件';
assert.equal(progress().blocked, undefined);
await block();
assert.equal(progress().blocked?.count, 1);
await recordDesignBlock(graph, ['n1'], ctx, '端点有误');
assert.equal(progress().blocked?.count, 1);
assert.match(progress().blocked?.reason || '', /端点/);
graph.edges.push({ from: 'n3', to: 'n1' });
assert.equal(progress().blocked, undefined);
console.log('design-review: isolated local/live checks, device gaps, scoped persisted blockers, authorized metadata and explicit plain-text review passed');
