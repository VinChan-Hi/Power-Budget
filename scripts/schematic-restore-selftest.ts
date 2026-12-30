import type { SchematicContext, SchematicRestorePoint } from '../src/flow/types';
import assert from 'node:assert/strict';
import { captureSchematicRestorePoint, restoreSchematicRestorePoint } from '../src/flow/engine';

const context: SchematicContext = {
	projectId: 'project',
	projectName: 'Test',
	boardName: 'Board',
	schematicUuid: 'schematic',
	schematicName: 'S',
	pageUuid: 'page',
	pageName: 'P',
};
const page = { uuid: 'page', name: 'P' };
const projectInfo = {
	uuid: 'project',
	name: 'Test',
	data: [{ itemType: 'Board', uuid: 'board', name: 'Board', schematic: { uuid: 'schematic', name: 'S', page: [page, { uuid: 'page-2', name: 'P2' }] } }],
};
let activePageUuid = 'page-2';
const ok = (value: any) => ({ ok: true, value });
const removalEvents: string[] = [];
const failRemovalIds = new Set<string>();

const basePartData: any = {
	primitiveId: 'part-base',
	designator: 'U1',
	name: 'BASE',
	x: 10,
	y: 20,
	rotation: 0,
	mirror: false,
	properties: { Note: 'keep' },
	pins: [],
};
const baseFlagData: any = { primitiveId: 'flag-base', name: 'GND', net: 'GND', designator: 'GND', componentType: 'netflag', x: 0, y: 0, rotation: 0 };
const basePortData: any = { primitiveId: 'port-base', name: 'SIG', net: 'SIG', componentType: 'netport', x: 0, y: 0, rotation: 0 };
const baseWireData: any = { primitiveId: 'wire-base', line: [[0, 0], [10, 0]], net: 'GND' };
const baseRectData: any = { primitiveId: 'frame-base' };
const baseTextData: any = { primitiveId: 'text-base' };

const primitive = (data: any, kind = '') => ({
	...data,
	getState_PrimitiveId: () => data.primitiveId,
	getState_ComponentType: () => data.componentType || kind,
	getState_Designator: () => data.designator,
	getState_Name: () => data.name,
	getState_X: () => data.x,
	getState_Y: () => data.y,
	getState_Rotation: () => data.rotation,
	getState_Mirror: () => data.mirror,
	getState_Component: () => ({ libraryUuid: 'lib', uuid: 'symbol', name: data.name }),
	getState_OtherProperty: () => data.properties || {},
	getAllPins: () => [],
	getState_Net: () => data.net,
	getState_Line: () => data.line,
});
const basePart = primitive(basePartData, 'part');
const baseFlag = primitive(baseFlagData, 'netflag');
const basePort = primitive(basePortData, 'netport');
const baseWire = primitive(baseWireData);
const baseRect = primitive(baseRectData);
const baseText = primitive(baseTextData);
const parts: any[] = [basePart];
const flags: any[] = [baseFlag];
const ports: any[] = [basePort];
const wires: any[] = [baseWire];
const frames: any[] = [baseRect];
const texts: any[] = [baseText];
const removeById = (list: any[], id: string): boolean => {
	const index = list.findIndex(item => item.primitiveId === id);
	if (index < 0)
		return false;
	list.splice(index, 1);
	return true;
};
const removal = (kind: string, id: string) => {
	removalEvents.push(`${kind}:${id}`);
	if (failRemovalIds.has(id))
		return { ok: false, error: { message: `模拟删除失败 ${id}` } };
	return ok(true);
};

(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: () => projectInfo },
	dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: activePageUuid, documentType: 1, parentProjectUuid: 'project' }) },
	dmt_EditorControl: {
		openDocument: (pageUuid: string) => {
			activePageUuid = pageUuid;
			return `tab-${pageUuid}`;
		},
		waitForDocumentReady: () => true,
		activateDocument: () => true,
	},
	dmt_Schematic: {
		getCurrentSchematicPageInfo: () => ({ ...page, titleBlockData: { Width: { value: 1200 }, Height: { value: 800 } }, showTitleBlock: true }),
		getCurrentSchematicInfo: () => ({ uuid: 'schematic', name: 'S', page: [page, { uuid: 'page-2', name: 'P2' }] }),
	},
	sch_Netlist: { getNetlist: () => '' },
	sch_Document: { waitForAllDocsConsistent: () => ({ ok: true }) },
	sch_SourceDocument: { waitForPersistReady: () => ({ ok: true, notApplicable: true }) },
	sch_PrimitiveComponent: {
		getAll: (kind?: string) => {
			if (kind === 'netflag')
				return flags;
			if (kind === 'netport')
				return ports;
			if (kind === 'part')
				return parts;
			if (kind === 'sheet')
				return [];
			return [...parts, ...flags, ...ports];
		},
		delete: (ids: string | string[]) => {
			let deleted = true;
			for (const id of Array.isArray(ids) ? ids : [ids]) {
				const response = removal('netPort', id);
				deleted = response.ok && deleted;
				if (response.ok)
					removeById(ports, id);
			}
			return deleted;
		},
	},
	sch_PrimitiveWire: { getAll: () => wires },
	sch_PrimitiveRectangle: { getAll: () => frames },
	sch_PrimitiveText: { getAll: () => texts },
	sch_SourcePrimitiveComponent: {
		removeNetFlag: (options: any) => {
			const response = removal('netFlag', options.primitiveId);
			if (response.ok)
				removeById(flags, options.primitiveId);
			return response;
		},
		remove: (options: any) => {
			const response = removal('component', options.primitiveId);
			if (response.ok)
				removeById(parts, options.primitiveId);
			return response;
		},
	},
	sch_SourcePrimitiveWire: {
		remove: (options: any) => {
			const response = removal('wire', options.primitiveId);
			if (response.ok)
				removeById(wires, options.primitiveId);
			return response;
		},
	},
	sch_SourcePrimitiveRectangle: {
		remove: (options: any) => {
			const response = removal('rectangle', options.primitiveId);
			if (response.ok)
				removeById(frames, options.primitiveId);
			return response;
		},
	},
	sch_SourcePrimitiveText: {
		remove: (options: any) => {
			const response = removal('text', options.primitiveId);
			if (response.ok)
				removeById(texts, options.primitiveId);
			return response;
		},
	},
};

const addPart = (id: string) => {
	const part = primitive({ ...basePart, primitiveId: id, designator: 'U2', name: 'NEW', properties: {} }, 'part');
	parts.push(part);
	return part;
};
const addFlag = (id: string) => {
	const flag = primitive({ ...baseFlag, primitiveId: id, net: 'NEW_NET' }, 'netflag');
	flags.push(flag);
	return flag;
};
const addPort = (id: string) => {
	const port = primitive({ ...basePort, primitiveId: id, name: 'NEW_SIG', net: 'NEW_SIG' }, 'netport');
	ports.push(port);
	return port;
};
const addWire = (id: string) => {
	const wire = primitive({ ...baseWire, primitiveId: id, net: 'NEW_NET', line: [[20, 20], [40, 20]] });
	wires.push(wire);
	return wire;
};
const addFrame = (id: string) => frames.push(primitive({ primitiveId: id }));
const addText = (id: string) => texts.push(primitive({ primitiveId: id }));
const baseSnapshot = async () => ({
	parts: parts.map(p => p.primitiveId),
	flags: flags.map(p => p.primitiveId),
	ports: ports.map(p => p.primitiveId),
	wires: wires.map(p => p.primitiveId),
	frames: frames.map(p => p.primitiveId),
	texts: texts.map(p => p.primitiveId),
});

// 捕获时若活动页不在目标页，会切回目标页；快照与图元 ID 基线包含全部既有内容。
const point: SchematicRestorePoint = await captureSchematicRestorePoint(context);
assert.equal(activePageUuid, 'page');
assert.equal(point.version, 1);
assert.equal(point.context.pageUuid, 'page');
assert.deepEqual(point.primitiveIds, {
	components: ['part-base'],
	wires: ['wire-base'],
	netFlags: ['flag-base'],
	netPorts: ['port-base'],
	rectangles: ['frame-base'],
	texts: ['text-base'],
});
assert.equal(point.snapshot.componentCount, 1);
assert.equal(point.snapshot.wireCount, 1);
assert.equal(point.snapshot.netFlagCount, 1);
assert.equal(point.snapshot.netPortCount, 1);
assert.equal(point.snapshot.components[0].designator, 'U1');

// 写入后新增六类图元：恢复只删除新增内容，并按网络符号→导线→文本→矩形→网络端口→器件顺序处理。
addPart('part-new');
addWire('wire-new');
addFlag('flag-new');
addPort('port-new');
addFrame('frame-new');
addText('text-new');
const restored = await restoreSchematicRestorePoint(point);
assert.equal(restored.restored, true);
assert.deepEqual(restored.removed, { components: 1, wires: 1, netFlags: 1, netPorts: 1, rectangles: 1, texts: 1 });
assert.deepEqual(restored.remainingAdded, { components: 0, wires: 0, netFlags: 0, netPorts: 0, rectangles: 0, texts: 0 });
assert.deepEqual(await baseSnapshot(), { parts: ['part-base'], flags: ['flag-base'], ports: ['port-base'], wires: ['wire-base'], frames: ['frame-base'], texts: ['text-base'] });
assert.deepEqual(removalEvents, ['netFlag:flag-new', 'wire:wire-new', 'text:text-new', 'rectangle:frame-new', 'netPort:port-new', 'component:part-new']);

// 幂等：再次恢复没有新增内容时不删任何既有图元。
removalEvents.length = 0;
const idempotent = await restoreSchematicRestorePoint(point);
assert.equal(idempotent.restored, true);
assert.deepEqual(removalEvents, []);

// 删除失败时如实返回残留与告警；故障解除后可再次恢复清掉残留。
addFlag('flag-fail');
addWire('wire-fail');
addPart('part-fail');
failRemovalIds.add('flag-fail');
const partial = await restoreSchematicRestorePoint(point);
assert.equal(partial.restored, false);
assert.deepEqual(partial.remainingAdded, { components: 0, wires: 0, netFlags: 1, netPorts: 0, rectangles: 0, texts: 0 });
assert(partial.warnings.some(warning => warning.includes('flag-fail')), 'failed removal should be reported');
assert(partial.warnings.some(warning => warning.includes('残留')), 'remaining additions should be reported');
assert(flags.some(flag => flag.primitiveId === 'flag-fail'));
failRemovalIds.clear();
const retried = await restoreSchematicRestorePoint(point);
assert.equal(retried.restored, true);
assert.deepEqual(retried.remainingAdded, { components: 0, wires: 0, netFlags: 0, netPorts: 0, rectangles: 0, texts: 0 });
assert(!flags.some(flag => flag.primitiveId === 'flag-fail'));
assert.deepEqual(await baseSnapshot(), { parts: ['part-base'], flags: ['flag-base'], ports: ['port-base'], wires: ['wire-base'], frames: ['frame-base'], texts: ['text-base'] });

// 写入前已有的图元被外部删除时，不能伪报恢复成功。
removeById(frames, 'frame-base');
const missing = await restoreSchematicRestorePoint(point);
assert.equal(missing.restored, false);
assert.deepEqual(missing.remainingAdded, { components: 0, wires: 0, netFlags: 0, netPorts: 0, rectangles: 0, texts: 0 });
assert(missing.warnings.some(warning => warning.includes('rectangles') && warning.includes('无法由恢复点重建')));
frames.push(primitive(baseRect));

// 恢复前活动页被切走时，仍会回到原目标页并完成清理。
activePageUuid = 'page-2';
addPart('part-after-switch');
const afterSwitch = await restoreSchematicRestorePoint(point);
assert.equal(activePageUuid, 'page');
assert.equal(afterSwitch.restored, true);
assert(!parts.some(part => part.primitiveId === 'part-after-switch'));
assert.deepEqual(await baseSnapshot(), { parts: ['part-base'], flags: ['flag-base'], ports: ['port-base'], wires: ['wire-base'], frames: ['frame-base'], texts: ['text-base'] });

// 1.3.2 的恢复点没有 netPorts 类别；按空清单兼容，不应阻断恢复或误删既有端口。
const legacyPoint: any = JSON.parse(JSON.stringify(point));
delete legacyPoint.primitiveIds.netPorts;
delete legacyPoint.snapshot.netPorts;
delete legacyPoint.snapshot.netPortCount;
addPart('part-legacy');
const legacy = await restoreSchematicRestorePoint(legacyPoint);
assert.equal(legacy.restored, true, 'legacy restore point without netPorts stays compatible');
assert.deepEqual(legacy.removed, { components: 1, wires: 0, netFlags: 0, netPorts: 0, rectangles: 0, texts: 0 });
assert(ports.some(port => port.primitiveId === 'port-base'), 'legacy restore must keep pre-existing network ports');
assert.deepEqual(await baseSnapshot(), { parts: ['part-base'], flags: ['flag-base'], ports: ['port-base'], wires: ['wire-base'], frames: ['frame-base'], texts: ['text-base'] });

console.log('Schematic restore: target activation, snapshot capture, added-part/wire/netflag/netport/frame/text rollback, ordering, residual reporting, idempotency and missing-baseline detection passed');
