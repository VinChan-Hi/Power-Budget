import type { NodeCircuitPlan } from '../src/flow/node-circuit';
import type { FlowGraph } from '../src/flow/types';
import assert from 'node:assert/strict';
import { generateFromFlow } from '../src/flow/engine';
import { applyNodeCircuits } from '../src/flow/node-circuit';

const context = { projectId: 'project', projectName: 'Test', schematicName: 'S', schematicUuid: 's', pageName: 'P', pageUuid: 'p' };
const graph: FlowGraph = { nodes: ['reg', 'reg2'].map(id => ({ id, title: id, role: 'convert', x: 0, y: 0 })), edges: [] };
const primary = { name: 'LDO', id: 'core', role: 'primary' as const, supplierId: 'C123' };
const cap = { name: 'CAP', id: 'cin', role: 'support' as const, supplierId: 'C456', prefix: 'C' };
const core: NodeCircuitPlan = { nodeId: 'reg', parts: [primary] };
const full: NodeCircuitPlan = { nodeId: 'reg', parts: [primary, cap], nets: [
	{ name: 'FB', kind: 'local', pins: ['core.1', 'cin.1'] },
	{ name: 'gnd', kind: 'ground', pins: ['core.2', 'cin.2'] },
] };
const body = { minX: -10, maxX: 10, minY: -10, maxY: 10 };
const pins = [{ pinNumber: '1', x: -20, y: 0, side: 'left' }, { pinNumber: '2', x: 0, y: -20, side: 'bottom' }];
const parts: any[] = [];
const wires: any[] = [];
const frames: any[] = [];
let failWire = 1;
let settled = true;
const ok = (value: any) => ({ ok: true, value });
const item = (data: any) => ({ ...data, getState_PrimitiveId: () => data.primitiveId, getState_ComponentType: () => 'part',
	getState_Designator: () => data.designator, getState_OtherProperty: () => data.properties, getState_Net: () => data.net, getState_Line: () => data.line });
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project', data: [{ itemType: 'Schematic', uuid: 's', name: 'S', page: [{ uuid: 'p', name: 'P' }] }] }) },
	dmt_Schematic: { getCurrentSchematicPageInfo: () => ({ uuid: 'p', titleBlockData: { Width: 1600, Height: 1100 } }) },
	lib_Device: { search: (id: string) => [primary, cap].filter(p => p.supplierId === id).map(p => ({ ...p, libraryUuid: 'lib', symbol: { uuid: 'sym', libraryUuid: 'lib' } })) },
	lib_Symbol: { getGeometry: () => ({ bodyBBox: body, fullBBox: { ...body, minX: -20, minY: -20 }, pins, textAnchors: [] }) },
	sch_PrimitiveComponent: { getAll: () => parts },
	sch_PrimitiveRectangle: { getAll: () => frames },
	sch_PrimitiveWire: { getAll: () => wires },
	sch_Primitive: {
		getPrimitivesBBox: ([id]: string[]) => {
			const p = [...parts, ...frames].find(p => p.primitiveId === id);
			return p.width ? { minX: p.x, minY: p.y, maxX: p.x + p.width, maxY: p.y + p.height }
				: { minX: p.x - 20, minY: p.y - 20, maxX: p.x + 10, maxY: p.y + 10 };
		},
	},
	sch_SourcePrimitiveComponent: {
		add: (p: any) => {
			const placed = item({ ...p, primitiveId: `part-${parts.length}` });
			parts.push(placed);
			return ok(placed);
		},
		get: (p: any) => ok(parts.find(part => part.primitiveId === p.primitiveId)),
	},
	sch_SourcePin: { getGeometry: ({ primitiveId }: any) => {
		const p = parts.find(part => part.primitiveId === primitiveId);
		return ok(pins.map(pin => ({ ...pin, x: p.x + pin.x, y: p.y + pin.y,
			bodyBBox: { minX: p.x - 10, minY: p.y - 10, maxX: p.x + 10, maxY: p.y + 10 } })));
	} },
	sch_SourcePrimitiveWire: { add: (w: any) => {
		if (wires.length === failWire)
			return { ok: false, error: { message: 'wire failed' } };
		const wire = item({ ...w, primitiveId: `wire-${wires.length}` });
		wires.push(wire);
		return ok(wire);
	} },
	sch_SourcePrimitiveRectangle: { add: (r: any) => {
		const frame = item({ ...r, primitiveId: `frame-${frames.length}` });
		frames.push(frame);
		return ok(frame.primitiveId);
	} },
	sch_SourceDocument: { waitForPersistReady: () => settled ? ok({ notApplicable: true }) : { ok: false, error: { code: 'PERSIST_TIMEOUT' } } },
	sch_Document: { waitForAllDocsConsistent: () => ({ ok: true }) },
};
const run = (plan: NodeCircuitPlan, phase: 'cores' | 'circuit' = 'circuit') => applyNodeCircuits(graph, [plan], context, phase);
await assert.rejects(applyNodeCircuits(graph, [full, { ...full, nodeId: 'reg2', nets: [{ name: 'X', pins: ['core.3', 'cin.2'] }] }], context, 'circuit'), /core.3/);
await assert.rejects(run({ ...full, parts: [primary, { ...cap, supplierId: 'C999' }] }), /C999/);
assert.equal(parts.length + wires.length + frames.length, 0, 'full preflight before writes');
const a = (await run(core, 'cores')).modules[0];
assert(a.complete && a.parts.length === 1 && !a.circuit.moduleComplete && a.circuit.bbox);
assert(a.circuit.bbox.maxX < 1600 && a.circuit.bbox.maxY < 1100, 'prefer the title-block safe area');
assert.equal(frames.length, 0, 'cores reserve expandable virtual space');
assert.equal(parts[0].properties.PowerBudgetNodeId, 'reg');
graph.nodes[0].binding = { primitiveId: a.parts[0].primitiveId, circuit: a.circuit };
const b = await run(full);
assert.match(b.warnings.join(), /wire failed/);
const partial = b.modules[0];
assert.equal(partial.complete, false);
assert.equal(partial.circuit.moduleNets?.[0].pins.length, 1);
assert.equal(partial.parts.length, 2);
assert.equal(partial.circuit.primitiveIds.length, 4);
assert(!parts[1].properties.PowerBudgetNodeId && parts[1].properties.PowerBudgetPartId === 'cin');
assert.equal(partial.circuit.frames?.[0].y, frames[0].y + frames[0].height);
assert.equal(partial.circuit.frames?.[0].x, frames[0].x);
graph.nodes[0].binding.circuit = partial.circuit;
failWire = -1;
const c = (await run(full)).modules[0];
assert(c.complete && c.circuit.moduleComplete);
assert.match(wires[0].net, /^PBLOCAL_.*_FB$/);
assert.equal(wires[0].net, wires[1].net);
assert.equal(wires[2].net, 'GND');
assert(wires[2].line[0][1] > wires[2].line[1][1]);
assert.equal(c.circuit.primitiveIds.length, 7);
graph.nodes[0].binding.circuit = c.circuit;
const repeated = await run(full);
assert.equal(repeated.modules[0].complete, true);
assert.deepEqual([parts.length, wires.length, frames.length], [2, 4, 1]);
const oldAction = await generateFromFlow({ nodes: [{ ...graph.nodes[0], binding: { ...graph.nodes[0].binding, name: 'LDO', libraryUuid: 'lib' } }], edges: [] }, context);
assert.equal(oldAction.created.length, 0);
assert.match(oldAction.skipped[0].reason, /补绘电路/);
assert.equal(parts.length, 2);
settled = false;
const delayed = await run(full);
assert(!delayed.modules[0].complete && delayed.warnings.join().includes('PERSIST_TIMEOUT'));
settled = true;
const other = (await run({ ...full, nodeId: 'reg2' })).modules[0];
assert(other.complete && other.circuit.moduleComplete);
assert.notEqual(other.circuit.moduleNets?.[0].name, c.circuit.moduleNets?.[0].name, 'local nets are not shared');
assert.equal(other.circuit.moduleNets?.[1].name, 'GND');
assert.notEqual(other.parts[0].designator, c.parts[0].designator);
assert(frames[0].x + frames[0].width < frames[1].x || frames[1].y + frames[1].height < frames[0].y);
await assert.rejects(run({ ...full, nets: [{ name: 'A', kind: 'ground', pins: ['core.1', 'core.1'] }] }), /重复分配/);
graph.nodes[0].binding.circuit = { primitiveIds: ['manual-1', 'manual-2'] };
await assert.rejects(run(full), /手工/);
// Full sheet + existing obstacles beyond the paper. Both new modules must remain independently editable.
frames.push(item({ primitiveId: 'busy', x: 0, y: 0, width: 1600, height: 1100 }), item({ primitiveId: 'outside', x: 1610, y: 0, width: 600, height: 1100 }));
wires.push(item({ primitiveId: 'outsideWire', line: [[2300, 0], [2300, 1200]], net: 'VBAT' }));
const extra: FlowGraph = { nodes: ['boost', 'ctrl'].map(id => ({ id, title: id, role: 'convert', x: 0, y: 0 })), edges: [] };
const overflow = await applyNodeCircuits(extra, extra.nodes.map(n => ({ ...core, nodeId: n.id })), context, 'cores');
assert.equal(overflow.modules.length, 2);
assert.equal(overflow.warnings.filter(w => w.includes('图框外')).length, 2);
const [left, right] = overflow.modules.map(m => m.circuit.bbox!);
assert(left.minX > 2300 && right.minX > 2300);
assert(left.maxX < right.minX || right.maxY < left.minY || left.maxY < right.minY);
for (const [index, m] of overflow.modules.entries())
	extra.nodes[index].binding = { primitiveId: m.parts[0].primitiveId, circuit: m.circuit };
const supplement = () => applyNodeCircuits(extra, [{ ...full, nodeId: 'boost' }], context, 'circuit');
const drawn = (await supplement()).modules[0];
assert(drawn.complete && drawn.circuit.frames?.[0].x! > 2300);
extra.nodes[0].binding!.circuit = drawn.circuit;
const counts = [parts.length, wires.length, frames.length];
assert((await supplement()).modules[0].complete);
assert.deepEqual([parts.length, wires.length, frames.length], counts);
console.log('Overflow: full page, outside obstacles, multi-node, supplemental drawing and frame reuse passed');
console.log('Node circuit: preflight, cores, frame, partial failure, retry, idempotency, barriers and manual binding checks passed');
