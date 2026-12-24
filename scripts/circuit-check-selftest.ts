import type { FlowCircuitBinding, FlowNode } from '../src/flow/types';
import assert from 'node:assert/strict';
import { checkNodeCircuits, parsePinNets } from '../src/flow/circuit-check';

const ctx = { projectId: 'project', projectName: 'Test', boardName: 'main', schematicUuid: 's', schematicName: 'S', pageUuid: 'p', pageName: 'P' };
function node(id: string, changes: Partial<FlowCircuitBinding> = {}): FlowNode {
	const spec = { name: 'LDO', id: 'core', supplierId: 'C123' };
	const expectedNets = [{ name: 'VIN', pins: ['core.1'] }, { name: 'GND', pins: ['core.2'] }];
	const circuit: FlowCircuitBinding = {
		...ctx, primitiveIds: [id], moduleComplete: true, expectedParts: [spec], expectedNets,
		moduleParts: [{ ...spec, role: 'primary', primitiveId: id, designator: `U${id}`, libraryUuid: 'lib', symbolUuid: 'sym', symbolLibraryUuid: 'lib' }],
		moduleNets: expectedNets, ...changes,
	};
	return { id, title: id, role: 'convert', x: 0, y: 0, binding: { circuit } };
}

function symbol(id: string, symbolUuid = 'sym') {
	return {
		getState_PrimitiveId: () => id,
		getState_Designator: () => `U${id}`,
		getState_UniqueId: () => `uid${id}`,
		getState_Component: () => ({ name: 'LDO' }),
		getState_SupplierId: () => 'C123',
		getState_Symbol: (): { uuid: string; libraryUuid: string } | undefined => ({ uuid: symbolUuid, libraryUuid: 'lib' }),
		getState_OtherProperty: (): { PowerBudgetModuleId?: string; PowerBudgetPartId?: string } => ({}),
		getAllPins: () => ['1', '2'].map(n => ({ getState_PinNumber: () => n, getState_PrimitiveId: () => `${id}:${n}`, getState_NoConnected: () => false })),
	};
}
function entry(id: string) {
	return { props: { 'Designator': `U${id}`, 'Unique ID': `uid${id}`, 'Supplier Part': 'C123' },
		pinInfoMap: { key7: { number: '1', net: 'VIN' }, key8: { number: '2', net: 'GND' } } };
}
const first = node('1');
const second = node('2');
const before = structuredClone(first);
const calls: string[] = [];
let active = { ...ctx };
let state = { ok: true, timeout: false };
let parts = [symbol('1'), symbol('2')];
let drc: unknown = [];
const easy = { projectId: ctx.projectId, components: { a: entry('1'), b: entry('2') } };
const jlc = { components: [1, 2].map(id => ({ designator: `U${id}`, pins: [{ pinNumber: 1, netName: 'VIN' }, { number: 2, net: 'GND' }] })) };
let file: string | undefined = JSON.stringify(jlc);
let raw = JSON.stringify(easy);
const mock = {
	dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: active.pageUuid, documentType: 1, parentProjectUuid: active.projectId }) },
	dmt_Schematic: {
		getCurrentSchematicInfo: () => ({ uuid: active.schematicUuid, parentBoardName: active.boardName, parentProjectUuid: active.projectId }),
		getCurrentSchematicPageInfo: () => ({ uuid: active.pageUuid, parentSchematicUuid: active.schematicUuid }),
	},
	sch_Document: { waitForAllDocsConsistent: async () => { calls.push('wait'); return state; } },
	sch_ManufactureData: { getNetlistFile: (_: string, type: string) => { calls.push(type); return file == null ? undefined : { text: () => file }; } },
	sch_Netlist: { getNetlist: (type: string) => { calls.push(type); return raw; } },
	sch_Drc: { check: (...args: boolean[]) => { calls.push(`drc:${args.join()}`); return drc; } },
	sch_PrimitiveComponent: { getAll: (...args: any[]) => { calls.push(`parts:${args.join()}`); return parts; } },
};
(globalThis as any).eda = mock;
const run = async (target = first) => (await checkNodeCircuits([target], ctx))[0];
const statuses = async (...nodes: FlowNode[]) => (await checkNodeCircuits(nodes, ctx)).map(r => r.status);
async function expectIssue(status: 'error' | 'unknown', message: RegExp) {
	const result = await run();
	assert.equal(result.status, status);
	assert.match(result.issues.map(issue => issue.message).join(), message);
}
const wrong = ['projectId', 'boardName', 'schematicUuid', 'pageUuid'].map(key => node('1', { [key]: 'other' }));
assert.deepEqual(await statuses(...wrong), wrong.map(() => 'unknown'));
for (const key of ['projectId', 'boardName', 'schematicUuid', 'pageUuid']) {
	active = { ...ctx, [key]: 'other' };
	assert.equal((await run()).status, 'unknown');
}
active = { ...ctx };
assert.deepEqual(calls, [], 'wrong scope must not touch any canvas API');
for (state of [{ ok: false, timeout: false }, { ok: false, timeout: true }, { ok: true, timeout: true }])
	assert.equal((await run()).status, 'unknown');
assert.deepEqual(calls.splice(0), ['wait', 'wait', 'wait']);
state = { ok: true, timeout: false };
assert.deepEqual(await statuses(first, wrong[0], second), ['pass', 'unknown', 'pass']);
assert.deepEqual(calls.splice(0), ['wait', 'drc:true,false,true', 'JLCEDA', 'parts:part,false']);
file = undefined;
const report = await run();
assert.deepEqual(calls.splice(0), ['wait', 'drc:true,false,true', 'JLCEDA', 'EasyEDA', 'parts:part,false']);
assert.equal(report.status, 'pass');
assert.deepEqual(report.pins, { total: 2, matched: 2 });
assert.deepEqual(report.nets, report.pins);
assert.deepEqual(report.parts, { total: 1, matched: 1 });
assert.deepEqual(first, before, 'read-only check must not mutate the graph');
assert.deepEqual(parsePinNets(raw).get('U1'), { 1: 'VIN', 2: 'GND' });
assert.deepEqual(parsePinNets(JSON.stringify(jlc)).get('U1'), { 1: 'VIN', 2: 'GND' });
assert.equal(parsePinNets('invalid').size, 0);

// 旧版已完成的完整数据可以核对；核心件、空基准、旧版半成品均不能误报通过。
assert.equal((await run(node('1', { expectedNets: undefined, expectedParts: undefined }))).status, 'pass');
assert.equal((await run(node('1', { expectedNets: undefined, moduleComplete: false }))).status, 'unknown');
assert.equal((await run(node('1', { expectedNets: [] }))).status, 'unknown');
assert.equal((await run(node('1', { expectedParts: [] }))).status, 'unknown');
assert.equal((await run(node('1', { moduleComplete: false, moduleNets: [] }))).status, 'warning');
const missing = await run(node('1', { expectedParts: [...first.binding!.circuit!.expectedParts!, { id: 'cap', name: 'CAP', supplierId: 'C456' }] }));
assert.equal(missing.status, 'error');
assert.equal(missing.issues[0].primitiveId, undefined);
assert.equal((await run(node('1', { expectedNets: [{ name: 'X', pins: ['core.1', 'core.1'] }] }))).status, 'unknown');
const partial = await run(node('1', { moduleNets: [], expectedNets: [{ name: 'VOUT', pins: ['core.1'] }] }));
assert.equal(partial.status, 'error');
assert.equal(partial.issues[0].primitiveId, '1');
assert.equal(partial.issues[0].actual, 'VIN');
assert.equal(partial.issues[0].expected, 'VOUT');

parts = [symbol('2')];
assert.equal((await run()).status, 'error');
parts = [];
assert.equal((await run()).status, 'unknown');
// Source 放置会复用工程库副本：实例的符号 UUID 与库搜索结果不同是常态，不能据此判失败。
parts = [symbol('1', 'project-copy')];
assert.equal((await run()).status, 'pass');
assert.deepEqual((await run()).parts, { total: 1, matched: 1 });
parts[0].getState_Symbol = () => ({ uuid: 'copy', libraryUuid: 'project' });
assert.equal((await run()).status, 'pass');
parts[0].getState_Symbol = () => undefined;
assert.equal((await run()).status, 'pass');
parts[0].getState_OtherProperty = () => ({ PowerBudgetModuleId: 'other' });
await expectIssue('unknown', /绑定冲突/);
parts[0].getState_OtherProperty = () => ({ PowerBudgetPartId: 'cap' });
await expectIssue('unknown', /绑定冲突/);
// UUID 相同或不同，都不能掩盖真实型号、供应商、绑定或逐脚核对的问题。
for (const symbolUuid of ['sym', 'project-copy']) {
	parts = [symbol('1', symbolUuid)];
	parts[0].getState_Component = () => ({ name: 'wrong' });
	await expectIssue('error', /型号或供应商编号不符/);
	parts[0].getState_Component = symbol('1').getState_Component;
	parts[0].getState_SupplierId = () => 'C999';
	await expectIssue('error', /型号或供应商编号不符/);
	parts[0].getState_SupplierId = symbol('1').getState_SupplierId;
	for (const props of [{ PowerBudgetModuleId: 'other' }, { PowerBudgetPartId: 'cap' }]) {
		parts[0].getState_OtherProperty = () => props;
		await expectIssue('unknown', /绑定冲突/);
	}
	parts[0].getState_OtherProperty = () => ({});
	assert.deepEqual(await statuses(first, node('other', { moduleParts: first.binding!.circuit!.moduleParts })),
		['unknown', 'unknown'], 'two nodes must not claim the same primitive');
	const pins = symbol('1').getAllPins();
	parts[0].getAllPins = () => pins.slice(1);
	await expectIssue('error', /符号缺少引脚/);
	parts[0].getAllPins = () => [...pins, { ...pins[0], getState_PrimitiveId: () => '1:duplicate' }];
	await expectIssue('unknown', /脚号不唯一/);
	parts[0].getAllPins = () => [];
	await expectIssue('unknown', /未读到引脚/);
	parts[0].getAllPins = () => pins.map(p => ({ ...p, getState_NoConnected: () => true }));
	await expectIssue('error', /漏连或标记为不连接/);
	parts[0].getAllPins = () => pins;
	raw = JSON.stringify({ components: [{ ...entry('1'), pinInfoMap: { key8: entry('1').pinInfoMap.key8 } }] });
	await expectIssue('error', /漏连/);
	raw = JSON.stringify({ components: [{ ...jlc.components[0], pins: [...jlc.components[0].pins, { number: '1', net: 'VIN' }] }] });
	await expectIssue('unknown', /脚号不唯一/);
	raw = JSON.stringify(easy);
	assert.equal((await run()).status, 'pass', 'restoring identity, ownership and pins must restore a passing check');
}
parts = [symbol('1'), symbol('2')];
for (file of ['', undefined]) {
	for (raw of ['', '{', '{}', '{"components":[]}', JSON.stringify({ ...easy, projectId: 'other' })])
		assert.equal((await run()).status, 'unknown');
}
raw = JSON.stringify({ components: [entry('1'), entry('1'), entry('2')] });
assert.equal(parsePinNets(raw).has('U1'), false);
assert.equal((await run()).status, 'unknown');
raw = JSON.stringify({ components: [{ ...jlc.components[0], pins: [...jlc.components[0].pins, { number: '1', net: 'VIN' }] }] });
assert.equal((await run()).status, 'unknown');
easy.components.a.pinInfoMap.key7.net = '';
raw = JSON.stringify(easy);
assert.match((await run()).issues[0].message, /漏连/);
easy.components.a.pinInfoMap.key7.net = 'GND';
raw = JSON.stringify(easy);
assert.match((await run()).issues.map(i => i.message).join(), /合并/);
assert.equal((await run()).nets.matched, 0);
assert.deepEqual(await statuses(first, second), ['error', 'error'], 'merge affects all checked users of the shorted net');
raw = JSON.stringify(jlc);

drc = [{ type: 'error', rule: 'REPEATREFDES', primitives: [{ primitiveId: 'x' }, { sheet: 'p', primitiveId: '1:1', designator: 'U1' }] },
	{ type: 'warn', children: [{ rule: 'CHECKFLOATPIN', primitives: [{ designator: 'U2' }] }, { rule: 'global' }] },
	{ type: 'fatalError', rule: 'global', net: 'GND', primitives: [{ primitiveId: '2', sheet: 'other' }] }];
const [a, b] = await checkNodeCircuits([first, second], ctx);
assert.equal(a.status, 'error');
assert.equal(a.issues[0].primitiveId, '1');
assert.equal(b.status, 'warning');
assert.equal(a.drc.errors, 2);
assert.equal(a.drc.warnings, 2);
assert.equal(b.drc.items.length, 4);
drc = [{ type: 'error', rule: 'global', net: 'VIN' }];
assert.equal((await run()).status, 'pass', 'net name alone does not establish DRC ownership');
drc = true;
assert.equal((await run()).status, 'unknown');
drc = [{ type: 'error', rule: 'DANGLING', primitives: [{ primitiveId: 'wire1', sheet: 'p' }] }];
assert.equal((await run(node('1', { primitiveIds: ['1', 'wire1'] }))).status, 'error');
assert.equal((await run()).status, 'pass');
drc = [{ type: 'new-unknown-rule' }];
assert.equal((await run()).status, 'unknown');
drc = [...Array.from({ length: 25 }, () => ({ type: 'warn', message: 'long'.repeat(100) })), { type: 'error', rule: 'last', primitives: [{ primitiveId: '1' }] }];
const large = await run();
assert.equal(large.status, 'error');
assert.equal(large.drc.warnings, 25);
assert.equal(large.drc.items.length, 20);
assert(large.drc.items[0].message.length <= 180);
raw = '';
const withoutNets = await run();
assert.equal(withoutNets.status, 'unknown');
assert.deepEqual(withoutNets.drc, large.drc);
raw = JSON.stringify(jlc);
drc = [];
mock.sch_Netlist.getNetlist = () => { active.pageUuid = 'other'; return raw; };
assert.equal((await run()).status, 'unknown', 'discard results if the page changes during a check');
console.log('circuit-check: scope, consistency, batch reads, symbols, netlists, merged nets and DRC passed');
