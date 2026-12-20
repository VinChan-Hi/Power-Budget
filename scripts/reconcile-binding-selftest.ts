import type { FlowGraph, FlowModulePart, SchematicContext } from '../src/flow/types';
import assert from 'node:assert/strict';
import { reconcileBinding } from '../src/flow/reconcile-binding';

const ctx: SchematicContext = { projectId: 'prj', projectName: 'project', schematicUuid: 'sch', schematicName: 'S1', pageUuid: 'page', pageName: 'P1', boardName: 'B' };
const main: FlowModulePart = { id: 'reg', role: 'primary', name: 'LDO-A', libraryUuid: 'lib', supplierId: 'C101', primitiveId: 'old', designator: 'U9' };
const fet: FlowModulePart = { ...main, id: 'fet', role: 'support', name: 'FET', supplierId: 'C202', primitiveId: 'q', designator: 'Q2' };
const diode: FlowModulePart = { ...fet, id: 'diode', name: 'DIODE', supplierId: 'C203', primitiveId: 'd', designator: 'D1' };
const circuit = {
	...ctx,
	moduleParts: [fet, main, diode],
	primitiveIds: ['wire', 'q', 'box', 'old', 'd'],
	designators: ['U9', 'Q2', 'D1'],
	moduleNets: [{ name: 'rail', pins: ['reg.1', 'fet.2', 'diode.1'] }],
	moduleComplete: true,
	frames: [{ primitiveId: 'box', x: 1, y: 2, width: 100, height: 100 }],
	acceptedMissingDesignators: ['U9', 'D1'],
};
const graph: FlowGraph = {
	meta: { projectId: ctx.projectId },
	nodes: [{
		id: 'module', role: 'convert', title: 'rail', x: 0, y: 0, primitiveId: 'old',
		binding: { name: main.name, supplierId: main.supplierId, primitiveId: 'old', designator: 'U9', libraryUuid: 'lib', circuit, returnNet: 'BAT-', designNotes: 'keep' },
		coreImports: [{ ...main, ...ctx, importedAt: 'old-date' }, { ...fet, ...ctx }],
	}],
	edges: [],
};
const actual = { ...main, primitiveId: 'new', designator: 'U3' };
const twin = { ...actual, primitiveId: 'twin', designator: 'U4' };
let components = [fet, diode, actual, twin];
let tags: Record<string, string> = {};
let sourceTags: Record<string, string> = {};
let active = ctx.pageUuid;
let ready = true;
let oldError = 'PRIMITIVE_NOT_FOUND';
let switchDuringRead = false;
const calls: string[] = [];
// 没有打开图页、选择、存储或写图服务，任何额外 API 访问都会使断言失败。
(globalThis as any).eda = new Proxy({
	dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'prj', data: [{ itemType: 'Board', name: 'B', schematic: { uuid: 'sch', name: 'S1', page: [{ uuid: 'page', name: 'P1' }] } }] }) },
	dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ uuid: active, documentType: 1, parentProjectUuid: 'prj' }) },
	dmt_Schematic: { getCurrentSchematicPageInfo: async () => ({ uuid: active, name: 'P1', parentSchematicUuid: 'sch' }) },
	sch_Document: { waitForAllDocsConsistent: async () => ({ ok: ready, timeout: !ready }) },
	sch_PrimitiveComponent: {
		getAll: async (type: string, allPages: boolean) => {
			assert.equal(type, 'part');
			assert.equal(allPages, false);
			return components.map(part => ({
				getState_PrimitiveId: () => part.primitiveId,
				getState_Designator: () => part.designator,
				getState_Name: () => '={Manufacturer Part}',
				getState_Component: () => ({ name: part.name, libraryUuid: part.libraryUuid }),
				getState_SupplierId: () => part.supplierId,
				getState_OtherProperty: () => part.primitiveId === 'new' ? tags : {},
			}));
		},
	},
	sch_SourcePrimitiveComponent: {
		get: async ({ primitiveId, ...address }: any) => {
			assert.deepEqual(address, { projectId: 'prj', schematicName: 'S1', pageName: 'P1' });
			calls.push(primitiveId);
			const part = components.find(p => p.primitiveId === primitiveId);
			if (switchDuringRead)
				active = 'elsewhere';
			if (!part)
				return { ok: false, error: { code: oldError } };
			const properties = { 'Manufacturer Part': part.name, 'Supplier Part': part.supplierId, ...(primitiveId === 'new' ? sourceTags : {}) };
			return { ok: true, value: { primitiveId, designator: part.designator, properties } };
		},
	},
}, {
	get(target, name) {
		assert.ok(Object.hasOwn(target, name), `unexpected EDA API: ${String(name)}`);
		return Reflect.get(target, name);
	},
});

const before = structuredClone(graph);
const preview = await reconcileBinding(graph, 'module', ctx);
assert.equal(preview.binding, undefined);
assert.equal(preview.coreImports, undefined);
assert.deepEqual(preview.candidates.map(p => p.designator), ['U3', 'U4']);
const choice = preview.candidates[0];
const result = await reconcileBinding(graph, 'module', ctx, structuredClone(choice));
assert.equal(calls.filter(id => id === 'new').length, 2);
assert.deepEqual(graph, before);
assert.equal(result.binding?.primitiveId, 'new');
assert.equal(result.binding?.designator, 'U3');
assert.equal(result.binding?.returnNet, 'BAT-');
assert.equal(result.binding?.designNotes, 'keep');
assert.deepEqual(result.binding?.circuit, {
	...circuit,
	primitiveIds: ['wire', 'q', 'box', 'new', 'd'],
	designators: ['U3', 'Q2', 'D1'],
	moduleParts: [fet, actual, diode],
	count: 5,
	moduleComplete: false,
	acceptedMissingDesignators: ['D1'],
});
assert.deepEqual(result.coreImports, [{ ...actual, ...ctx, importedAt: 'old-date' }, { ...fet, ...ctx }]);

// 同一图元被重新编号时只允许原实例；手工选区绝不被转换成可自动补绘的模块。
const manual = structuredClone(graph);
delete manual.nodes[0].binding!.circuit!.moduleParts;
components = [{ ...actual, primitiveId: 'old' }, twin];
const rename = await reconcileBinding(manual, 'module', ctx);
assert.deepEqual(rename.candidates.map(p => p.designator), ['U3']);
const renamed = await reconcileBinding(manual, 'module', ctx, rename.candidates[0]);
assert.deepEqual(renamed.binding?.circuit?.primitiveIds, circuit.primitiveIds);
assert.deepEqual(renamed.binding?.circuit?.designators, ['U3', 'Q2', 'D1']);
assert.equal(renamed.binding?.circuit?.moduleParts, undefined);

for (components of [[twin], [{ ...actual, name: 'LDO-B' }], [{ ...actual, supplierId: 'C999' }], [actual, { ...twin, designator: 'u3' }], [{ ...actual, designator: 'U5' }]])
	await assert.rejects(reconcileBinding(graph, 'module', ctx, choice), /重新核对/);
components = [actual, twin];
for (tags of [{ PowerBudgetNodeId: 'other' }, { PowerBudgetModuleId: 'other' }, { PowerBudgetCoreImportNodeId: 'other' }, { PowerBudgetPartRole: 'support' }, { PowerBudgetPartId: 'fet' }])
	await assert.rejects(reconcileBinding(graph, 'module', ctx, choice), /重新核对/);
tags = {};
for (sourceTags of [{ PowerBudgetSupplierId: 'C666' }, { PowerBudgetPartName: 'LDO-B' }, { PowerBudgetModuleId: 'other' }, { PowerBudgetPartRole: 'support' }])
	await assert.rejects(reconcileBinding(graph, 'module', ctx, choice), /重新核对/);
sourceTags = {};
for (const conflict of [{ binding: { circuit: { primitiveIds: ['new'] } } }, { coreImports: [actual] }, { binding: { designator: 'U3' } }, { primitiveId: 'new' }]) {
	const taken = structuredClone(graph);
	taken.nodes.push({ id: 'taken', title: 'occupied', role: 'process', x: 0, y: 0, ...conflict });
	await assert.rejects(reconcileBinding(taken, 'module', ctx, choice), /重新核对/);
}
for (const change of [{ projectId: 'other' }, { pageUuid: 'old-page' }, { schematicUuid: 'other' }, { boardName: 'other' }])
	await assert.rejects(reconcileBinding(graph, 'module', { ...ctx, ...change }, choice), /工程|图页/);
oldError = 'PRIMITIVE_TYPE_MISMATCH';
await assert.rejects(reconcileBinding(graph, 'module', ctx), /旧图元/);
oldError = 'PRIMITIVE_NOT_FOUND';
ready = false;
await assert.rejects(reconcileBinding(graph, 'module', ctx), /同步/);
ready = true;
switchDuringRead = true;
await assert.rejects(reconcileBinding(graph, 'module', ctx, choice), /激活/);
assert.deepEqual(graph, before);
console.log('read-only binding reconciliation selftest ok');
