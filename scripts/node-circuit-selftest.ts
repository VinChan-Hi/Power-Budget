import type { NodeCircuitPlan } from '../src/flow/node-circuit';
import type { FlowGraph } from '../src/flow/types';
import assert from 'node:assert/strict';
import { validateDesignPlan } from '../src/flow/design-plan';
import { reviewDrawing } from '../src/flow/drawing-review';
import { generateFromFlow } from '../src/flow/engine';
import { applyNodeCircuits, previewNodeCircuits } from '../src/flow/node-circuit';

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
const labels: any[] = [];
const flags: any[] = [];
let failWire = 1;
let settled = true;
let librarySummaryMissing = false;
const ok = (value: any) => ({ ok: true, value });
const item = (data: any) => ({ ...data, getState_PrimitiveId: () => data.primitiveId, getState_ComponentType: () => 'part',
	getState_Designator: () => data.designator, getState_OtherProperty: () => data.properties, getState_Net: () => data.net, getState_Line: () => data.line });
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project', data: [{ itemType: 'Schematic', uuid: 's', name: 'S', page: [{ uuid: 'p', name: 'P' }] }] }) },
	dmt_Schematic: { getCurrentSchematicPageInfo: () => ({ uuid: 'p', titleBlockData: { Width: 1600, Height: 1100 } }) },
	lib_Device: {
		search: (id: string) => [primary, cap].filter(p => p.supplierId === id && !(librarySummaryMissing && p === primary)).map(p => ({ ...p, uuid: p.id, libraryUuid: 'lib', ...(librarySummaryMissing ? {} : { symbol: { uuid: 'sym', libraryUuid: 'lib' } }) })),
		get: (uuid: string, libraryUuid: string) => ({ uuid, libraryUuid, association: { symbol: { uuid: 'sym', libraryUuid: 'lib' } } }),
	},
	lib_Symbol: { getGeometry: () => ({ bodyBBox: body, fullBBox: { ...body, minX: -20, minY: -20 }, pins, textAnchors: [] }) },
	sch_PrimitiveComponent: { getAll: () => [...parts, ...flags] },
	sch_PrimitiveRectangle: { getAll: () => frames },
	sch_PrimitiveWire: { getAll: () => wires },
	sch_Primitive: {
		getPrimitivesBBox: ([id]: string[]) => {
			const p = [...parts, ...frames, ...labels, ...flags].find(p => p.primitiveId === id);
			if (p.text)
				return { minX: p.x, minY: p.y - 16, maxX: p.x + String(p.text).length * 16, maxY: p.y + 4 };
			if (p.net)
				return { minX: p.x - 10, minY: p.y - 10, maxX: p.x + 10, maxY: p.y + 10 };
			return p.width ? { minX: p.x, minY: p.y, maxX: p.x + p.width, maxY: p.y + p.height }
				: { minX: p.x - 20, minY: p.y - 20, maxX: p.x + 10, maxY: p.y + 10 };
		},
	},
	sch_PrimitiveText: {
		getAll: () => labels,
		modify: () => true,
	},
	sch_SourcePrimitiveComponent: {
		add: (p: any) => {
			const placed = item({ ...p, primitiveId: `part-${parts.length}` });
			parts.push(placed);
			return ok(placed);
		},
		get: (p: any) => ok(parts.find(part => part.primitiveId === p.primitiveId)),
		addNetFlag: (f: any) => {
			const flag = item({ ...f, primitiveId: `flag-${flags.length}` });
			flag.getState_ComponentType = () => 'netflag';
			flags.push(flag);
			// 模拟 EDA 连通性：无 net 的符号短线在挂上网络符号后取得同名网络。
			for (const wire of wires) {
				if (!wire.net && Array.isArray(wire.line) && wire.line.some((p: number[]) => p[0] === f.x && p[1] === f.y)) {
					wire.net = f.net;
					wire.getState_Net = () => f.net;
				}
			}
			return ok(flag);
		},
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
	sch_SourcePrimitiveRectangle: {
		add: (r: any) => {
			const frame = item({ ...r, primitiveId: `frame-${frames.length}` });
			frames.push(frame);
			return ok(frame.primitiveId);
		},
		remove: (r: any) => {
			const index = frames.findIndex(frame => frame.primitiveId === r.primitiveId);
			if (index >= 0)
				frames.splice(index, 1);
			return ok(true);
		},
	},
	sch_SourcePrimitiveText: {
		add: (r: any) => {
			const id = `label-${labels.length}`;
			const label = { ...r, primitiveId: id, getState_PrimitiveId: () => id, getState_Text: () => r.text };
			labels.push(label);
			return ok(id);
		},
		remove: (r: any) => {
			const index = labels.findIndex(label => label.primitiveId === r.primitiveId);
			if (index >= 0)
				labels.splice(index, 1);
			return ok(true);
		},
	},
	sch_SourceDocument: { waitForPersistReady: () => settled ? ok({ notApplicable: true }) : { ok: false, error: { code: 'PERSIST_TIMEOUT' } } },
	sch_Document: { waitForAllDocsConsistent: () => ({ ok: true }) },
};
const run = (plan: NodeCircuitPlan, phase: 'cores' | 'circuit' = 'circuit') => applyNodeCircuits(graph, [plan], context, phase);
await assert.rejects(applyNodeCircuits(graph, [full, { ...full, nodeId: 'reg2', nets: [{ name: 'X', pins: ['core.3', 'cin.2'] }] }], context, 'circuit'), /core.3/);
await assert.rejects(run({ ...full, parts: [primary, { ...cap, supplierId: 'C999' }] }), /C999/);
await assert.rejects(run({ ...full, template: 'flyback' as any }), /布局模板/);
assert.equal(parts.length + wires.length + frames.length, 0, 'full preflight before writes');
const a = (await run(core, 'cores')).modules[0];
assert(a.complete && a.parts.length === 1 && !a.circuit.moduleComplete && a.circuit.bbox);
assert.equal(a.circuit.layoutTemplate, 'ldo');
assert.equal(a.circuit.drawingReview?.status, 'unknown');
assert.deepEqual(a.circuit.expectedNets, []);
assert.deepEqual(a.circuit.routing, { direct: 0, stubs: 0, reused: 0 });
// 主件居中于预留框；锚点吸附到 5 单位栅格后，允许半格以内的偏差。
assert(Math.abs(parts[0].x - 5 - (a.circuit.bbox.minX + a.circuit.bbox.maxX) / 2) <= 2.5, 'core centered within half a grid');
assert(a.circuit.bbox.maxX < 1600 && a.circuit.bbox.maxY < 1100, 'prefer the title-block safe area');
assert.equal(frames.length, 0, 'cores reserve expandable virtual space');
assert.equal(parts[0].properties.PowerBudgetNodeId, 'reg');
graph.nodes[0].binding = { primitiveId: a.parts[0].primitiveId, circuit: a.circuit };
librarySummaryMissing = true; // U3 不依赖库搜索，新增电容从详情补齐符号
const b = await run({ ...full, parts: [{ ...primary, name: '主件显示别名' }, { ...cap, name: '电容显示别名' }] });
librarySummaryMissing = false;
assert.match(b.warnings.join(), /wire failed/);
const partial = b.modules[0];
assert.equal(partial.complete, false);
assert.equal(partial.circuit.drawingReview?.status, 'unknown');
assert.deepEqual(partial.circuit.moduleNets?.[0].pins, ['core.1', 'cin.1']);
assert.equal(partial.circuit.moduleNets?.length, 1);
assert.deepEqual(partial.circuit.expectedNets, [
	{ name: wires[0].net, kind: 'local', pins: ['core.1', 'cin.1'] },
	{ name: 'GND', kind: 'ground', pins: ['core.2', 'cin.2'] },
]);
assert.deepEqual(partial.circuit.expectedParts, [primary, cap].map(({ id, name, supplierId }) => ({ id, name, supplierId })));
assert.deepEqual(partial.circuit.routing, { direct: 1, stubs: 0, reused: 0 });
assert(parts[1].x < parts[0].x, 'input capacitor left of core');
assert.equal(partial.parts.length, 2);
assert.deepEqual(partial.parts.map(p => p.name), ['LDO', 'CAP']);
assert.equal(partial.circuit.primitiveIds.length, 5);
assert(!parts[1].properties.PowerBudgetNodeId && parts[1].properties.PowerBudgetPartId === 'cin');
{
	const reserveBox = a.circuit.bbox!;
	const circuitBox = partial.circuit.bbox!;
	assert(circuitBox.maxX - circuitBox.minX < reserveBox.maxX - reserveBox.minX,
		'circuit frame must tighten instead of reusing the cores virtual reserve frame');
	assert(circuitBox.maxX - circuitBox.minX <= 300 && circuitBox.maxY - circuitBox.minY <= 140,
		`circuit frame stays compact after cores: ${JSON.stringify(circuitBox)}`);
}
assert.equal(partial.circuit.frames?.[0].y, frames[0].y + frames[0].height);
assert.equal(partial.circuit.frames?.[0].x, frames[0].x);
graph.nodes[0].binding.circuit = partial.circuit;
failWire = -1;
const c = (await run(full)).modules[0];
assert(c.complete && c.circuit.moduleComplete);
assert.equal(wires[0].net, 'REG_FB');
assert.equal(wires[1].net, 'GND');
assert(wires[1].line[0][1] > wires[1].line[1][1]);
assert.equal(c.circuit.primitiveIds.length, 9);
assert.deepEqual(c.circuit.routing, { direct: 0, stubs: 2, reused: 2 });
assert.equal(flags.length, 2);
assert.deepEqual(flags.map(f => [f.type, f.net]), [['Ground', 'GND'], ['Ground', 'GND']]);
assert.deepEqual(c.circuit.moduleNets, c.circuit.expectedNets);
graph.nodes[0].binding.circuit = c.circuit;
const repeated = await run(full);
assert.equal(repeated.modules[0].complete, true);
assert.equal(repeated.modules[0].circuit.drawingReview?.status, 'unknown');
assert.match(repeated.modules[0].circuit.drawingReview!.issues.join(), /旧线/);
assert.deepEqual([parts.length, wires.length, frames.length], [2, 3, 1]);
assert.deepEqual(repeated.modules[0].circuit.routing, { direct: 0, stubs: 0, reused: 4 });
const [px, py] = wires[0].line[0];
wires.push(item({ primitiveId: 'handWire', line: [[px, py], [px, py + 20]], net: wires[0].net }));
await assert.rejects(run(full), /局部网冲突|手工/);
wires.pop();
const [gx, gy] = wires[1].line[0];
wires.push(item({ primitiveId: 'manualGnd', line: [[gx - 5, gy], [gx + 5, gy]], net: 'GND' }));
await assert.rejects(run(full), /手工/);
wires.pop();
const oldAction = await generateFromFlow({ nodes: [{ ...graph.nodes[0], binding: { ...graph.nodes[0].binding, name: 'LDO', libraryUuid: 'lib' } }], edges: [] }, context);
assert.equal(oldAction.created.length, 0);
assert.match(oldAction.skipped[0].reason, /补绘电路/);
assert.equal(parts.length, 2);
settled = false;
const delayed = await run(full);
assert(!delayed.modules[0].complete && delayed.warnings.join().includes('PERSIST_TIMEOUT'));
assert.equal(delayed.modules[0].circuit.drawingReview?.status, 'unknown');
assert.match(delayed.modules[0].circuit.drawingReview!.issues.join(), /同步/);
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
assert.equal(drawn.circuit.drawingReview?.status, 'warning');
assert.match(drawn.circuit.drawingReview!.issues.join(), /图框外/);
extra.nodes[0].binding!.circuit = drawn.circuit;
const counts = [parts.length, wires.length, frames.length];
assert((await supplement()).modules[0].complete);
assert.deepEqual([parts.length, wires.length, frames.length], counts);

// Legacy virtual frame at the bottom right: 1.3.0 re-frames compactly around the fixed primary
// instead of carrying the old 520×340 reserve into the drawing, while still avoiding the title block.
parts.length = wires.length = frames.length = flags.length = 0;
const edge: FlowGraph = { nodes: [{ id: 'edge', title: 'MCU', x: 0, y: 0, role: 'process' }], edges: [] };
const edgeCore = (await applyNodeCircuits(edge, [{ ...core, nodeId: 'edge' }], context, 'cores')).modules[0];
const oldBox = { minX: 1008, maxX: 1528, minY: 303, maxY: 643 };
edge.nodes[0].binding = { primitiveId: edgeCore.parts[0].primitiveId, circuit: { ...edgeCore.circuit, bbox: oldBox, layoutTemplate: undefined } };
parts[0] = item({ ...parts[0], x: 1500, y: 333 });
const edgePlan: NodeCircuitPlan = { ...full, nodeId: 'edge', template: 'mcu', nets: [{ name: 'GND', kind: 'ground', pins: ['core.2'] }] };
const supplementEdge = () => applyNodeCircuits(edge, [edgePlan], context, 'circuit');
const edgeResult = (await supplementEdge()).modules[0];
assert(edgeResult.complete);
assert.equal(edgeResult.circuit.layoutTemplate, 'mcu');
assert.equal(edgeResult.circuit.drawingReview?.status, 'unknown');
assert.match(edgeResult.circuit.drawingReview!.issues.join(), /仅核对器件布局/);
assert.deepEqual(edgeResult.circuit.bbox, { minX: 1228, minY: 305, maxX: 1528, maxY: 445 });
assert(edgeResult.circuit.bbox!.minY > 303 && edgeResult.circuit.bbox!.maxX <= 1560, 'compact frame avoids the title block');
assert.deepEqual(edgeResult.circuit.routing, { direct: 0, stubs: 1, reused: 0 });
assert.deepEqual(wires[0].line, [[1500, 313], [1500, 308]]);
assert.equal(flags.length, 1);
assert.deepEqual([flags[0].type, flags[0].net], ['Ground', 'GND']);
assert.deepEqual([parts[0].x, parts[0].y], [1500, 333]);
edge.nodes[0].binding.circuit = edgeResult.circuit;
assert((await supplementEdge()).modules[0].complete);
assert.deepEqual([parts.length, wires.length, frames.length], [2, 1, 1]);

// 绑定里的模块框被用户删除时自动重新定框并绘制，不再因“框已删除”中止。
parts.length = wires.length = frames.length = labels.length = flags.length = 0;
const missingGraph: FlowGraph = { nodes: [{ id: 'missing', title: '缺框', role: 'process', x: 0, y: 0 }], edges: [] };
const missingCore = (await applyNodeCircuits(missingGraph, [{ ...core, nodeId: 'missing' }], context, 'cores')).modules[0];
missingGraph.nodes[0].binding = {
	primitiveId: missingCore.parts[0].primitiveId,
	circuit: { ...missingCore.circuit, frames: [{ primitiveId: 'deleted-frame', x: 100, y: 100, width: 220, height: 140 }], frameLabels: [] },
};
const missingResult = (await applyNodeCircuits(missingGraph, [{ nodeId: 'missing', parts: [primary], nets: [{ name: 'GND', kind: 'ground', pins: ['core.2'] }] }], context, 'circuit')).modules[0];
assert(missingResult.complete, 'a deleted module frame should be re-created instead of blocking drawing');
assert.equal(frames.length, 1);
assert.notEqual(frames[0].primitiveId, 'deleted-frame');
assert.equal(flags.length, 1);

// 紧框 + 引脚略超出预期外框：原预检会以“引出线越界”中止；现在先绘制并保留实际端点。
{
	parts.length = wires.length = frames.length = labels.length = flags.length = 0;
	const edaSoft = (globalThis as any).eda;
	const originalSoftGeometry = edaSoft.lib_Symbol.getGeometry;
	const originalPinY = pins[1].y;
	pins[1].y = -20.9;
	edaSoft.lib_Symbol.getGeometry = () => ({
		bodyBBox: body,
		fullBBox: { ...body, minX: -20, minY: -20 },
		pins: [{ pinNumber: '1', x: -20, y: 0, side: 'left' }, { pinNumber: '2', x: 0, y: -20.9, side: 'bottom' }],
		textAnchors: [],
	});
	const tightGraph: FlowGraph = { nodes: [{ id: 'tight', title: '紧框', role: 'process', x: 0, y: 0 }], edges: [] };
	const tightCore = (await applyNodeCircuits(tightGraph, [{ ...core, nodeId: 'tight' }], context, 'cores')).modules[0];
	parts[0] = item({ ...parts[0], x: 900, y: 450 });
	const tightFrameBox = { minX: 800, maxX: 1200, minY: 424, maxY: 560 };
	frames.push(item({ primitiveId: 'tight-frame', ...tightFrameBox, x: 800, y: 424, width: 400, height: 136 }));
	labels.push(item({ primitiveId: 'tight-label', text: '紧框 · 处理', x: 808, y: 540 }));
	tightGraph.nodes[0].binding = {
		primitiveId: tightCore.parts[0].primitiveId,
		circuit: {
			...tightCore.circuit,
			bbox: tightFrameBox,
			frames: [{ primitiveId: 'tight-frame', x: tightFrameBox.minX, y: tightFrameBox.minY, width: 400, height: 136 }],
			frameLabels: [{ primitiveId: 'tight-label', text: '紧框 · 处理' }],
		},
	};
	const tightResult = (await applyNodeCircuits(tightGraph, [{ nodeId: 'tight', parts: [primary], nets: [{ name: 'GND', kind: 'ground', pins: ['core.2'] }] }], context, 'circuit')).modules[0];
	assert(tightResult.complete, 'a tight frame and pin near its edge should still draw');
	assert.deepEqual(wires.map(w => w.line), [[[900, 429.1], [900, 424.1]]]);
	assert.equal(flags.length, 1);
	assert.deepEqual([flags[0].type, flags[0].net], ['Ground', 'GND']);
	edaSoft.lib_Symbol.getGeometry = originalSoftGeometry;
	pins[1].y = originalPinY;
}

// 邻件挡住较长引出线时自动缩短到仍可落线的长度，而不是以“受阻”中止。
{
	parts.length = wires.length = frames.length = labels.length = flags.length = 0;
	const collideGraph: FlowGraph = { nodes: [{ id: 'collide', title: '邻件', role: 'convert', x: 0, y: 0 }], edges: [] };
	const collidePlan: NodeCircuitPlan = {
		nodeId: 'collide',
		parts: [primary, cap],
		nets: [
			{ name: 'FB', kind: 'local', pins: ['core.1', 'cin.1'] },
			{ name: 'GND', kind: 'ground', pins: ['core.2', 'cin.2'] },
		],
	};
	const first = (await applyNodeCircuits(collideGraph, [collidePlan], context, 'circuit')).modules[0];
	assert(first.complete);
	collideGraph.nodes[0].binding = { primitiveId: first.parts.find(p => p.id === 'core')?.primitiveId, circuit: first.circuit };
	const coreEl = parts.find(p => first.parts.find(q => q.id === 'core')?.primitiveId === p.primitiveId)!;
	const capEl = parts.find(p => first.parts.find(q => q.id === 'cin')?.primitiveId === p.primitiveId)!;
	// 把已有电容移到主件左侧距引脚 35 的路径上：35 长引出线会撞到它，20 长不会。
	const movedCap = { ...capEl, x: coreEl.x - 55 };
	parts.splice(parts.indexOf(capEl), 1, movedCap);
	// 清掉上一轮导线/符号，模拟用户删除旧线后重试；保留器件与模块框。
	wires.length = 0;
	flags.length = 0;
	const second = (await applyNodeCircuits(collideGraph, [collidePlan], context, 'circuit')).modules[0];
	assert(second.complete, 'a blocked longer stub should shorten and keep drawing');
	const corePin = [coreEl.x - 20, coreEl.y];
	const fbWire = wires.find(w => Array.isArray(w.line?.[0]) && Math.abs(w.line[0][0] - corePin[0]) < 0.01 && Math.abs(w.line[0][1] - corePin[1]) < 0.01);
	assert(fbWire, 'core.1 should have a newly drawn routed wire');
	assert(Math.abs(fbWire.line[1][0] - (corePin[0] - 20)) < 0.01, `blocked 35 stub should shorten to 20: ${JSON.stringify(fbWire.line)}`);
	assert.equal(flags.length, 2, 'ground pins still get their net flags');
}

// Also test a page readback with the trunk and branch grouped as independent segments.
parts.length = wires.length = frames.length = flags.length = 0;
const multi: FlowGraph = { nodes: [{ id: 'three', title: 'LDO', role: 'convert', x: 0, y: 0 }], edges: [] };
const multiPlan: NodeCircuitPlan = {
	nodeId: 'three', parts: [primary, cap, { ...cap, id: 'cout' }],
	nets: [{ name: 'FB', kind: 'local', pins: ['core.1', 'cin.1', 'cout.1'] }],
};
const runMulti = () => applyNodeCircuits(multi, [multiPlan], context, 'circuit');
const multiResult = (await runMulti()).modules[0];
assert(multiResult.complete);
assert.deepEqual(multiResult.circuit.routing, { direct: 2, stubs: 0, reused: 0 });
assert.deepEqual(multiResult.circuit.moduleNets, multiResult.circuit.expectedNets);
assert.equal(wires.length, 2);
assert(wires[0].line.slice(1, -1).some(([x, y]: number[]) => x === wires[1].line.at(-1)[0] && y === wires[1].line.at(-1)[1]));
multi.nodes[0].binding = { primitiveId: multiResult.parts[0].primitiveId, circuit: multiResult.circuit };
const segments = wires.flatMap(w => w.line.slice(1).map((p: number[], i: number) => [...w.line[i], ...p]));
wires.splice(0, 2, item({ ...wires[0], line: segments }));
const multiRepeat = (await runMulti()).modules[0];
assert.deepEqual(multiRepeat.circuit.routing, { direct: 0, stubs: 0, reused: 3 });
assert.equal(multiRepeat.circuit.primitiveIds.length, 6, 'three parts, one frame, one caption, one wire group');
assert.deepEqual([parts.length, wires.length, frames.length], [3, 1, 1]);

// A shared connector belongs to the positive node. No placement, even in a cores batch, until both numbers exist exactly once.
parts.length = wires.length = frames.length = flags.length = 0;
const source = { pairedNegativeId: 'minus', gndNet: 'BAT_NEG', vout: 'BAT_POS', pinOut: '1', pinGnd: '2' };
const battery: FlowGraph = { nodes: [
	{ id: 'plus', role: 'positive', title: '电池正极', x: 0, y: 0, binding: source },
	{ id: 'minus', role: 'negative', title: '电池负极', x: 0, y: 0, binding: { portOnly: true } },
	{ id: 'filter', role: 'process', title: '输入防反接', x: 0, y: 0, binding: { gndNet: 'PGND', returnNet: 'BAT_NEG', vin: 'BAT_POS' } },
], edges: [{ from: 'plus', to: 'filter' }] };
const connector: NodeCircuitPlan = { nodeId: 'plus', parts: [{ ...primary, prefix: 'J' }] };
const runConnector = () => applyNodeCircuits(battery, [connector], context, 'cores');
source.pinGnd = '3';
await assert.rejects(applyNodeCircuits(battery, [{ ...core, nodeId: 'filter' }, connector], context, 'cores'), /core.3.*实际引脚/);
source.pinGnd = '1';
await assert.rejects(runConnector(), /不同/);
source.pinGnd = ' 2 ';
pins.push({ ...pins[1] });
await assert.rejects(runConnector(), /core.2.*实际引脚/);
pins.pop();
await assert.rejects(applyNodeCircuits(battery, [{ ...core, nodeId: 'minus' }], context, 'cores'), /不单独放件/);
assert.deepEqual([parts.length, frames.length, wires.length], [0, 0, 0]);
const placed = (await runConnector()).modules[0];
battery.nodes[0].binding = { ...source, primitiveId: placed.parts[0].primitiveId, circuit: placed.circuit };
const pair: NodeCircuitPlan = { ...connector, nets: [
	{ name: 'BAT_POS', kind: 'power', pins: ['core.1'] },
	{ name: 'BAT_NEG', kind: 'ground', pins: ['core.2'] },
] };
const protect: NodeCircuitPlan = { ...full, nodeId: 'filter', template: 'protection', nets: [
	{ name: 'BAT_POS', kind: 'power', pins: ['core.1', 'cin.1'] },
	{ name: 'bat_neg', kind: 'return', pins: ['cin.2'] },
	{ name: 'PGND', kind: 'ground', pins: ['core.2'] },
] };
const runBattery = () => applyNodeCircuits(battery, [pair, protect], context, 'circuit');
pins[1].pinNumber = '3';
await assert.rejects(runBattery(), /core.2.*实际引脚/);
pins[1].pinNumber = '2';
pair.nets![0].pins = ['core.2'];
pair.nets![1].pins = ['core.1'];
await assert.rejects(runBattery(), /正负脚/);
pair.nets![0].pins = ['core.1'];
pair.nets![1].pins = ['core.2'];
protect.nets![1].name = 'PGND';
await assert.rejects(runBattery(), /重复/);
protect.nets![1].name = 'OTHER';
await assert.rejects(runBattery(), /独立回流/);
assert.deepEqual([parts.length, frames.length, wires.length], [1, 0, 0]);
protect.nets![1].name = 'BAT_NEG';
validateDesignPlan(battery, [pair, protect], 'circuit');
const [endpoint, receiver] = (await runBattery()).modules;
assert(endpoint.complete && receiver.complete);
assert.equal(endpoint.circuit.drawingReview?.status, 'unknown');
assert.match(endpoint.circuit.drawingReview!.issues.join(), /仅核对器件布局/);
assert.match(endpoint.circuit.drawingReview!.basis!, /本次几何.*路由计划.*未读回.*网表\/DRC/);
assert.equal(receiver.circuit.layoutTemplate, 'protection');
assert.deepEqual(receiver.circuit.moduleNets, protect.nets);
assert.equal(wires.filter(w => w.net === 'BAT_NEG').length, 2);
assert.equal(wires.filter(w => w.net === 'PGND').length, 1);
assert.equal(parts.filter(p => p.designator.startsWith('J')).length, 1);
assert.equal(parts.filter(p => p.properties.PowerBudgetNodeId === 'minus').length, 0);
battery.nodes[0].binding.circuit = endpoint.circuit;
battery.nodes[2].binding!.circuit = receiver.circuit;
const pairCounts = [parts.length, wires.length, frames.length];
assert((await runBattery()).modules.every(m => m.complete));
assert.deepEqual([parts.length, wires.length, frames.length], pairCounts);

// A dual symbol may require unit B while the library default displays A.
parts.length = wires.length = frames.length = flags.length = 0;
const edaApi = (globalThis as any).eda;
const originalSearch = edaApi.lib_Device.search;
const originalGet = edaApi.lib_Device.get;
const originalGeometry = edaApi.lib_Symbol.getGeometry;
const originalPinGeometry = edaApi.sch_SourcePin.getGeometry;
const originalComponentGet = edaApi.sch_SourcePrimitiveComponent.get;
const dualParts = (unit: string) => pins.map((p, index) => ({ ...p, pinNumber: String(index + (unit === 'B' ? 5 : 1)) }));
edaApi.lib_Device.search = (id: string) => id === 'C999' ? [{ name: 'OPA2320AID', uuid: 'dual', libraryUuid: 'lib', supplierId: id, symbol: { uuid: 'dual-symbol', libraryUuid: 'lib' } }] : originalSearch(id);
edaApi.lib_Device.get = (uuid: string, lib: string) => uuid === 'dual' ? { uuid, libraryUuid: lib, subPartNames: ['A', 'B'] } : originalGet(uuid, lib);
edaApi.lib_Symbol.getGeometry = (id: string, lib: string, unit = 'A') => id === 'dual-symbol'
	? { ...originalGeometry(), subPartName: unit, pins: dualParts(unit) }
	: originalGeometry(id, lib);
edaApi.sch_SourcePin.getGeometry = ({ primitiveId }: any) => {
	const item = parts.find(p => p.primitiveId === primitiveId);
	const real = originalPinGeometry({ primitiveId });
	if (!item?.subPartName)
		return real;
	const visible = real.value.map((p: any, i: number) => ({ ...p, pinNumber: dualParts(item.subPartName)[i].pinNumber }));
	// Source sometimes reports all package pins, including pins outside this unit's bounds.
	const otherUnit = dualParts(item.subPartName === 'A' ? 'B' : 'A');
	return ok([...visible, ...otherUnit.map(p => ({ ...p, x: p.x + item.x + 900, y: p.y + item.y + 900 }))]);
};
// Some hosts provide the unit on the canvas object but omit it from Source get.
edaApi.sch_SourcePrimitiveComponent.get = (query: any) => {
	const result = originalComponentGet(query);
	const p = result.value;
	if (!p?.subPartName)
		return result;
	p.getState_SubPartName = () => p.subPartName;
	return ok({ ...p, subPartName: undefined });
};
graph.nodes.forEach(n => { delete n.binding; });
const dual = { ...full, parts: [{ ...primary, name: 'OPA2320AID', supplierId: 'C999' }, cap], nets: [
	{ name: 'FB', kind: 'local' as const, pins: ['core.5', 'cin.1'] }, { name: 'GND', kind: 'ground' as const, pins: ['core.6', 'cin.2'] },
] };
await assert.rejects(run({ ...dual, nets: [dual.nets[0], { ...dual.nets[1], pins: ['core.2', 'cin.2'] }] }), /无法唯一确定/);
assert.equal(parts.length, 0);
const dualResult = (await run(dual)).modules[0];
assert(dualResult.complete);
assert.equal(dualResult.parts.find(p => p.id === 'core')?.subPartName, 'B');
assert.equal(parts.find(p => p.name === 'OPA2320AID').subPartName, 'B');
assert.equal(parts.find(p => p.name === 'CAP').subPartName, undefined);
graph.nodes[0].binding = { primitiveId: dualResult.parts[0].primitiveId, circuit: dualResult.circuit };
const dualCounts = [parts.length, wires.length, frames.length];
await assert.rejects(run({ ...dual, parts: [{ ...dual.parts[0], subPartName: 'B' }, cap, { ...dual.parts[0], id: 'amplifier-a', role: 'support', subPartName: 'A' }] }), /不会另放一颗/);
assert.deepEqual([parts.length, wires.length, frames.length], dualCounts);
await assert.rejects(run({ ...dual, nets: [{ ...dual.nets[0], pins: ['core.1', 'cin.1'] }, dual.nets[1]] }), /不含方案的全部引脚/);
assert((await run(dual)).modules[0].complete);
assert.deepEqual([parts.length, wires.length, frames.length], dualCounts, 'continue without duplicating the unit');

// 生成前预画框：只写黑线框与“标题 · 角色”框标注，列出框内无关器件；继续生成时复用同一个框和标注。
parts.length = wires.length = frames.length = labels.length = flags.length = 0;
const pvCore = item({ primitiveId: 'pvcore', x: 300, y: 300, width: 20, height: 20, designator: 'U1', name: 'LDO', supplierId: 'C123', libraryUuid: 'lib',
	properties: { PowerBudgetNodeId: 'pv', PowerBudgetSupplierId: 'C123', PowerBudgetPartName: 'LDO' } });
const pvOther = item({ primitiveId: 'pvother', x: 332, y: 300, width: 20, height: 20, designator: 'U9', name: 'OTHER', properties: {} });
parts.push(pvCore, pvOther);
const pvGraph: FlowGraph = {
	nodes: [{ id: 'pv', title: '预览节点', role: 'process', x: 0, y: 0, binding: { gndNet: 'GND', primitiveId: 'pvcore', name: 'LDO', supplierId: 'C123', libraryUuid: 'lib' } }],
	edges: [],
};
const pvPlan: NodeCircuitPlan = { nodeId: 'pv', parts: [{ ...primary }], nets: [{ name: 'GND', kind: 'ground', pins: ['core.2'] }] };
const pvPreview = await previewNodeCircuits(pvGraph, [pvPlan], context);
assert.equal(wires.length, 0, 'preview must not draw wires');
assert.equal(frames.length, 1, 'preview must draw exactly one black frame');
{
	const previewBox = pvPreview.modules[0].bbox;
	assert(previewBox.minX >= 48 && previewBox.maxX <= 1560 && previewBox.minY >= 50 && previewBox.maxY <= 1045,
		'preview frame stays inside the page safe area');
	assert(!(previewBox.maxX > 630 && previewBox.minY < 303), 'preview frame avoids the bottom-right title block keep-out');
}
assert.equal(labels.length, 1, 'preview must place one frame caption');
assert.equal(pvPreview.modules[0].frameLabel.text, '预览节点 · 处理');
assert.equal(labels[0].text, '预览节点 · 处理');
assert.equal(pvPreview.modules[0].conflicts.some(conflict => conflict.designator === 'U9'), true, 'unrelated parts inside the preview frame must be listed');
assert.equal(pvPreview.modules[0].createdFrame && pvPreview.modules[0].createdLabel, true);
pvGraph.nodes[0].binding!.circuit = {
	projectId: context.projectId, schematicUuid: context.schematicUuid, pageUuid: context.pageUuid, pageName: context.pageName,
	frames: [pvPreview.modules[0].frame], frameLabels: [pvPreview.modules[0].frameLabel], bbox: pvPreview.modules[0].bbox,
	moduleComplete: false,
};
// 用户把框内无关器件 U9 移走后继续生成：必须复用预画的框和标注，不能重复创建。
parts.splice(parts.findIndex(part => part.primitiveId === 'pvother'), 1);
const pvResult = (await applyNodeCircuits(pvGraph, [pvPlan], context, 'circuit')).modules[0];
assert(pvResult.complete && pvResult.circuit.moduleComplete);
assert.equal(frames.length, 1);
assert.equal(labels.length, 1);
assert.equal(pvResult.circuit.frameLabels?.[0].primitiveId, pvPreview.modules[0].frameLabel.primitiveId);
assert.equal(pvResult.circuit.frames?.[0].primitiveId, pvPreview.modules[0].frame.primitiveId);

// 空页放置核心件：其他已加载图页的旧同名节点（同为 dac）及旧 U5 不得认领本页器件。
parts.length = wires.length = frames.length = labels.length = flags.length = 0;
const baseGetAll = (globalThis as any).eda.sch_PrimitiveComponent.getAll;
const foreign = item({ primitiveId: 'foreign-u5', x: 600, y: 600, width: 20, height: 20, designator: 'U5', name: 'DAC60502DRXR', supplierId: 'C2876322',
	properties: { PowerBudgetNodeId: 'dac', PowerBudgetCoreImportNodeId: 'dac', PowerBudgetCoreImportSupplier: 'C2876322' } });
(globalThis as any).eda.sch_PrimitiveComponent.getAll = (kind?: string, allPages?: boolean) => allPages ? [...parts, foreign] : parts;
const emptyDac: FlowGraph = { nodes: [{
	id: 'dac', title: '调压 DAC', role: 'process', x: 0, y: 0, coreComponent: 'MCP4725A0T-E/CH', supplierId: 'C144198',
	// 同型号换板后遗留 marker，图纸绑定已清除；旧导入记录属于别的页面。
	binding: { primitiveId: 'foreign-u5', name: 'DAC60502DRXR', supplierId: 'C2876322' },
	coreImports: [{ name: 'DAC60502DRXR', supplierId: 'C2876322', primitiveId: 'foreign-u5', pageUuid: 'other-page', schematicUuid: 'other-sch' }],
}], edges: [] };
(globalThis as any).eda.lib_Device.search = () => [{ name: 'MCP4725A0T-E/CH', uuid: 'dac-new', libraryUuid: 'lib', symbol: { uuid: 'dac-sym', libraryUuid: 'lib' }, otherProperty: { 'Supplier Part': 'C144198' } }];
const dacPlan: NodeCircuitPlan = { nodeId: 'dac', parts: [{ id: 'core', name: 'MCP4725A0T-E/CH', supplierId: 'C144198', role: 'primary', prefix: 'U' }] };
const dacPlaced = (await applyNodeCircuits(emptyDac, [dacPlan], context, 'cores')).modules[0];
assert(dacPlaced.complete && dacPlaced.parts.length === 1 && dacPlaced.parts[0].designator === 'U1', 'blank page must place new DAC as U1, not adopt other page U5');
assert(parts.length === 1 && parts[0].primitiveId !== 'foreign-u5' && parts[0].properties.PowerBudgetSupplierId === 'C144198');
emptyDac.nodes[0].binding!.circuit = {
	projectId: context.projectId, schematicUuid: 'other-sch', pageUuid: 'other-page', pageName: 'P1', primitiveIds: ['foreign-u5'],
};
const beforeExplicit = parts.length;
await assert.rejects(applyNodeCircuits(emptyDac, [dacPlan], context, 'cores'), /别的工程或图页/, 'explicit binding to another sheet stays protected');
assert.equal(parts.length, beforeExplicit);
(globalThis as any).eda.sch_PrimitiveComponent.getAll = baseGetAll;
(globalThis as any).eda.lib_Device.search = originalSearch;

// 自动起草遇到输入回流未确认时仍先写入；checkReturn 的严格拒绝在自动模式交给写后报告。
parts.length = wires.length = frames.length = labels.length = flags.length = 0;
const returnGraph: FlowGraph = { nodes: [{ id: 'reg', title: '独立回流模块', role: 'process', x: 0, y: 0, binding: { gndNet: 'GND', returnNet: 'RET' } }], edges: [] };
const returnPlan: NodeCircuitPlan = { nodeId: 'reg', parts: [{ ...primary }], nets: [{ name: 'VIN', kind: 'power', pins: ['core.1'] }, { name: 'GND', kind: 'ground', pins: ['core.2'] }] };
const returnCounts = [parts.length, wires.length, frames.length];
await assert.rejects(applyNodeCircuits(returnGraph, [returnPlan], context, 'circuit'), /独立回流/);
assert.deepEqual([parts.length, wires.length, frames.length], returnCounts, 'strict mode remains pre-write');
const incompleteResult = (await applyNodeCircuits(returnGraph, [returnPlan], context, 'circuit', { allowIncomplete: true })).modules[0];
assert(incompleteResult.complete, 'automatic draft with missing return must be generated then reported');

const geometry = { minX: -100, maxX: 100, minY: -100, maxY: 100 };
const bad = reviewDrawing({ frame: geometry, sheet: geometry, reused: 0, parts: [{ id: 'a', box: body }, { id: 'b', box: body }],
	nets: [{ name: 'X', pins: ['a.1', 'b.1'] }], lines: [
		{ name: 'X', refs: ['a.1'], line: [[-20, 0], [20, 0]], direct: false },
		{ name: 'Y', refs: ['b.2'], line: [[0, -20], [0, 20]], direct: false },
		{ name: 'Z', refs: ['a.2'], line: [[0, 0], [120, 30]], direct: false },
	] });
assert.equal(bad.status, 'warning');
for (const issue of ['重叠', '具名短线', '相交', '越界', '网名锚点'])
	assert(bad.issues.join().includes(issue));
// 电源/地/回流网络用标准符号：按网络名与类型识别 T（Power）/⏚（Ground/AnalogGround/ProtectGround），
// 同时收紧新模块框（不再固定 520×340），并让框落在安全区且避开标题栏。
parts.length = wires.length = frames.length = labels.length = flags.length = 0;
const flagGraph: FlowGraph = { nodes: [{ id: 'flag', title: 'flag', role: 'convert', x: 0, y: 0 }], edges: [] };
const flagPlan: NodeCircuitPlan = { nodeId: 'flag', parts: [primary], nets: [
	{ name: 'VIN_PROT', kind: 'signal', pins: ['core.1'] },
	{ name: 'PGND', kind: 'signal', pins: ['core.2'] },
] };
const flagged = (await applyNodeCircuits(flagGraph, [flagPlan], context, 'circuit')).modules[0];
assert(flagged.complete, 'named power/ground nets use standard symbols');
assert.deepEqual(flags.map(f => [f.type, f.net]), [['Power', 'VIN_PROT'], ['ProtectGround', 'PGND']]);
assert.equal(wires.filter(w => w.net === 'VIN_PROT' || w.net === 'PGND').length, 2, 'power/ground pins get short symbol stubs');
const compactBox = flagged.circuit.bbox!;
assert(compactBox.maxX - compactBox.minX <= 280 && compactBox.maxY - compactBox.minY <= 200,
	`automatic frame is compact instead of the old 520x340: ${JSON.stringify(compactBox)}`);
assert(compactBox.minX >= 48 && compactBox.maxX <= 1560 && compactBox.minY >= 50 && compactBox.maxY <= 1045,
	'compact frame stays inside the page safe area');
assert(!(compactBox.maxX > 630 && compactBox.minY < 303), 'compact frame avoids the title block keep-out');

parts.length = wires.length = frames.length = labels.length = flags.length = 0;
const flagGraph2: FlowGraph = { nodes: [{ id: 'flag2', title: 'flag2', role: 'convert', x: 0, y: 0 }], edges: [] };
const flagPlan2: NodeCircuitPlan = { nodeId: 'flag2', parts: [primary], nets: [
	{ name: 'AGND', kind: 'signal', pins: ['core.1'] },
	{ name: 'BAT_NEG', kind: 'signal', pins: ['core.2'] },
] };
const flagged2 = (await applyNodeCircuits(flagGraph2, [flagPlan2], context, 'circuit')).modules[0];
assert(flagged2.complete);
assert.deepEqual(flags.map(f => [f.type, f.net]), [['AnalogGround', 'AGND'], ['Ground', 'BAT_NEG']]);
console.log('Shared connector: unique physical pins, one owner, independent named return and drawing reviews passed');
console.log('Routing: direct pairs, shared branch, manual wire protection, normalized expectations and legacy edge fallback passed');
console.log('Overflow: full page, outside obstacles, multi-node, supplemental drawing and frame reuse passed');
console.log('Node circuit: preflight, cores, frame, partial failure, retry, idempotency, barriers and manual binding checks passed');
