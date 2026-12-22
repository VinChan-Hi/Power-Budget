import { coreSeedsFromNode, importCoreComponentsToSchematic, normalizeGraph } from '../src/flow/engine';

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

const searches: string[] = [];
const added: any[] = [];
let designatorCounter = 0;
const libraryDevices = [
	{ name: 'STM32G431CBT6', uuid: 'dev-mcu', libraryUuid: 'lib-mcu', supplierId: 'C529355', symbol: { uuid: 'sym-mcu', libraryUuid: 'lib-mcu', name: 'STM32G431CBT6' }, manufacturer: 'ST', description: 'MCU' },
	{ name: 'AMS1117-3.3', uuid: 'dev-ams', libraryUuid: 'lib-ams', supplierId: 'C2891839', symbol: { uuid: 'sym-ams', libraryUuid: 'lib-ams', name: 'AMS1117-3.3' }, manufacturer: 'AMS', description: 'LDO' },
	{ name: 'ME3121AM6G', uuid: 'dev-me', libraryUuid: 'lib-me', supplierId: 'C700001', symbol: { uuid: 'sym-me', libraryUuid: 'lib-me', name: 'ME3121AM6G' }, manufacturer: 'ME', description: 'Buck' },
];
(globalThis as any).eda = {
	dmt_Schematic: { getCurrentSchematicPageInfo: async () => ({ titleBlockData: { Width: { value: 1000 }, Height: { value: 700 } }, showTitleBlock: true }) },
	lib_Device: {
		search: async (keyword: string) => {
			searches.push(keyword);
			const key = String(keyword || '').toUpperCase();
			return libraryDevices
				.filter(item => item.name.toUpperCase() === key || item.supplierId.toUpperCase() === key)
				.map(item => ({ ...item, symbol: { ...item.symbol } }));
		},
	},
	lib_Symbol: { getGeometry: async () => ({ bodyBBox: { minX: -10, minY: -8, maxX: 10, maxY: 8 } }) },
	sch_SourcePrimitiveComponent: {
		add: async (options: any) => {
			added.push(options);
			designatorCounter++;
			const designator = `U${designatorCounter}`;
			return { ok: true, value: { primitiveId: `prim-created-${designator}`, designator } };
		},
	},
	sch_SourceDocument: { waitForPersistReady: async () => true },
	sch_PrimitiveComponent: {
		getAll: async (componentType: string, allPages?: boolean) => {
			// 仅当前页面器件可以作为“已导入”。跨页旧器件即使 nodeId 相同也不能拦截空页。
			if (componentType !== 'part' || allPages !== false)
				return [];
			return [
				{ getState_PrimitiveId: () => 'prim-current-valid', getState_Designator: () => 'U7', getState_OtherProperty: () => ({}) },
				{
					getState_PrimitiveId: () => 'prim-actual-core',
					getState_Designator: () => 'U8',
					getState_OtherProperty: () => ({ PowerBudgetCoreImportNodeId: 'preCore', PowerBudgetCoreImportName: 'ME3121AM6G', PowerBudgetCoreImportSupplier: 'C700001' }),
				},
			];
		},
	},
};

const context = { projectId: 'p1', projectName: '测试工程', schematicUuid: 'sch1', schematicName: 'S1', pageUuid: 'page1', pageName: 'P1' };
const longNames = Array.from({ length: 20 }, (_, index) => `CORE-COMPONENT-${String(index + 1).padStart(2, '0')}`).join('; ');
const longSuppliers = Array.from({ length: 20 }, (_, index) => `C${100000 + index}`).join('; ');
assert(longNames.length > 200 && longNames.length < 600 && longSuppliers.length < 600, 'fixture should exercise the expanded semicolon list limit');
assert(coreSeedsFromNode({ coreComponent: 'A; A； B', supplierId: 'C1; C2' }).length === 2, 'core seeds should split/dedupe semicolon lists');

const graph = normalizeGraph({
	nodes: [
		{
			id: 'mcu', role: 'process', title: 'MCU', x: 100, y: 100, width: 135, height: 60,
			coreComponent: 'STM32G431CBT6; AMS1117-3.3', supplierId: 'C529355; C2891839',
			coreImports: [{ name: 'AMS1117-3.3', supplierId: 'C2891839', primitiveId: 'prim-old-ams', designator: 'U9' }],
		},
		{ id: 'buck', role: 'convert', title: '3.3V', x: 300, y: 200, width: 135, height: 45, coreComponent: 'ME3121AM6G' },
		{ id: 'bad', role: 'process', title: '未知节点', x: 100, y: 300, width: 135, height: 60, coreComponent: 'NOT-A-REAL-PART' },
		{ id: 'bound', role: 'process', title: '已生成节点', x: 500, y: 300, width: 135, height: 60, binding: { name: 'OLD-PART', libraryUuid: 'lib-old', primitiveId: 'prim-old' } },
		{ id: 'valid', role: 'process', title: '真实已生成节点', x: 700, y: 100, width: 135, height: 60, coreComponent: 'VALID-PART', binding: { name: 'VALID-PART', libraryUuid: 'lib-valid', primitiveId: 'prim-current-valid', designator: 'U7' } },
		{ id: 'preCore', role: 'process', title: '已有核心导入节点', x: 700, y: 300, width: 135, height: 60, coreComponent: 'ME3121AM6G', supplierId: 'C700001' },
		{ id: 'long', role: 'process', title: '长列表', x: 500, y: 100, width: 135, height: 60, coreComponent: longNames, supplierId: longSuppliers },
	],
	edges: [],
});
const mcuBefore = graph.nodes.find(node => node.id === 'mcu')!;
assert(mcuBefore.coreComponent === 'STM32G431CBT6; AMS1117-3.3' && mcuBefore.supplierId === 'C529355; C2891839',
	'normalizeGraph should keep multi coreComponent/supplierId strings');
assert(mcuBefore.coreImports?.length === 1 && mcuBefore.coreImports[0].primitiveId === 'prim-old-ams',
	'normalizeGraph should preserve existing coreImports');
assert(graph.nodes.find(node => node.id === 'long')!.coreComponent!.length > 200, 'normalizeGraph should accept long semicolon-separated core lists');
assert(graph.nodes.find(node => node.id === 'bound')!.binding?.primitiveId === 'prim-old', 'binding primitiveId should be preserved');

const first = await importCoreComponentsToSchematic(graph, context);
assert(first.created.length === 3, `expected 3 created components, got ${first.created.length} (${JSON.stringify(first.skipped)})`);
assert(first.created.some(item => item.nodeId === 'mcu' && item.name === 'STM32G431CBT6' && item.supplierId === 'C529355' && item.designator === 'U1' && item.primitiveId === 'prim-created-U1'),
	'mcu pending STM32 should be resolved by supplierId and placed');
assert(first.created.some(item => item.nodeId === 'buck' && item.name === 'ME3121AM6G' && item.supplierId === 'C700001' && item.designator === 'U2'),
	'buck part without supplierId should be resolved by name and placed');
assert(!first.created.some(item => item.nodeId === 'mcu' && item.name === 'AMS1117-3.3'), 'already imported AMS part must be skipped');
assert(first.created.some(item => item.nodeId === 'bound' && item.name === 'OLD-PART'),
	'stale binding.primitiveId without a coreImports record must not skip the newly selected core device');
assert(first.existing.some(item => item.nodeId === 'valid' && item.primitiveId === 'prim-current-valid' && item.designator === 'U7'),
	'verified existing binding component should be reported as existing, not duplicated');
assert(first.existing.some(item => item.nodeId === 'preCore' && item.primitiveId === 'prim-actual-core' && item.name === 'ME3121AM6G'),
	'actual PowerBudgetCoreImport component should be reported as existing when coreImports is missing');
assert(!first.created.some(item => item.nodeId === 'valid' || item.nodeId === 'preCore'),
	'verified existing components must not be created again');
assert(first.skipped.some(item => item.nodeId === 'bad'), 'unknown part should be reported as skipped');
assert(searches.includes('C529355') && searches.includes('ME3121AM6G') && !searches.includes('C2891839'),
	'import should search by supplierId for pending parts and skip already imported ones');
assert(added.length === 3 && added.every(options => !Object.prototype.hasOwnProperty.call(options.properties || {}, 'PowerBudgetNodeId')
	&& options.properties?.PowerBudgetCoreImportNodeId), 'imported components should be tagged as core imports, not main flow nodes');
assert(added.every(options => Number.isFinite(options.x) && Number.isFinite(options.y)), 'placed positions should be finite');
assert(first.warnings.some(text => text.includes('未自动连接')), 'import should warn that pins are not auto-wired');

// Idempotency: merge created records into coreImports, then import again.
for (const item of first.created) {
	const node = graph.nodes.find(entry => entry.id === item.nodeId)!;
	node.coreImports = [...(node.coreImports || []), { ...item }];
}
const createdBefore = added.length;
const second = await importCoreComponentsToSchematic(graph, context);
assert(second.created.length === 0, 'second import should create no duplicate components');
assert(added.length === createdBefore, 'idempotent import must not add more schematic components');
assert(second.skipped.some(item => item.nodeId === 'bad'), 'unknown part should still be reported on repeat import');

// 旧板遗留的同型号 coreImports 有明确其他页位置，不得拦住当前空页的放置。
const otherPageGraph = normalizeGraph({
	nodes: [{
		id: 'dac', role: 'process', title: 'DAC', x: 100, y: 100, coreComponent: 'AMS1117-3.3', supplierId: 'C2891839',
		coreImports: [{ name: 'AMS1117-3.3', supplierId: 'C2891839', primitiveId: 'prim-other-board', designator: 'U9', schematicUuid: 'old-sch', pageUuid: 'old-page' }],
	}], edges: [],
});
const otherPageResult = await importCoreComponentsToSchematic(otherPageGraph, context);
assert(otherPageResult.created.length === 1 && otherPageResult.created[0].nodeId === 'dac',
	'old-page core import must not suppress placement on an empty target page');

console.log('core import selftest ok');
