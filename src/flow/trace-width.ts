/**
 * 电源层走线载流与线宽估算。
 *
 * - IPC-2221：使用经典解析式 I = k · ΔT^0.44 · A^0.725
 *   （A 为铜截面积 mil²，外层 k=0.048、内层 k=0.024）。
 * - IPC-2152：使用 Brooks & Adam 对 IPC-2152 图表数据的拟合式
 *   ΔT = K · I^a · W^b · Th^c（外/内层系数不同；内层按最接近的标称铜重选系数）。
 *   参考 KiCad `tracks_width_versus_current_formula.md` 与
 *   Douglas G. Brooks / Johannes Adam, "Trace Currents and Temperatures Revisited" (2015)。
 *
 * 这里只做估算，不替代热仿真或其它设计规则；实际走线还应结合铜厚、过孔、散热条件与工艺能力。
 */
import type {
	FlowEdgePower,
	FlowPcbInfo,
	FlowPcbMaterial,
	TraceWidthStandard,
} from './types';

export const COPPER_MIL_PER_OZ = 1.378;
export const MIN_TRACE_WIDTH_MIL = 0;
/** PCB 信息中的默认最低线宽（mil）；计算出的线宽低于此值时按此值显示。 */
export const DEFAULT_MIN_TRACE_WIDTH_MIL = 6;

export const PCB_LAYER_OPTIONS = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20] as const;
export const PCB_COPPER_OPTIONS = [0.5, 1, 2, 3] as const;
export const PCB_MATERIALS: readonly FlowPcbMaterial[] = ['FR-4', 'FPC软板', '铝基板', '铜基板'];

export const TRACE_WIDTH_STANDARDS: ReadonlyArray<{ value: TraceWidthStandard; label: string }> = [
	{ value: 'ipc2221', label: 'IPC-2221（保守）' },
	{ value: 'ipc2152', label: 'IPC-2152（新版拟合）' },
];

/**
 * 电流 → 默认温升（°C）。
 *
 * 用户口述的「30-30A → 30°C」按笔误理解为 30–40A；其余照 5/30/40/50/100A 分档：
 * ≤5A → 10°C，>5–30A → 20°C，>30–40A → 30°C，>40–50A → 40°C，
 * >50–100A → 50°C，>100A → 60°C。边界向上取「含上限」。
 */
export const TEMP_RISE_BANDS: ReadonlyArray<{ maxCurrentA: number; tempRiseC: number }> = [
	{ maxCurrentA: 5, tempRiseC: 10 },
	{ maxCurrentA: 30, tempRiseC: 20 },
	{ maxCurrentA: 40, tempRiseC: 30 },
	{ maxCurrentA: 50, tempRiseC: 40 },
	{ maxCurrentA: 100, tempRiseC: 50 },
	{ maxCurrentA: Number.POSITIVE_INFINITY, tempRiseC: 60 },
];

export const TEMP_RISE_HINT = '≤5A→10°C · 5–30A→20°C · 30–40A→30°C · 40–50A→40°C · 50–100A→50°C · >100A→60°C';

export function isCopperWeight(value: number): boolean {
	return (PCB_COPPER_OPTIONS as readonly number[]).includes(value);
}

export function isAllowedLayerCount(value: number): boolean {
	return (PCB_LAYER_OPTIONS as readonly number[]).includes(value);
}

export function defaultPcbInfo(): FlowPcbInfo {
	return { layers: 2, outerCopperOz: 1, innerCopperOz: 0.5, material: 'FR-4', minTraceMil: DEFAULT_MIN_TRACE_WIDTH_MIL };
}

/** 规范化 PCB 信息；非法层数（例如 3、5 这类大于 1 的奇数）会回退到默认 2 层。 */
export function normalizePcbInfo(raw: unknown): FlowPcbInfo {
	const source: any = raw && typeof raw === 'object' ? raw : {};
	const rawLayers = Number(source.layers);
	const layers = isAllowedLayerCount(rawLayers) ? rawLayers : 2;
	const rawOuter = Number(source.outerCopperOz);
	const rawInner = Number(source.innerCopperOz);
	const outerCopperOz = isCopperWeight(rawOuter) ? rawOuter : 1;
	const innerCopperOz = isCopperWeight(rawInner) ? rawInner : 0.5;
	const material = PCB_MATERIALS.includes(source.material) ? source.material as FlowPcbMaterial : 'FR-4';
	const rawMin = Number(source.minTraceMil);
	const minTraceMil = Number.isFinite(rawMin) && rawMin > 0 ? Math.round(rawMin * 10000) / 10000 : DEFAULT_MIN_TRACE_WIDTH_MIL;
	return { layers, outerCopperOz, innerCopperOz, material, minTraceMil };
}

/** 规范化电源线参数；只保留合法有限值，空对象视为未设置。 */
export function normalizeEdgePower(raw: unknown): FlowEdgePower | undefined {
	if (!raw || typeof raw !== 'object')
		return undefined;
	const source = raw as any;
	const result: FlowEdgePower = {};
	const currentA = Number(source.currentA);
	if (Number.isFinite(currentA) && currentA >= 0)
		result.currentA = currentA;
	const tempRiseC = Number(source.tempRiseC);
	if (Number.isFinite(tempRiseC) && tempRiseC > 0) {
		result.tempRiseC = tempRiseC;
		result.tempRiseManual = source.tempRiseManual !== false;
	}
	else if (source.tempRiseManual === true) {
		result.tempRiseManual = true;
	}
	if (source.standard === 'ipc2221' || source.standard === 'ipc2152')
		result.standard = source.standard;
	return Object.keys(result).length ? result : undefined;
}

/** 按电流档返回默认温升（°C）。负数/非法电流按最小档处理。 */
export function defaultTempRiseForCurrent(currentA: number): number {
	const value = Number.isFinite(currentA) && currentA > 0 ? currentA : 0;
	for (const band of TEMP_RISE_BANDS) {
		if (value <= band.maxCurrentA)
			return band.tempRiseC;
	}
	return 60;
}

export interface TraceWidthCalcInput {
	/** 流经电流（A） */
	currentA: number;
	/** 允许温升（°C），必须大于 0 */
	tempRiseC: number;
	/** 该层实际铜厚（oz） */
	copperOz: number;
	/** 外层（external）或内层（internal） */
	layer: 'outer' | 'inner';
}

function validCalcInput(input: TraceWidthCalcInput): boolean {
	return Number.isFinite(input.currentA)
		&& Number.isFinite(input.tempRiseC)
		&& Number.isFinite(input.copperOz)
		&& input.currentA >= 0
		&& input.tempRiseC > 0
		&& input.copperOz > 0;
}

/**
 * IPC-2221 解析式：I = k · ΔT^0.44 · A^0.725。
 * 求出铜截面积 A（mil²）后，W(mil) = A / (oz × 1.378)。
 * 外层 k=0.048，内层 k=0.024（旧标准的内层降额）。
 */
export function calculateIpc2221WidthMil(input: TraceWidthCalcInput): number | undefined {
	if (!validCalcInput(input))
		return undefined;
	try {
		const k = input.layer === 'inner' ? 0.024 : 0.048;
		const areaMil2 = Math.pow(input.currentA / (k * Math.pow(input.tempRiseC, 0.44)), 1 / 0.725);
		const widthMil = areaMil2 / (input.copperOz * COPPER_MIL_PER_OZ);
		return Number.isFinite(widthMil) ? Math.max(MIN_TRACE_WIDTH_MIL, widthMil) : undefined;
	}
	catch {
		return undefined;
	}
}

const IPC2152_INTERNAL_FITS: ReadonlyArray<{ oz: number; K: number; a: number; b: number; c: number }> = [
	{ oz: 0.5, K: 120, a: 2, b: -1.10, c: -1.52 },
	{ oz: 1, K: 200, a: 1.9, b: -1.10, c: -1.52 },
	{ oz: 2, K: 300, a: 2, b: -1.15, c: -1.52 },
	{ oz: 3, K: 262.5, a: 1.9, b: -1.15, c: -1.52 },
];

function nearestInternalFit(copperOz: number) {
	let best = IPC2152_INTERNAL_FITS[0];
	for (const fit of IPC2152_INTERNAL_FITS) {
		if (Math.abs(fit.oz - copperOz) < Math.abs(best.oz - copperOz))
			best = fit;
	}
	return best;
}

/**
 * IPC-2152（Brooks & Adam 2015 拟合）：ΔT = K · I^a · W^b · Th^c。
 * 外层：K=215.3, a=2, b=-1.15, c=-1.0（适用于所有铜重）；
 * 内层：按最接近的标称铜重选 K/a/b/c（见 IPC2152_INTERNAL_FITS）。
 * 由 ΔT 反解：W = (K · I^a · Th^c / ΔT)^(1/|b|)。
 */
export function calculateIpc2152WidthMil(input: TraceWidthCalcInput): number | undefined {
	if (!validCalcInput(input))
		return undefined;
	try {
		const thicknessMil = input.copperOz * COPPER_MIL_PER_OZ;
		const fit = input.layer === 'inner'
			? nearestInternalFit(input.copperOz)
			: { oz: input.copperOz, K: 215.3, a: 2, b: -1.15, c: -1.0 };
		const numerator = fit.K * Math.pow(input.currentA, fit.a) * Math.pow(thicknessMil, fit.c);
		if (!(numerator >= 0) || !Number.isFinite(numerator))
			return undefined;
		const widthMil = Math.pow(numerator / input.tempRiseC, 1 / Math.abs(fit.b));
		return Number.isFinite(widthMil) ? Math.max(MIN_TRACE_WIDTH_MIL, widthMil) : undefined;
	}
	catch {
		return undefined;
	}
}

export function calculateTraceWidthMil(input: TraceWidthCalcInput, standard: TraceWidthStandard): number | undefined {
	return standard === 'ipc2152'
		? calculateIpc2152WidthMil(input)
		: calculateIpc2221WidthMil(input);
}

export interface TraceWidthParams {
	currentA?: number;
	/** 手动温升（°C）；省略时按 currentA 的默认档 */
	tempRiseC?: number;
	/** 兼容直接传入 PCB 信息字段（layers/outerCopperOz/innerCopperOz/material）或 pcbInfo 对象 */
	pcbInfo?: unknown;
	layers?: number;
	outerCopperOz?: number;
	innerCopperOz?: number;
	material?: string;
	standard?: TraceWidthStandard;
}

export interface TraceWidthResult {
	standard: TraceWidthStandard;
	currentA: number;
	/** 实际参与计算的温升（手动值或默认档） */
	tempRiseC: number;
	tempRiseAuto: boolean;
	defaultTempRiseC: number;
	/** 外层最低线宽（已应用 PCB 最低线宽下限） */
	outerMil?: number;
	/** 内层最低线宽（已应用 PCB 最低线宽下限） */
	innerMil?: number;
	/** 当前层数是否有内层（≥4 层） */
	innerApplicable: boolean;
	pcbInfo: FlowPcbInfo;
}

/** 供编辑器桥接与测试调用：按当前电流/温升/PCB 信息同时给出外层与内层建议。 */
export function calculateTraceWidths(raw: TraceWidthParams = {}): TraceWidthResult {
	const pcbInfo = normalizePcbInfo(raw.pcbInfo ?? raw);
	const currentNumber = Number(raw.currentA);
	const currentA = Number.isFinite(currentNumber) && currentNumber >= 0 ? currentNumber : 1;
	const standard: TraceWidthStandard = raw.standard === 'ipc2152' ? 'ipc2152' : 'ipc2221';
	const defaultTempRiseC = defaultTempRiseForCurrent(currentA);
	const requestedRise = Number(raw.tempRiseC);
	const hasManualRise = Number.isFinite(requestedRise) && requestedRise > 0;
	const tempRiseC = hasManualRise ? requestedRise : defaultTempRiseC;
	const rawOuterMil = calculateTraceWidthMil({
		currentA,
		tempRiseC,
		copperOz: pcbInfo.outerCopperOz,
		layer: 'outer',
	}, standard);
	const rawInnerMil = calculateTraceWidthMil({
		currentA,
		tempRiseC,
		copperOz: pcbInfo.innerCopperOz,
		layer: 'inner',
	}, standard);
	const withMinimum = (width: number | undefined) => width === undefined ? undefined : Math.max(pcbInfo.minTraceMil, width);
	return {
		standard,
		currentA,
		tempRiseC,
		tempRiseAuto: !hasManualRise,
		defaultTempRiseC,
		outerMil: withMinimum(rawOuterMil),
		innerMil: withMinimum(rawInnerMil),
		innerApplicable: pcbInfo.layers >= 4,
		pcbInfo,
	};
}
