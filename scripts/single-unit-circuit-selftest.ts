import type { FlowGraph } from '../src/flow/types';
import assert from 'node:assert/strict';
import { applyNodeCircuits } from '../src/flow/node-circuit';

const context = { projectId: 'project', projectName: 'Test', schematicName: 'S', schematicUuid: 's', pageName: 'P', pageUuid: 'p' };
const ok = (value: any) => ({ ok: true, value });
const body = { minX: -10, maxX: 10, minY: -10, maxY: 10 };
const pinGeometry = [{ pinNumber: '1', x: -20, y: 0, side: 'left' }, { pinNumber: '2', x: 0, y: -20, side: 'bottom' }];
const parts: any[] = [];
const wires: any[] = [];
const frames: any[] = [];
const labels: any[] = [];
const flags: any[] = [];
const item = (data: any) => ({ ...data, getState_PrimitiveId: () => data.primitiveId, getState_ComponentType: () => 'part',
	getState_Designator: () => data.designator, getState_OtherProperty: () => data.properties || {}, getState_Net: () => data.net, getState_Line: () => data.line,
	getState_SupplierId: () => data.supplierId, getState_Symbol: () => data.symbolUuid ? { uuid: data.symbolUuid, libraryUuid: data.symbolLibraryUuid } : undefined });
const library: Record<string, { name: string; supplierId: string; symbol: string }> = {
	C123: { name: 'LDO', supplierId: 'C123', symbol: 'sym-ldo' },
	C456: { name: 'CAP', supplierId: 'C456', symbol: 'sym-cap' },
};
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project', data: [{ itemType: 'Schematic', uuid: 's', name: 'S', page: [{ uuid: 'p', name: 'P' }] }] }) },
	dmt_Schematic: { getCurrentSchematicPageInfo: () => ({ uuid: 'p', titleBlockData: { Width: 1600, Height: 1100 } }) },
	lib_Device: {
		search: (id: string) => {
			const part = library[id];
			return part ? [{ ...part, uuid: `dev-${id}`, libraryUuid: 'lib', symbol: { uuid: part.symbol, libraryUuid: 'lib' } }] : [];
		},
		// 真实嘉立创单部件形状：subPartNames 里也有 "<型号>.1"。
		get: (uuid: string) => {
			const id = Object.keys(library).find(key => `dev-${key}` === uuid);
			if (!id)
				return undefined;
			const part = library[id];
			return { uuid, libraryUuid: 'lib', subPartNames: [`${part.name}.1`], association: { symbol: { uuid: part.symbol, libraryUuid: 'lib' } } };
		},
	},
	lib_Symbol: {
		// 真实 EDA：单部件即使传 ".1" 也不返回 subPartName，但 pins 完整。
		getGeometry: (symbol: string, _lib: string, _unit?: string) => ({
			uuid: symbol, bodyBBox: body, fullBBox: { ...body, minX: -20, minY: -20 }, pins: pinGeometry.map(pin => ({ ...pin })), textAnchors: [],
		}),
	},
	sch_PrimitiveComponent: { getAll: () => [...parts, ...flags] },
	sch_PrimitiveRectangle: { getAll: () => frames },
	sch_PrimitiveWire: { getAll: () => wires },
	sch_PrimitiveText: { getAll: () => labels, modify: () => true },
	sch_Primitive: { getPrimitivesBBox: ([id]: string[]) => {
		const p = [...parts, ...frames, ...labels, ...flags].find(p => p.primitiveId === id);
		if (p?.text)
			return { minX: p.x, minY: p.y - 16, maxX: p.x + String(p.text).length * 16, maxY: p.y + 4 };
		if (p?.net)
			return { minX: p.x - 10, minY: p.y - 10, maxX: p.x + 10, maxY: p.y + 10 };
		return p.width ? { minX: p.x, minY: p.y, maxX: p.x + p.width, maxY: p.y + p.height }
			: { minX: p.x - 20, minY: p.y - 20, maxX: p.x + 10, maxY: p.y + 10 };
	} },
	sch_SourcePrimitiveComponent: {
		add: (p: any) => {
			const placed = item({ ...p, primitiveId: `part-${parts.length}`, properties: p.properties || {}, supplierId: library[Object.keys(library).find(key => library[key].name === p.name)]?.supplierId });
			parts.push(placed);
			return ok(placed);
		},
		get: (p: any) => {
			const found = parts.find(part => part.primitiveId === p.primitiveId);
			// 嘉立创 Source 对单部件也返回 "<型号>.1" 的 subPartName，同时返回实例真实 pins。
			return ok({ ...found, subPartName: found ? `${found.name}.1` : undefined, properties: found?.properties || {},
				pins: pinGeometry.map(pin => ({ ...pin, x: found.x + pin.x, y: found.y + pin.y })) });
		},
		addNetFlag: (f: any) => {
			const flag = item({ ...f, primitiveId: `flag-${flags.length}` });
			flag.getState_ComponentType = () => 'netflag';
			flags.push(flag);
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
		return ok(pinGeometry.map(pin => ({ ...pin, x: p.x + pin.x, y: p.y + pin.y, bodyBBox: { minX: p.x - 10, minY: p.y - 10, maxX: p.x + 10, maxY: p.y + 10 } })));
	} },
	sch_SourcePrimitiveWire: { add: (w: any) => {
		const wire = item({ ...w, primitiveId: `wire-${wires.length}` });
		wires.push(wire);
		return ok(wire);
	} },
	sch_SourcePrimitiveRectangle: { add: (r: any) => {
		const frame = item({ ...r, primitiveId: `frame-${frames.length}` });
		frames.push(frame);
		return ok(frame.primitiveId);
	} },
	sch_SourcePrimitiveText: {
		add: (r: any) => {
			const id = `label-${labels.length}`;
			labels.push({ ...r, primitiveId: id, getState_PrimitiveId: () => id, getState_Text: () => r.text });
			return ok(id);
		},
		remove: (r: any) => {
			const index = labels.findIndex(label => label.primitiveId === r.primitiveId);
			if (index >= 0)
				labels.splice(index, 1);
			return ok(true);
		},
	},
	sch_SourceDocument: { waitForPersistReady: () => ok({ notApplicable: true }) },
	sch_Document: { waitForAllDocsConsistent: () => ({ ok: true }) },
};

const graph: FlowGraph = { nodes: [{ id: 'reg', title: 'reg', role: 'convert', x: 0, y: 0 }], edges: [] };
const primary = { name: 'LDO', id: 'core', role: 'primary' as const, supplierId: 'C123' };
const cap = { name: 'CAP', id: 'cin', role: 'support' as const, supplierId: 'C456', prefix: 'C' };
const plan = { nodeId: 'reg', parts: [primary, cap], nets: [
	{ name: 'FB', kind: 'local' as const, pins: ['core.1', 'cin.1'] },
	{ name: 'GND', kind: 'ground' as const, pins: ['core.2', 'cin.2'] },
] };
const corePlan = { nodeId: 'reg', parts: [primary] };

// 1) 用 cores 放置主件（单部件），模拟真实 Source 返回 SubPartName=LDO.1。
const cores = await applyNodeCircuits(graph, [corePlan], context, 'cores');
const corePlaced = cores.modules[0].parts[0];
assert.equal(parts.length, 1);
parts[0].subPartName = 'LDO.1';
graph.nodes[0].binding = { primitiveId: corePlaced.primitiveId, circuit: cores.modules[0].circuit };

// 2) 补绘时复用已存在单部件；旧代码会在 getGeometry(..., 'LDO.1').subPartName 严格相等处误报。
const drawn = (await applyNodeCircuits(graph, [plan], context, 'circuit')).modules[0];
assert(drawn.complete, 'single-unit existing primary should be reused and routed');
assert.equal(parts.length, 2, 'should reuse LDO and add only the capacitor');
assert.equal(drawn.parts.find(p => p.id === 'core')?.primitiveId, corePlaced.primitiveId);
assert.equal(drawn.parts.find(p => p.id === 'core')?.subPartName, undefined, 'single-unit .1 must not be stored as a multi unit');
assert.equal(drawn.parts.find(p => p.id === 'cin')?.subPartName, undefined);
assert(wires.length >= 2, 'FB and GND should be wired');

// 3) 旧版 modify 放下、没有 PowerBudget 归属标记的电容应被认领，而不是重复放置。
parts.length = wires.length = frames.length = labels.length = flags.length = 0;
graph.nodes[0].binding = undefined;
const orphanCap = item({ name: 'CAP', libraryUuid: 'lib', symbolUuid: 'sym-cap', symbolLibraryUuid: 'lib', primitiveId: 'orphan-cap',
	designator: 'C1', x: 300, y: 300, width: 0, properties: {}, supplierId: 'C456', libraryUuidValue: 'lib' });
parts.push(orphanCap);
// 旧布局遗留的 bbox 已包不住自己的实际器件时，不能再作为其他模块的保留禁区（真实项目里会堵死整页）。
const stalePart = item({ name: 'STALE', libraryUuid: 'lib', symbolUuid: 'sym-stale', symbolLibraryUuid: 'lib', primitiveId: 'stale-part',
	designator: 'U99', x: 1700, y: 1200, width: 0, properties: { PowerBudgetModuleId: 'stale_node', PowerBudgetPartId: 'core' }, supplierId: 'C999' });
parts.push(stalePart);
graph.nodes.push({ id: 'stale_node', title: '旧模块', role: 'convert', x: 0, y: 0, binding: { circuit: {
	projectId: 'project', schematicUuid: 's', schematicName: 'S', pageName: 'P', pageUuid: 'p', primitiveIds: ['stale-part'], designators: ['U99'], count: 1,
	moduleParts: [{ id: 'core', role: 'primary', primitiveId: 'stale-part', supplierId: 'C999', name: 'STALE' }],
	bbox: { minX: 0, minY: 0, maxX: 1600, maxY: 1100 }, frames: [], moduleNets: [],
} as any } } as any);
// cores 不能带 nets，这里直接走 circuit 阶段完整计划：主件新建，未归属的孤儿电容应被认领。
const adopted = (await applyNodeCircuits(graph, [plan], context, 'circuit')).modules[0];
assert(adopted.complete, 'orphan support capacitor should be adopted and circuit completed');
assert.equal(parts.filter(p => p.name === 'CAP').length, 1, 'must not place duplicate capacitor for unbound orphan (stale reserved bbox must not block layout)');
assert.equal(adopted.parts.find(p => p.id === 'cin')?.primitiveId, 'orphan-cap');
assert.equal(adopted.parts.find(p => p.id === 'cin')?.designator, 'C1');

console.log('Single-unit circuit: reuse of existing .1 part, orphan support adoption, wiring and no duplicates passed');
