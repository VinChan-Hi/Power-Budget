import type { FlowGraph, FlowModulePart, SchematicContext } from '../src/flow/types';
import assert from 'node:assert/strict';
import { applyFlowGraph, generateFromFlow, importCoreComponentsToSchematic, normalizeGraph, readFlowFromSchematic, readStoredGraph, saveGraph } from '../src/flow/engine';

const ctx: SchematicContext = {
	projectId: 'project', projectName: 'Project', boardName: 'Board',
	schematicUuid: 'sch', schematicName: 'S', pageUuid: 'page', pageName: 'P1',
};
const primary: FlowModulePart = {
	id: 'reg', role: 'primary', primitiveId: 'p1', name: 'LDO', supplierId: 'C101',
	designator: 'U1', libraryUuid: 'lib', symbolUuid: 'sym', symbolLibraryUuid: 'slib',
};
const support: FlowModulePart = {
	id: 'cin', role: 'support', primitiveId: 'p2', name: 'CAP', supplierId: 'C102', designator: 'C1', libraryUuid: 'lib',
};
const circuit = {
	...ctx,
	moduleParts: [primary, support],
	moduleNets: [{ name: 'VBAT', pins: ['reg.IN', 'cin.1'], kind: 'power' }],
	moduleComplete: true,
	primitiveIds: ['p1', 'p2', 'wire', 'box'],
	designators: ['U1', 'C1'],
	count: 4,
	frames: [{ primitiveId: 'box', x: 10, y: 210, width: 100, height: 200 }],
	bbox: { minX: 10, minY: 10, maxX: 110, maxY: 210 },
};
const graph: FlowGraph = {
	meta: { projectId: ctx.projectId, documentTitle: 'original' },
	nodes: [
		{ id: 'in', role: 'positive', x: 10, y: 5, title: 'input' },
		{
			id: 'rail', role: 'convert', x: 70, y: 75, width: 135, height: 45, title: 'user label', svg: '<g/>',
			status: 'complete', power: { outputVoltage: 3.3 }, coreComponent: 'LDO', supplierId: 'C101',
			binding: { name: 'LDO', libraryUuid: 'lib', primitiveId: 'p1', designator: 'U1', pinIn: '2', circuit },
		},
		{ id: 'load', role: 'process', x: 20, y: 160, title: 'unplaced', status: 'failed', power: { maxPower: 1 } },
		{ id: 'dgnd', role: 'ground', x: 0, y: 50, width: 240, height: 200, title: 'DGND' },
	],
	edges: [
		{ id: 'e1', from: 'in', to: 'rail', layer: 'power', geometry: { d: 'M 50 20 V 70' } },
		{ id: 'e2', from: 'rail', to: 'load', layer: 'power' },
		{ id: 's1', from: 'load', to: 'rail', layer: 'signal', signal: { control: 'io', level: 3.3 } },
	],
};

function instance(part: FlowModulePart, tags?: Record<string, string>) {
	return {
		getState_PrimitiveId: () => part.primitiveId,
		getState_Designator: () => part.designator,
		getState_Name: () => '={Manufacturer Part}',
		getState_X: () => 1200,
		getState_Y: () => 680,
		getState_OtherProperty: () => tags ?? {
			PowerBudgetModuleId: 'rail', PowerBudgetPartId: part.id, PowerBudgetPartRole: part.role,
			PowerBudgetPartName: part.name, PowerBudgetSupplierId: part.supplierId, PowerBudgetLibraryUuid: part.libraryUuid,
			...(part.role === 'primary' ? { PowerBudgetNodeId: 'rail', PowerBudgetRole: 'convert', PowerBudgetTitle: 'old label' } : {}),
		},
	};
}

let components = [instance(support), instance(primary)];
const storage = new Map<string, unknown>();
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: ctx.projectId, data: [{ itemType: 'Schematic', uuid: 'sch', name: 'S', page: [{ uuid: 'page', name: 'P1' }] }] }) },
	dmt_EditorControl: { openDocument: async () => 'tab', waitForDocumentReady: async () => true },
	sch_Document: { waitForAllDocsConsistent: async () => ({ ok: true }) },
	sch_PrimitiveComponent: { getAll: async (type: string) => type === 'part' ? components : [] },
	sch_Netlist: { getNetlist: () => JSON.stringify({ components: { u1: { props: { Designator: 'U1' }, pinInfoMap: { 1: { net: 'NC' }, 2: { net: 'GND' } } } } }) },
	sys_Storage: {
		getExtensionUserConfig: (key: string) => storage.get(key),
		setExtensionUserConfig: async (key: string, value: unknown) => storage.set(key, JSON.parse(JSON.stringify(value))),
	},
};

// 从裸图恢复，不将外围件展开成单独节点，也不把第一/最后一个引脚的网络当成端口。
const fresh = await readFlowFromSchematic(ctx);
assert.equal(fresh.nodes.length, 1);
const restored = fresh.nodes[0].binding!;
assert.equal(restored.name, primary.name);
assert.equal(restored.primitiveId, primary.primitiveId);
assert.equal(restored.vin, undefined);
assert.equal(restored.vout, undefined);
assert.equal(restored.circuit?.moduleParts?.find(p => p.id === support.id)?.supplierId, 'C102');
assert.equal(restored.circuit?.count, 2);

// 编辑器、存储、更新位号、未落图节点与同一节点的多种连线。
const normalized = normalizeGraph(graph);
assert.deepEqual(normalized.nodes[1].binding?.circuit, circuit);
assert.equal(await saveGraph(ctx.projectId, normalized), 1);
const saved = (await readStoredGraph(ctx.projectId))!;
assert.deepEqual(saved.nodes[1].binding?.circuit, circuit);
components = [instance({ ...support, designator: 'C4' }), instance(primary)];
const synced = await readFlowFromSchematic(ctx);
const rail = synced.nodes[1];
assert.deepEqual(synced.edges, saved.edges);
assert.deepEqual(synced.nodes.map(n => n.id), saved.nodes.map(n => n.id));
assert.deepEqual(synced.nodes[2], saved.nodes[2]);
assert.deepEqual(rail.power, saved.nodes[1].power);
assert.deepEqual([rail.title, rail.status, rail.x, rail.y, rail.width, rail.height, rail.svg], ['user label', 'complete', 70, 75, 135, 45, '<g/>']);
assert.equal(rail.binding?.pinIn, '2');
assert.deepEqual(JSON.parse(JSON.stringify(rail.binding?.circuit)), {
	...circuit, designators: ['U1', 'C4'], moduleParts: [primary, { ...support, designator: 'C4' }],
});
const current = structuredClone(graph);
current.nodes[1].title = 'unsaved';
assert.equal((await readFlowFromSchematic(ctx, current)).nodes[1].title, 'unsaved');
assert.deepEqual((await readFlowFromSchematic({ ...ctx, pageUuid: 'other' }, current)), current);
await assert.rejects(readFlowFromSchematic({ ...ctx, projectId: 'other' }, current), /工程不一致/);

// 复用已存在的原理图主件时，主件可能仅带旧标记或完全没有标记。
for (const tags of [{ PowerBudgetNodeId: 'rail' }, {}] as Record<string, string>[]) {
	components = [instance({ ...primary, designator: 'U8' }, tags), instance(support)];
	const reused = (await readFlowFromSchematic(ctx)).nodes[1].binding!;
	assert.equal(reused.name, 'LDO');
	assert.equal(reused.designator, 'U8');
	assert.deepEqual(reused.circuit?.designators, ['U8', 'C1']);
	assert.equal(reused.circuit?.moduleParts?.[0].role, 'primary');
}

// 不丢失缺件证据，不能用外围件、复制出的第二个同名主件替换主绑定。
components = [instance(primary)];
assert.deepEqual((await readFlowFromSchematic(ctx)).nodes[1].binding?.circuit?.designators, ['U1', 'C1']);
for (components of [[], [instance(support)], [instance(primary), instance({ ...primary, primitiveId: 'copy' })]])
	assert.deepEqual(await readFlowFromSchematic(ctx), saved);
await applyFlowGraph({ nodes: [{ id: 'rail', role: 'convert', x: 10, y: 20, title: 'updated' }] }, { mode: 'merge' });
assert.deepEqual((await readStoredGraph(ctx.projectId))?.nodes[1].binding?.circuit, circuit);

// 旧版原理图仍能通过显式端口连边。
storage.clear();
components = [
	instance(primary, { PowerBudgetNodeId: 'src', PowerBudgetVout: 'OUT' }),
	instance(support, { PowerBudgetNodeId: 'dst', PowerBudgetVin: 'OUT' }),
];
const legacy = await readFlowFromSchematic(ctx);
assert.equal(legacy.nodes.length, 2);
assert.ok(legacy.edges.some(edge => edge.from === 'src' && edge.to === 'dst'));

// 同一张旧图含手工选区、只作端口的器件、共用连接器；精简合并与回读不能丢失关联。
const manual = { ...ctx, primitiveIds: ['p1', 'd1', 'wire'], designators: ['U3', 'D1'] };
const guarded = normalizeGraph({
	nodes: [
		{ id: 'plus', role: 'positive', binding: { pairedNegativeId: 'minus', pinOut: '1', pinGnd: '2' } },
		{ id: 'minus', role: 'negative' },
		{ id: 'port', role: 'ground', binding: { portOnly: true } },
		{ id: 'rail', role: 'convert', primitiveId: 'p1', binding: { designator: 'U3', primitiveId: 'p1', circuit: manual, returnNet: 'BAT-', gndNet: 'ISO_GND', designNotes: '隔离输入' } },
	].map(node => ({ ...node, x: 3, y: 4, coreComponent: 'CONN' })),
	edges: [{ from: 'plus', to: 'rail' }, { from: 'rail', to: 'minus' }],
});
components = [instance(primary), instance(support)];
assert.deepEqual(await readFlowFromSchematic(ctx, guarded), guarded);
await saveGraph(ctx.projectId, guarded);
await applyFlowGraph({ nodes: guarded.nodes.map(({ id, role, x, y }) => ({ id, role, x, y })) }, { mode: 'merge' });
const merged = (await readStoredGraph(ctx.projectId))!;
assert.deepEqual(merged.nodes.map(n => n.binding), guarded.nodes.map(n => n.binding));
assert.equal(merged.nodes[3].primitiveId, 'p1');
let writes = 0;
const unexpected = () => { writes++; };
(globalThis as any).eda.sch_SourcePrimitiveComponent = { add: unexpected, addNetFlag: unexpected };
for (const result of [await generateFromFlow(guarded, ctx), await importCoreComponentsToSchematic(guarded, ctx)]) {
	assert.equal(result.created.length, 0);
	assert.deepEqual(result.skipped.map(item => item.nodeId), ['plus', 'minus', 'port', 'rail']);
	assert.match(result.skipped[0].reason, /节点电路/);
}
assert.equal(writes, 0);
console.log('module sync selftest ok');
