/**
 * 图框自适应放置纯函数自检：
 * - 读取 titleBlockData 宽高；
 * - titleBlockData 缺失时回退到 sheet 图元包围盒；
 * - 流程图内容按 Y 向上翻转到图框安全区；
 * - 正反变换可逆、所有节点落在安全区内。
 *
 * 运行：
 *   npx esbuild scripts/placement-selftest.ts --bundle --platform=node --format=esm --outfile=/tmp/placement-selftest.mjs
 *   node /tmp/placement-selftest.mjs
 */

type PageMock = { width?: number; height?: number } | undefined;
let page: PageMock = { width: 1655, height: 1170 };
let sheets: any[] = [];
let sheetBBox: any = undefined;

(globalThis as any).eda = {
	dmt_Schematic: {
		getCurrentSchematicPageInfo: async () => page
			? { titleBlockData: { Width: { value: page.width }, Height: { value: page.height }, Size: { value: 'A3' } }, showTitleBlock: true }
			: undefined,
	},
	sch_PrimitiveComponent: {
		getAll: async (type: string) => type === 'sheet' ? sheets : [],
	},
	sch_Primitive: {
		getPrimitivesBBox: async () => sheetBBox,
	},
};

import {
	buildFlowSchematicPlacement,
	flowCenterToSchematic,
	readSchematicPageGeometry,
	schematicCenterToFlow,
} from '../src/flow/engine';

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

function close(a: number, b: number, epsilon = 1e-6): boolean {
	return Math.abs(a - b) <= epsilon;
}

const pageFrame = await readSchematicPageGeometry();
assert(pageFrame.width === 1655 && pageFrame.height === 1170, 'titleBlockData 图框尺寸读取失败');
assert(pageFrame.source === 'title-block' && pageFrame.coordinateSystem === 'y-up', '图框来源/坐标方向标记错误');
assert(pageFrame.usable.minX > pageFrame.minX && pageFrame.usable.maxX < pageFrame.maxX, '可用区未扣除左右边距');
assert(pageFrame.usable.minY > pageFrame.minY && pageFrame.usable.maxY < pageFrame.maxY, '可用区未扣除标题栏/上下边距');

const nodes: any[] = [
	{ id: 'top', role: 'positive', title: '输入', x: 100, y: 100, width: 105, height: 30 },
	{ id: 'bottom', role: 'convert', title: '转换', x: 100, y: 500, width: 135, height: 45 },
];
const placement = buildFlowSchematicPlacement(nodes, pageFrame);
const topCenter = flowCenterToSchematic(placement, 100 + 105 / 2, 100 + 30 / 2);
const bottomCenter = flowCenterToSchematic(placement, 100 + 135 / 2, 500 + 45 / 2);
assert(topCenter.y > bottomCenter.y, '流程图从上到下的节点在原理图中未按 Y 向上翻转');
for (const center of [topCenter, bottomCenter]) {
	assert(center.x >= pageFrame.usable.minX && center.x <= pageFrame.usable.maxX, '放置 x 超出图框安全区');
	assert(center.y >= pageFrame.usable.minY && center.y <= pageFrame.usable.maxY, '放置 y 超出图框安全区');
}
const back = schematicCenterToFlow(placement, topCenter.x, topCenter.y);
assert(close(back.x, 100 + 105 / 2) && close(back.y, 100 + 30 / 2), '图框放置的逆变换没有还原原流程坐标');

// sheet bbox fallback（图页标题栏没有 Width/Height 时）
page = undefined;
sheets = [{ getState_PrimitiveId: () => 'sheet-1' }];
sheetBBox = { minX: 10, minY: 20, maxX: 1180, maxY: 845 };
const sheetFrame = await readSchematicPageGeometry();
assert(sheetFrame.source === 'sheet' && sheetFrame.width === 1170 && sheetFrame.height === 825, 'sheet 图元包围盒回退失败');
assert(sheetFrame.minX === 10 && sheetFrame.minY === 20, 'sheet 图元原点未保留');
assert(sheetFrame.usable.minX > 10 && sheetFrame.usable.maxY <= 845, 'sheet 回退后的可用区异常');

// 无图框信息时使用 A4 后备，且仍有合理可用区
sheets = [];
const fallback = await readSchematicPageGeometry();
assert(fallback.source === 'default' && fallback.width === 1170 && fallback.height === 825, '默认 A4 图框回退失败');
assert(fallback.usable.maxX > fallback.usable.minX && fallback.usable.maxY > fallback.usable.minY, '默认安全区异常');

console.log(JSON.stringify({
	ok: true,
	titleBlock: pageFrame,
	sheetFallback: sheetFrame,
	defaultFallback: fallback,
	topCenter,
	bottomCenter,
}, null, 2));
