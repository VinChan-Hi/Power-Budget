import type { FlowGraph, FlowNode } from '../src/flow/types';
import assert from 'node:assert/strict';
import { listFlowSamples } from '../src/flow/samples';
import { buildPowerTreeIR } from '../src/flow/semantic';

const samples = listFlowSamples();
assert.equal(samples.length, 7);
function noGeometry(value: unknown) {
	assert.doesNotMatch(JSON.stringify(value), /"(?:x|y|width|height|svg|geometry|position|bbox|frames|primitiveIds?|pageUuid|importedAt|waypoints|viewBox)":/);
}

for (const { payload, id } of samples) {
	const g: FlowGraph = payload.graph;
	const before = JSON.stringify(g);
	const brief = buildPowerTreeIR(g);
	assert.equal(brief.format, 'power-tree-ir');
	assert.equal(brief.version, 1);
	assert.equal(brief.tasks.length, 0);
	assert.equal(brief.nodes.length, g.nodes.length, id);
	assert.equal(brief.edges.length, g.edges.length, id);
	assert.equal(brief.signals.length, g.edges.filter(e => e.layer === 'signal').length, id);
	const targets = g.nodes.filter(n => n.role === 'convert' || n.role === 'process').map(n => n.id);
	const ir = buildPowerTreeIR(g, targets);
	assert.equal(ir.tasks.length, targets.length, id);
	noGeometry(ir);
	assert.equal(JSON.stringify(g), before, 'projection must be read-only');
	for (const rail of ir.rails) {
		assert(![rail.sourceId, ...rail.sinkIds].some(key => g.nodes.some(n => n.id === key && ['negative', 'ground'].includes(n.role))));
		const output = ir.tasks.find(t => t.nodeId === rail.sourceId)?.ports.outputs.find(p => p.railId === rail.id);
		if (output)
			assert.equal(output.net, rail.net);
		for (const sink of rail.sinkIds)
			assert.equal(ir.tasks.find(t => t.nodeId === sink)?.ports.inputs.find(p => p.railId === rail.id)?.net, rail.net);
	}
	for (const signal of ir.signals) {
		assert.equal(signal.directWire, false);
		assert.match(signal.netPrefix, /^[A-Z][A-Z0-9_]*$/);
		assert(!signal.netPrefix.startsWith('PB_'), 'new signal prefixes must be short readable names');
		for (const t of ir.tasks.filter(t => [signal.from, signal.to].includes(t.nodeId)))
			assert(t.ports.signals.some(s => s.netPrefix === signal.netPrefix));
	}
	const moved = buildPowerTreeIR({
		nodes: g.nodes.map(n => ({ ...n, x: n.x + 123, y: n.y + 55 })).reverse(),
		edges: g.edges.map((e, i) => ({ ...e, id: `new-${i}` })).reverse(),
	});
	assert.deepEqual(moved.rails, ir.rails);
	assert.deepEqual(moved.signals.map(s => s.netPrefix).sort(), ir.signals.map(s => s.netPrefix).sort());
}

const sample2 = buildPowerTreeIR(samples[1].payload.graph, ['ldo33', 'ldo33', 'mcu'], {
	ldo33: { delivered: 0.8, required: 1.212, voltage: [3.3, 3.3], x: 12, primitiveId: 'hidden' },
});
noGeometry(sample2);
assert.equal(sample2.tasks.length, 2);
const ldo = sample2.tasks.find(t => t.nodeId === 'ldo33')!;
assert.equal(ldo.capacity.currentA, 0.8);
assert.equal(ldo.demand.downstreamW, 0.8);
assert.equal(ldo.demand.requiredInputW, 1.212);
assert.equal(ldo.peers.find(p => p.id === 'mcu')!.demand.maxW, 0.8);
assert.equal(ldo.peers.find(p => p.id === 'vin5')!.capacity.voltageV, 5);
assert.equal(ldo.ports.ground.net, null, 'do not invent a default ground');
assert.equal(ldo.node.power.outputRipple, undefined);
assert(ldo.assumptions.some(w => w.includes('1%')));
assert.equal(sample2.tasks.find(t => t.nodeId === 'mcu')!.ports.returns[0].to, 'neg');
const pmic = buildPowerTreeIR(samples[3].payload.graph, ['pmic']).tasks[0];
assert.equal(pmic.capacity.outputW, 6);
assert.equal(pmic.demand.maxW, 0.6);
assert(pmic.ports.outputs.every(p => p.net === null), 'unresolved PMIC outputs cannot be tied together');
const robot = buildPowerTreeIR(samples[5].payload.graph, ['filter12']);
assert.equal(robot.tasks[0].ports.inputs.length, 2);
assert(robot.tasks[0].ports.inputs.every(p => p.net === null));
assert(robot.tasks[0].unresolved.some(w => w.includes('多路输入')));
assert.equal(robot.tasks[0].ports.ground.net, 'DGND');

const node = (id: string, role: FlowNode['role'] = 'process'): FlowNode => ({ id, title: id, role, x: 100, y: 80 });
const graph: FlowGraph = {
	nodes: [
		{ ...node('主电源-1', 'positive'), binding: { vout: '+3v3' } },
		node('主电源_1', 'positive'),
		{
			...node('target'),
			coreComponent: 'A; B；C',
			supplierId: 'C10;;C30',
			power: { outputCurrent: 10, maxPower: 0.2, processLoad: true, outputEfficiency: 100, conductionResistanceEnabled: true },
			binding: {
				name: 'A',
				vin: '+3V3',
				primitiveId: 'hidden',
				circuit: {
					primitiveIds: ['hidden'],
					moduleParts: [{ id: 'reg', role: 'primary', name: 'A', supplierId: 'C10', primitiveId: 'hidden', libraryUuid: 'lib', designator: 'U42' }],
					moduleNets: [{ name: 'GND', pins: ['reg.2', 'cap.1'], kind: 'ground' }],
					moduleComplete: false,
				},
			},
			coreImports: [{ name: 'A', primitiveId: 'hidden', designator: 'U42', pageUuid: 'hidden' }],
		},
		node('other'),
		node('mux'),
		{ ...node('pgnd', 'ground'), title: 'PGND · 功率地' },
		{ ...node('dgnd', 'ground'), title: 'DGND · 数字地' },
	],
	edges: [
		{ from: '主电源-1', to: 'target' },
		{ from: '主电源-1', to: 'other' },
		{ from: '主电源-1', to: 'mux' },
		{ from: '主电源_1', to: 'mux' },
		{ from: 'target', to: 'other', layer: 'signal', direction: 'two-way', signal: { protocol: 'i2c', level: 3.3 } },
	],
};
const result = buildPowerTreeIR(graph, ['target', 'other', 'mux']);
noGeometry(result);
assert(!JSON.stringify(result).includes('hidden'));
assert.equal(result.rails.filter(r => !r.net).length, 2);
assert.equal(result.rails.find(r => r.net)?.net, '+3V3');
assert.deepEqual(result.rails.find(r => r.net)?.sinkIds, ['other', 'target']);
const task = result.tasks.find(t => t.nodeId === 'target')!;
assert.equal(task.parts[1].supplierId, undefined);
assert.equal(task.parts[2].supplierId, 'C30');
assert.deepEqual(task.ports.ground.candidates, ['DGND', 'PGND']);
assert.equal(task.ports.ground.net, null);
assert.equal(task.node.power.outputCurrent, undefined);
assert.equal(task.placed?.moduleParts?.[0].prefix, 'U');
assert.deepEqual(task.placed?.moduleNets?.[0].pins, ['reg.2', 'cap.1']);
assert.equal(task.placed?.moduleComplete, false);
assert.equal(task.ports.signals[0].signal?.level, 3.3);
assert(!task.peers.some(peer => peer.id === 'mux'));
const busNet = `${task.ports.signals[0].netPrefix}_SCL`;
graph.nodes[2].binding!.circuit!.moduleNets!.push({ name: busNet, pins: ['reg.3'], kind: 'signal' });
assert.deepEqual(buildPowerTreeIR(graph, ['other']).tasks[0].ports.signals[0].existingNets, [busNet]);
graph.nodes[2].binding!.gndNet = 'DGND';
assert.equal(buildPowerTreeIR(graph, ['target']).tasks[0].ports.ground.net, 'DGND');
graph.nodes[2].binding!.vin = 'VSYS';
assert.equal(buildPowerTreeIR(graph, ['target']).tasks[0].ports.inputs[0].net, null);
delete graph.nodes[0].binding!.vout;
assert.equal(buildPowerTreeIR(graph, ['other']).tasks[0].ports.inputs[0].net, 'VSYS');
graph.nodes[2].binding!.vin = 'DGND';
assert.equal(buildPowerTreeIR(graph, ['target']).tasks[0].ports.inputs[0].net, null);
delete graph.nodes[2].binding!.vin;
graph.edges[1].from = '主电源_1';
const safe = buildPowerTreeIR(graph).rails.filter(r => r.net);
	assert.equal(safe.length, 2);
	assert.notEqual(safe[0].net, safe[1].net);
	assert(safe.every(r => /^PWR(?:_\d+)?$/.test(r.net!)), 'short generated power names should be PWR/PWR_2');
graph.nodes[0].binding = { vout: 'VSYS' };
graph.nodes[1].binding = { vout: 'vsys' };
assert(buildPowerTreeIR(graph).rails.every(r => !r.net), 'independent drivers cannot share a net');
graph.edges[4].id = 'bus-1';
graph.edges.push({ ...graph.edges[4], id: 'bus-2' });
const buses = buildPowerTreeIR(graph).signals;
assert.equal(buses.length, 2);
assert.notEqual(buses[0].netPrefix, buses[1].netPrefix);
delete graph.edges[4].id;
delete graph.edges[5].id;
const ambiguous = buildPowerTreeIR(graph, ['other']);
assert(ambiguous.signals.every(s => !s.netPrefix));
assert(ambiguous.warnings.some(w => w.includes('信号接口无法消歧')));
assert(ambiguous.tasks[0].unresolved.some(w => w.includes('信号接口无法消歧')));
const battery: FlowGraph = {
	nodes: [
		{ ...node('jack', 'positive'), binding: { pairedNegativeId: 'neg', gndNet: 'BAT_NEG', pinOut: 'A1', pinGnd: 'B1' } },
		{ ...node('charger', 'convert'), binding: { gndNet: 'PGND', returnNet: 'bat_neg', designNotes: '保留输入分流检测' } },
		{ ...node('neg', 'negative'), binding: { portOnly: true } },
	],
	edges: [{ from: 'jack', to: 'charger' }, { from: 'charger', to: 'neg' }],
};
const charger = buildPowerTreeIR(battery, ['charger']).tasks[0];
assert.deepEqual(charger.ports.inputReturn, { peerId: 'jack', net: 'BAT_NEG' });
assert.deepEqual(charger.ports.returns, [{ from: 'charger', to: 'neg' }]);
assert.equal(charger.ports.ground.net, 'PGND');
assert.equal(charger.node.binding?.designNotes, '保留输入分流检测');
const negOnly = buildPowerTreeIR(battery, ['neg']);
assert.equal(negOnly.tasks.length, 1);
assert.equal(negOnly.tasks[0].nodeId, 'neg');
assert.equal(negOnly.tasks[0].node.pairedPositiveId, 'jack');
assert.equal(negOnly.tasks[0].node.binding?.portOnly, true);
assert.equal(negOnly.tasks[0].ports.ground.net, 'BAT_NEG');
assert.equal(negOnly.tasks[0].ports.inputReturn, null);
assert.equal(negOnly.tasks[0].parts.length, 0);
assert(!negOnly.tasks[0].unresolved.some(w => w.includes('选型')));
assert(!battery.nodes[2].binding?.gndNet, 'paired ground is projected, not duplicated on the secondary');
noGeometry(negOnly);
battery.nodes[1].binding!.returnNet = 'PGND';
const badReturn = buildPowerTreeIR(battery, ['charger']);
assert.equal(badReturn.tasks[0].ports.inputReturn, null);
assert(badReturn.tasks[0].unresolved.some(w => w.includes('输入回流')));
assert(badReturn.portIssues.length);
delete battery.nodes[1].binding!.returnNet;
assert.equal(buildPowerTreeIR(battery, ['charger']).tasks[0].ports.inputReturn, null, '预算回流不能推导实际回流网络');
const splitGround: FlowGraph = {
	nodes: [
		node('load'),
		{ ...node('pgnd-a', 'ground'), title: 'PGND · 功率地', x: 0, y: 0, width: 300, height: 200 },
		{ ...node('pgnd-b', 'ground'), title: 'PGND · 功率地 (2)', x: 500, y: 0, width: 300, height: 200 },
		{ ...node('gnd', 'ground'), title: 'GND · 数字地', x: 900, y: 0, width: 200, height: 200 },
	],
	edges: [],
};
assert.equal(buildPowerTreeIR(splitGround, ['load']).tasks[0].ports.ground.net, 'PGND', 'separate same-name PGND blocks resolve to the same ground net');
splitGround.nodes[2].x = 150;
assert.equal(buildPowerTreeIR(splitGround, ['load']).tasks[0].ports.ground.net, 'PGND', 'node on shared boundary of two PGND blocks still resolves to PGND');
assert.deepEqual(buildPowerTreeIR(splitGround, ['load']).tasks[0].ports.ground.candidates, ['PGND']);
console.log('semantic selftest ok: 7 samples, power/return, ground conflicts, multi-input, stable rails and signals, split same-name grounds, module summary');
