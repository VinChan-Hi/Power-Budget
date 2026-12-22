import assert from 'node:assert/strict';
import { runOfficialRouting } from '../src/flow/official-routing';

const target = { projectId: 'project', documentUuid: 'page', documentType: 1 };
const args = { primitiveIds: ['a', 'b'], nets: [{ name: 'VIN', pins: ['a.1', 'b.1'] }] };
const run = (input: Record<string, any> = args) => runOfficialRouting(input, target);

function setup() {
	const page = { uuid: 'page', name: 'p1', parentSchematicUuid: 'sch' };
	const sch = { uuid: 'sch', name: 'PB_ROUTE_TEST_016', itemType: 'Schematic', parentProjectUuid: 'project', parentBoardName: '', page: [page] };
	const doc = { uuid: 'page', parentProjectUuid: 'project', documentType: 1 };
	const calls: any[] = [];
	const events: string[] = [];
	const wires: string[] = [];
	const x = (id: string, num: string) => (id === 'a' ? 0 : 300) + (num === '1' ? 0 : id === 'a' ? -60 : 60);
	function part(id: string, n: number) {
		return {
			getState_ComponentType: () => 'part', getState_PrimitiveId: () => id, getState_UniqueId: () => `gge${n}`, getState_Designator: () => `R${n}`,
			getAllPins: () => ['1', '2'].map(num => ({
				getState_PinNumber: () => num, getState_PinName: () => `pin${num}`, getState_NoConnected: () => false,
				getState_X: () => x(id, num), getState_Y: () => 0,
			})),
		};
	}
	const parts = [part('a', 1), part('b', 2)];
	const netlist = { projectId: 'project', components: Object.fromEntries(parts.map(p => [p.getState_UniqueId(), {
		props: { Designator: p.getState_Designator(), 'Unique ID': p.getState_UniqueId() },
		pinInfoMap: { 1: { number: '1', net: '' }, 2: { number: '2', net: '' } },
	}])) };
	const state = {
		page, sch, doc, parts, netlist, calls, events, wires,
		sync: { ok: true, timeout: false }, buses: [] as any[], drc: [] as any[],
		onRouting: (): any => {
			wires.push('VIN');
			for (const entry of Object.values(netlist.components))
				entry.pinInfoMap[1].net = 'VIN';
			return true;
		},
	};
	const host = {
		dmt_SelectControl: { getCurrentDocumentInfo: () => doc },
		dmt_Schematic: { getCurrentSchematicInfo: () => sch, getCurrentSchematicPageInfo: () => page },
		sch_PrimitiveComponent: { getAll: () => parts },
		sch_PrimitiveBus: { getAll: () => state.buses },
		sch_PrimitiveWire: { getAll: () => wires.map(net => ({ getState_Net: () => net })) },
		sch_Document: {
			waitForAllDocsConsistent: () => { events.push('sync'); return state.sync; },
			autoRouting: (props: any) => { events.push('route'); calls.push(props); return state.onRouting(); },
		},
		sch_Drc: { check: (...flags: boolean[]) => { assert.deepEqual(flags, [true, false, true]); events.push('drc'); return state.drc; } },
		sch_Netlist: { getNetlist: () => { events.push('netlist'); return JSON.stringify(netlist); } },
		sch_SourcePin: { getGeometry: ({ primitiveId: id }: any) => ({ ok: true, value: ['1', '2'].map(num => ({
			pinNumber: num, x: x(id, num), y: 0, side: (id === 'a') === (num === '1') ? 'right' : 'left',
			bodyBBox: { minX: id === 'a' ? -50 : 310, maxX: id === 'a' ? -10 : 350, minY: -10, maxY: 10 },
		})) }) },
	};
	(globalThis as any).eda = host;
	return { state, host };
}

const first = setup().state;
const result = await run({ ...args, uuids: [], netlist: {}, other: 'not forwarded' });
assert.equal(result.ok, true);
assert.deepEqual(first.events, ['sync', 'drc', 'netlist', 'route', 'sync', 'drc', 'netlist']);
const pinInfo = { pinInfoMap: { 1: { name: 'pin1', number: '1', net: 'VIN', props: { 'Pin Number': '1' } } } };
assert.deepEqual(first.calls, [{ uuids: ['a', 'b'], netlist: { component: { gge1: pinInfo, gge2: pinInfo } } }]);
assert.equal(result.before.wireCount, 0);
assert.equal(result.after.wireCount, 1);
assert.equal(result.before.netlist?.matched, 0);
assert.equal(result.after.netlist?.matched, 2);
assert.equal(result.after.drc?.available, true);
assert.deepEqual(result.baseline, { simulated: true, wireCount: 1, direct: 1, stubs: 0 });
await assert.rejects(run(), /已有导线/);
assert.equal(first.calls.length, 1);

for (const input of [
	{}, { nets: [] }, { primitiveIds: ['a', 'a'] }, { primitiveIds: ['a', 'b', 'c'] }, { primitiveIds: [] },
	...[['a.1', 'a.2'], ['a.1', 'c.2'], ['a.1', 'a.1'], ['a.1', 'b.7'], ['a.1', 'b.__proto__']].map(pins => ({ nets: [{ name: 'X', pins }] })),
	{ nets: [...args.nets, { name: 'vin', pins: ['a.2', 'b.2'] }] },
	{ nets: [...args.nets, { name: 'Y', pins: ['a.1', 'b.2'] }] },
]) {
	const { state } = setup();
	await assert.rejects(run(Object.keys(input).length ? { ...args, ...input } : {}));
	assert.deepEqual(state.calls, []);
}

const refused: Array<(s: ReturnType<typeof setup>['state'], host: any) => void> = [
	s => s.sch.name = 'Main', s => s.sch.parentBoardName = 'PCB1', s => s.sch.page.push(s.page),
	s => s.doc.documentType = 3, s => s.doc.uuid = 'other', s => s.doc.parentProjectUuid = 'other', s => s.page.parentSchematicUuid = 'other',
	s => s.sync.ok = false, s => s.sync.timeout = true, s => s.netlist.projectId = 'other', s => s.drc.push({ type: 'unknown' }),
	s => s.wires.push('MANUAL'), s => s.buses.push({}), s => s.parts.push(s.parts[0]), s => s.parts[1].getState_ComponentType = () => 'netflag',
	s => s.parts[1].getState_UniqueId = () => '', s => s.parts[1].getState_UniqueId = () => 'gge1',
	s => s.parts[1].getState_Designator = () => 'R1', s => s.netlist.components.gge1.props['Unique ID'] = 'other',
	s => s.netlist.components.gge1.pinInfoMap[2].net = 'OLD', s => s.netlist.components.gge1.pinInfoMap[1].number = '2',
	s => { const pins = s.parts[0].getAllPins(); pins[0].getState_NoConnected = () => true; s.parts[0].getAllPins = () => pins; },
	(_, h) => h.sch_Document.autoRouting = undefined, (_, h) => h.sch_Netlist.getNetlist = () => '',
	(s, h) => h.sch_SourcePin.getGeometry = () => { s.doc.uuid = 'other'; },
	(s, h) => h.sch_SourcePin.getGeometry = () => { s.wires.push('NEW'); },
	(s, h) => h.sch_SourcePin.getGeometry = () => { s.parts[1].getState_UniqueId = () => 'gge3'; },
];
for (const change of refused) {
	const { state, host } = setup();
	change(state, host);
	await assert.rejects(run(), undefined, String(change));
	assert.deepEqual(state.calls, []);
}

const failed: Array<(s: ReturnType<typeof setup>['state']) => any> = [
	s => s.netlist.components.gge1.pinInfoMap[1].net = '', s => s.netlist.components.gge2.pinInfoMap[2].net = 'VIN',
	s => s.wires.push('EXTRA'), s => s.wires.pop(), s => s.drc.push({ type: 'error', message: 'ERC' }),
	s => s.sync.timeout = true, s => s.doc.uuid = 'other', s => s.parts.pop(), () => false, () => ({ ok: false }),
	() => { throw new Error('partial write'); },
];
for (const change of failed) {
	const { state } = setup();
	const draw = state.onRouting;
	state.onRouting = () => { draw(); return change(state); };
	const partial = await run();
	assert.equal(partial.ok, false, String(change));
	assert.equal(partial.attempted, true);
	assert.equal(state.calls.length, 1);
	assert(partial.errors.length);
	if (partial.errors[0].includes('partial write'))
		assert.equal(partial.after.netlist?.matched, 2, 'read back even on exception');
}
const unavailable = setup();
Reflect.deleteProperty(unavailable.host, 'sch_SourcePin');
unavailable.state.drc.push({ type: 'warn', message: 'float' });
const noBaseline = await run();
assert.equal(noBaseline.ok, true);
assert.equal(noBaseline.baseline.simulated, false);
assert.equal(noBaseline.after.drc?.warnings, 1);
const concurrent = setup();
const pending = run();
await assert.rejects(run(), /进行中/);
assert.equal((await pending).ok, true);
assert.equal(concurrent.state.calls.length, 1);
console.log('official-routing-selftest passed');
