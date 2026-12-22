import assert from 'node:assert/strict';
import { movePcbComponent, readLiveEda } from '../src/flow/eda-live';

const sch = { projectId: 'project', documentUuid: 'page', documentType: 1 };
const pcb = { ...sch, documentUuid: 'board', documentType: 3 };
let focus = { ...sch };
let project = sch.projectId;
let consistent = true;
let switched = false;
let netProject = project;
let checkedPage = sch.documentUuid;
let calls = 0;

function symbol(id: string, numbers: string[]) {
	return {
		getState_PrimitiveId: () => id,
		getState_UniqueId: () => 'package',
		getState_Designator: () => 'U7',
		getState_SubPartName: () => `OPA.${id}`,
		getState_OtherProperty: () => ({ private: 'NEVER_FORWARD' }),
		getAllPins: () => numbers.map(pin => ({
			getState_PrimitiveId: () => `p${pin}`,
			getState_PinNumber: () => pin,
			getState_PinName: () => `N${pin}`,
			getState_NoConnected: () => pin === '3',
		})),
	};
}

const symbols = [symbol('a', ['1', '2']), symbol('b', ['3', '4'])];
const pins = { p1: { number: '1', net: 'GND' }, p2: { number: '2', net: 'VCC' }, p3: { number: '3', net: 'GND' }, p4: { number: '4', net: 'GND' }, p5: { number: '5', net: 'GND' } };
const schHost: any = {
	dmt_Project: { getCurrentProjectInfo: () => ({ uuid: project }) },
	dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: focus.documentUuid, documentType: focus.documentType, parentProjectUuid: focus.projectId }) },
	dmt_Schematic: {
		getCurrentSchematicInfo: () => ({ uuid: 'sch', parentProjectUuid: project }),
		getCurrentSchematicPageInfo: () => ({ uuid: sch.documentUuid, parentSchematicUuid: 'sch' }),
	},
	sch_Document: {
		waitForAllDocsConsistent: () => ({ ok: consistent }),
		checkComponentOverlaps: () => ({
			pageUuid: checkedPage,
			checkedCount: 2,
			uncheckedComponents: [{ primitiveId: 'c' }],
			overlaps: [{ componentA: { primitiveId: 'a' }, componentB: { primitiveId: 'b' }, relation: 'partial', private: 'NEVER_FORWARD' }],
		}),
	},
	sch_PrimitiveComponent: { getAll: (...args: any[]) => {
		calls++;
		assert.deepEqual(args, ['part', false]);
		if (switched)
			focus = pcb;
		return symbols;
	} },
	sch_PrimitiveWire: { getAll: () => [{ getState_Net: () => 'GND' }] },
	sch_Netlist: { getNetlist: () => JSON.stringify({
		projectId: netProject,
		components: {
			package: { props: { 'Designator': 'U7', 'Unique ID': 'package' }, pinInfoMap: pins },
			offpage: { props: { Designator: 'U8' }, pinInfoMap: pins },
		},
	}) },
	sch_Drc: { check: (...args: any[]) => {
		assert.deepEqual(args, [true, false, true]);
		return [
			{ type: 'error', rule: 'R1', primitives: [{ sheet: 'page', primitiveId: 'a' }, { sheet: 'page', primitiveId: 'b' }] },
			{ type: 'fatalError', rule: 'R2', primitives: [{ sheet: 'other', primitiveId: 'NEVER_FORWARD' }] },
			{ type: 'warn', rule: 'R3', primitives: [{ primitiveId: 'noSheet' }] },
		];
	} },
	sch_Primitive: { getPrimitivesBBox: ([id]: string[]) => ({ minX: id === 'a' ? 0 : 8, minY: 0, maxX: 10, maxY: 10 }) },
};
(globalThis as any).eda = schHost;
async function read(tool: string, args = {}, target = sch): Promise<any> {
	const value = await readLiveEda(tool, args, target);
	assert(!JSON.stringify(value).includes('NEVER_FORWARD'));
	return value;
}

await assert.rejects(read('sch.modify'));
await assert.rejects(read('pcb.summary'));
await assert.rejects(read('sch.summary', {}, { ...sch, documentUuid: 'different' }));
project = 'different';
await assert.rejects(read('sch.summary'));
project = sch.projectId;
consistent = false;
await assert.rejects(read('sch.summary'));
consistent = true;
assert.equal(calls, 0);
switched = true;
await assert.rejects(read('sch.summary'));
switched = false;
focus = sch;
assert.equal((await read(' SCH.Summary ', { limit: 1 })).more, true);
const match = await read('sch.component', { designator: 'u7' });
assert.deepEqual(match.components.map((c: any) => c.subPartName), ['OPA.a', 'OPA.b']);
assert.equal(match.components[0].pins[1].net, 'VCC');
assert.equal((await read('sch.component', { id: 'a' })).total, 1);
assert.equal((await read('sch.component', { primitiveId: 'b', pinOffset: 1 })).components[0].pins[0].pinNumber, '4');
assert.deepEqual((await read('sch.net', { net: 'GND' })).endpoints.map((p: any) => p.pinNumber), ['1', '4']);
netProject = 'different';
await assert.rejects(read('sch.net', { name: 'GND' }));
netProject = project;
const drc = await read('sch.drc');
assert.equal(drc.total, 1);
assert.deepEqual(drc.global, { total: 3, errors: 2, warnings: 1, unscoped: 1 });
assert.equal((await read('sch.overlaps')).skipped, 1);
checkedPage = 'other';
await assert.rejects(read('sch.overlaps'));
delete schHost.sch_Document.checkComponentOverlaps;
assert.equal((await read('sch.overlaps')).total, 1);

focus = pcb;
const initial = { x: 0, y: -5, layer: 2, rotation: 90, locked: false };
let state = { ...initial };
let duplicate = false;
let mode = '';
let writes = 0;
let rolledBack = 0;
let commits = 0;
let open = false;
const part = {
	getState_PrimitiveId: () => 'chip',
	getState_UniqueId: () => 'package',
	getState_Designator: () => 'U7',
	getState_PrimitiveLock: () => state.locked,
	getState_X: () => state.x,
	getState_Y: () => state.y,
	getState_Layer: () => state.layer,
	getState_Rotation: () => state.rotation,
	getState_Pads: () => [{ primitiveId: 'pad', padNumber: '1', net: 'GND' }],
};
const host = {
	...schHost,
	pcb_Net: { getNet: () => ({ length: 56 }), getAllNetsName: () => ['GND'] },
	pcb_PrimitiveComponent: {
		getAll: () => duplicate ? [part, part] : [part],
		get: (id: string) => id === 'chip' ? part : undefined,
		modify: (id: string, changes: any) => {
			assert(open && focus === pcb);
			assert.equal(id, 'chip');
			assert.deepEqual(changes, { x: 30, y: 40 });
			writes++;
			state = { ...state, ...changes };
			if (mode === 'switched')
				focus = sch;
			if (mode === 'wrong')
				state.y++;
			if (mode === 'throw')
				throw new Error('interrupted');
		},
	},
	pcb_Drc: { checkDetailed: () => {
		const violations = Array.from({ length: 55 }, (_, index) => ({ ruleName: 'clearance', obj1: `track-${index}`, obj2: 'pad', globalIndex: String(index) }));
		if (mode === 'changed' && open)
			violations[54].obj1 = 'new';
		return { state: 'failed', failedItems: mode === 'incomplete' ? 1 : 0, totalCount: violations.length, violations };
	} },
	pcb_Document: {
		beginCommandGroup: () => {
			assert(!open);
			open = true;
			return { groupId: 'group' };
		},
		commitCommandGroup: (id: string) => {
			assert(open && focus === pcb && id === 'group');
			if (mode === 'commitFailed')
				return false;
			commits++;
			open = false;
			return true;
		},
		rollbackCommandGroup: (id: string) => {
			assert(open && focus === pcb && id === 'group');
			rolledBack++;
			open = false;
			state = { ...initial };
			return true;
		},
	},
};
(globalThis as any).eda = host;
const board = await read('pcb.summary', {}, pcb);
assert.deepEqual(board.nets, ['GND']);
const expected = (await read('PCB.COMPONENT', { designator: 'u7' }, pcb)).components[0];
assert.equal(expected.pins[0].pinId, 'pad');
const net = await read('pcb.net', { name: 'GND' }, pcb);
assert.equal(net.endpoints[0].designator, 'U7');
assert.equal(net.length, 56);
const boardDrc = await read('pcb.drc', { limit: 1000 }, pcb);
assert.equal(boardDrc.total, 55);
assert.equal(boardDrc.items.length, 40);
const args = { primitiveId: 'chip', x: 30, y: 40, expected };
const move = (changes = {}) => movePcbComponent({ ...args, ...changes }, pcb);
await assert.rejects(movePcbComponent(args, sch));
await assert.rejects(move({ primitiveId: 'missing' }));
await assert.rejects(move({ layer: 1 }));
await assert.rejects(move({ x: Number.NaN }));
await assert.rejects(move({ expected: { ...expected, rotation: 0 } }));
await assert.rejects(move({ expected: { ...expected, layer: 1 } }));
await assert.rejects(move({ expected: { ...expected, uniqueId: 'other' } }));
state.locked = true;
await assert.rejects(move());
state.locked = false;
duplicate = true;
await assert.rejects(move());
duplicate = false;
mode = 'incomplete';
await assert.rejects(move());
mode = '';
(globalThis as any).eda = { ...host, pcb_Document: {} };
await assert.rejects(move());
(globalThis as any).eda = host;
assert.equal(writes, 0);
for (mode of ['wrong', 'changed', 'commitFailed', 'throw']) {
	await assert.rejects(move(), /已回滚并核实/);
	assert.deepEqual(state, initial);
}
assert.equal(rolledBack, 4);
assert.equal(commits, 0);
mode = '';
const result = await move();
assert.equal(result.after.x, 30);
assert.equal(result.drc.total, 55);
assert.equal(commits, 1);
await assert.rejects(move(), /预期不符/);
state = { ...initial };
mode = 'switched';
await assert.rejects(move(), /回滚未确认/);
assert.equal(rolledBack, 4);
assert.equal(commits, 1);
console.log('EDA live mock: nine scoped reads, multipart endpoints, native/fallback overlaps, global/page DRC, guarded XY, rollback and focus changes passed');
