import {
	PCB_LAYER_OPTIONS,
	TEMP_RISE_BANDS,
	calculateIpc2152WidthMil,
	calculateIpc2221WidthMil,
	calculateTraceWidths,
	defaultPcbInfo,
	defaultTempRiseForCurrent,
	normalizeEdgePower,
	normalizeGraph,
	normalizePcbInfo,
} from '../src/flow/engine';

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

function close(actual: number | undefined, expected: number, message: string, tolerance = 0.01): void {
	assert(actual !== undefined && Number.isFinite(actual), `${message}: 无有效结果`);
	assert(Math.abs(actual - expected) <= tolerance, `${message}: 期望 ${expected}，实际 ${actual}`);
}

// PCB 信息：默认值、允许层数、非法层数回退与铜重/板材校验。
assert(JSON.stringify(normalizePcbInfo(undefined)) === JSON.stringify(defaultPcbInfo()), 'PCB 默认值应为 2 层 / 外层 1oz / 内层 0.5oz / FR-4');
assert(defaultPcbInfo().layers === 2 && defaultPcbInfo().outerCopperOz === 1 && defaultPcbInfo().innerCopperOz === 0.5 && defaultPcbInfo().material === 'FR-4', '默认 PCB 信息错误');
assert(defaultPcbInfo().minTraceMil === 6, 'PCB 默认最低线宽应为 6 mil');
assert(normalizePcbInfo({ minTraceMil: 0 }).minTraceMil === 6 && normalizePcbInfo({ minTraceMil: -2 }).minTraceMil === 6 && normalizePcbInfo({ minTraceMil: 'x' }).minTraceMil === 6, '非法最低线宽应回退 6 mil');
assert(normalizePcbInfo({ minTraceMil: 8.5 }).minTraceMil === 8.5, '合法最低线宽应保留');
assert(PCB_LAYER_OPTIONS.includes(1) && !PCB_LAYER_OPTIONS.includes(3) && !PCB_LAYER_OPTIONS.includes(5), '层数只允许 1、2 或偶数层');
assert(normalizePcbInfo({ layers: 1 }).layers === 1, '1 层板应允许');
assert(normalizePcbInfo({ layers: 6 }).layers === 6, '6 层板应允许');
assert(normalizePcbInfo({ layers: 3 }).layers === 2 && normalizePcbInfo({ layers: 5 }).layers === 2, '大于 1 的奇数层应回退为 2 层');
assert(normalizePcbInfo({ layers: 6, outerCopperOz: 2, innerCopperOz: 1, material: '铝基板' }).innerCopperOz === 1, '内层铜厚应保留');
assert(normalizePcbInfo({ material: 'FR-4' }).material === 'FR-4' && normalizePcbInfo({ material: 'FPC软板' }).material === 'FPC软板', '板材类别应允许');
assert(normalizePcbInfo({ outerCopperOz: -1, innerCopperOz: 99 }).outerCopperOz === 1 && normalizePcbInfo({ innerCopperOz: 99 }).innerCopperOz === 0.5, '非法铜重应回退默认');

// 默认温升档：5 / 30 / 40 / 50 / 100 A 边界含上限。
const rises: Array<[number, number]> = [
	[0.1, 10], [5, 10], [5.001, 20], [30, 20], [30.001, 30], [40, 30],
	[40.001, 40], [50, 40], [50.001, 50], [100, 50], [100.001, 60], [500, 60],
];
for (const [currentA, expected] of rises)
	assert(defaultTempRiseForCurrent(currentA) === expected, `默认温升错误：${currentA}A → ${defaultTempRiseForCurrent(currentA)}°C，期望 ${expected}°C`);
assert(defaultTempRiseForCurrent(-1) === 10, '负数电流应按最小档 10°C');
assert(TEMP_RISE_BANDS.length === 6 && TEMP_RISE_BANDS.at(-1)?.tempRiseC === 60, '默认温升档应覆盖到 >100A → 60°C');

// IPC-2221：外层 1oz、1A、10°C ≈ 11.83 mil；内层 1oz、1A、10°C ≈ 30.76 mil。
close(calculateIpc2221WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'outer' }), 11.8258, 'IPC-2221 外层 1A/10°C/1oz');
close(calculateIpc2221WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'inner' }), 30.7642, 'IPC-2221 内层 1A/10°C/1oz');
close(calculateIpc2221WidthMil({ currentA: 5, tempRiseC: 10, copperOz: 1, layer: 'outer' }), 108.8751, 'IPC-2221 外层 5A/10°C/1oz');
close(calculateIpc2221WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 2, layer: 'outer' }), 5.9129, 'IPC-2221 外层 1A/10°C/2oz 应为 1oz 一半');
assert((calculateIpc2221WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'inner' }) || 0)
	> (calculateIpc2221WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'outer' }) || 0), 'IPC-2221 内层应比同铜重外层更宽');
assert(calculateIpc2221WidthMil({ currentA: 1, tempRiseC: 0, copperOz: 1, layer: 'outer' }) === undefined, '温升 0 应无结果');
assert(calculateIpc2221WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 0, layer: 'outer' }) === undefined, '铜厚 0 应无结果');
assert(calculateIpc2221WidthMil({ currentA: 0, tempRiseC: 10, copperOz: 1, layer: 'outer' }) === 0, '0A 宽度应为 0');

// IPC-2152（Brooks & Adam 拟合）：外层 1A/10°C/1oz ≈ 10.92 mil；内层 0.5oz ≈ 16.02 mil；内层 1oz ≈ 9.78 mil。
close(calculateIpc2152WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'outer' }), 10.9165, 'IPC-2152 外层 1A/10°C/1oz');
close(calculateIpc2152WidthMil({ currentA: 5, tempRiseC: 10, copperOz: 1, layer: 'outer' }), 179.3422, 'IPC-2152 外层 5A/10°C/1oz');
close(calculateIpc2152WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 0.5, layer: 'inner' }), 16.0186, 'IPC-2152 内层 1A/10°C/0.5oz');
close(calculateIpc2152WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'inner' }), 9.78, 'IPC-2152 内层 1A/10°C/1oz');
assert((calculateIpc2152WidthMil({ currentA: 1, tempRiseC: 20, copperOz: 1, layer: 'outer' }) || 0)
	< (calculateIpc2152WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'outer' }) || 0), '允许温升越大，所需线宽应越小');
assert((calculateIpc2152WidthMil({ currentA: 2, tempRiseC: 10, copperOz: 1, layer: 'outer' }) || 0)
	> (calculateIpc2152WidthMil({ currentA: 1, tempRiseC: 10, copperOz: 1, layer: 'outer' }) || 0), '电流越大，所需线宽应越大');

// 统一入口：默认温升、手动温升、标准切换、内层适用性。
const def = calculateTraceWidths({ currentA: 1, pcbInfo: defaultPcbInfo() });
assert(def.standard === 'ipc2221' && def.tempRiseC === 10 && def.tempRiseAuto && def.defaultTempRiseC === 10, '统一入口默认温升/标准错误');
close(def.outerMil, 11.8258, '统一入口 IPC-2221 外层');
close(def.innerMil, 61.5284, '统一入口 IPC-2221 内层（默认 0.5oz 内铜）');
assert(def.innerApplicable === false, '2 层板内层不适用');
const manual = calculateTraceWidths({ currentA: 2, tempRiseC: 25, pcbInfo: { layers: 4, outerCopperOz: 2, innerCopperOz: 1, material: 'FR-4' }, standard: 'ipc2152' });
assert(manual.standard === 'ipc2152' && manual.tempRiseC === 25 && !manual.tempRiseAuto && manual.innerApplicable, '手动温升 / IPC-2152 / 4 层板状态错误');
close(manual.outerMil, 8.9911, '统一入口 IPC-2152 2oz/2A/25°C 外层');
assert(manual.innerMil !== undefined && manual.innerMil > 0, '4 层板内层建议应有值');
const autoAfterCurrent = calculateTraceWidths({ currentA: 31, pcbInfo: defaultPcbInfo() });
assert(autoAfterCurrent.tempRiseC === 30 && autoAfterCurrent.tempRiseAuto, '默认温升应随电流分档');

// 最低线宽下限：小于 PCB 最低线宽的计算结果直接抬到最低线宽（默认 6 mil）。
const lowDefault = calculateTraceWidths({ currentA: 0.061, tempRiseC: 10, pcbInfo: defaultPcbInfo() });
close(lowDefault.outerMil, 6, '默认最低线宽应把外层 0.25mil 抬到 6mil');
close(lowDefault.innerMil, 6, '默认最低线宽应把内层 1.3mil 抬到 6mil');
const lowOneMil = calculateTraceWidths({ currentA: 0.061, tempRiseC: 10, pcbInfo: { ...defaultPcbInfo(), minTraceMil: 1 } });
close(lowOneMil.outerMil, 1, '最低线宽设为 1mil 时外层应显示 1mil');
assert(lowOneMil.innerMil !== undefined && lowOneMil.innerMil > 1, '高于最低线宽的内层结果不应被压低');
const lowCustom = calculateTraceWidths({ currentA: 0.061, tempRiseC: 10, pcbInfo: { ...defaultPcbInfo(), minTraceMil: 8.5 } });
close(lowCustom.outerMil, 8.5, '自定义最低线宽应覆盖默认值');
close(lowCustom.innerMil, 8.5, '自定义最低线宽应同样作用于内层');

// 连线 power 字段规范化。
const edgePower = normalizeEdgePower({ currentA: 2.5, tempRiseC: 15, standard: 'ipc2152', junk: 1 });
assert(edgePower?.currentA === 2.5 && edgePower.tempRiseC === 15 && edgePower.tempRiseManual === true && edgePower.standard === 'ipc2152', '连线 power 数据规范化错误');
assert(normalizeEdgePower({ currentA: -1, tempRiseC: 0, standard: 'nope' }) === undefined, '非法连线 power 应返回 undefined');
assert(normalizeEdgePower({ currentA: 0 })?.currentA === 0, '0A 应保留');

// 图谱规范化：power 字段与 meta.pcbInfo 保留并校验。
const graph = normalizeGraph({
	nodes: [{ id: 'a', role: 'positive', title: '输入', x: 10, y: 10 }, { id: 'b', role: 'process', title: '负载', x: 20, y: 20 }],
	edges: [{ from: 'a', to: 'b', layer: 'power', power: { currentA: 3, tempRiseC: 20, standard: 'ipc2152' } }],
	meta: { pcbInfo: { layers: 6, outerCopperOz: 2, innerCopperOz: 1, material: '铝基板' } },
});
assert(graph.edges[0].power?.currentA === 3 && graph.edges[0].power?.tempRiseC === 20 && graph.edges[0].power?.standard === 'ipc2152', 'normalizeGraph 应保留连线 power');
assert(graph.meta?.pcbInfo?.layers === 6 && graph.meta.pcbInfo.material === '铝基板' && graph.meta.pcbInfo.outerCopperOz === 2, 'normalizeGraph 应保留并规范化 meta.pcbInfo');

console.log('trace width selftest ok', JSON.stringify({ default1AOuterMil: Number(def.outerMil?.toFixed(2)), innerMil: Number(def.innerMil?.toFixed(2)), ipc2152OuterMil: Number(manual.outerMil?.toFixed(2)), defaultBands: TEMP_RISE_BANDS.length }));
