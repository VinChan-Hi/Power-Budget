/**
 * 入口文件 / Entry File
 *
 * 本扩展把「电源树流程图」与嘉立创 EDA 原理图打通：
 * - 流程图 → 原理图：按节点放置器件、电源符号与导线；
 * - 原理图 → 流程图：回读器件属性与网表，重建节点与连线；
 * - 元件库检索：为节点绑定器件。
 *
 * 所有能力同时导出为函数，CLI / Agent 可直接调用：
 *   lceda-pro invoke --session <id> --ext-uuid <uuid> --fn powerBudgetSync
 */
import type { DeviceSummary, FlowGraph, GenerateResult, SchematicContext } from './flow/types';
import extensionConfig from '../extension.json' with { type: 'json' };
import {
	applyFlowGraph,
	captureSelection,
	focusCircuit,
	generateFromFlow,
	getContext,
	getStoredFlow,
	readFlowFromSchematic,
	readStoredGraph,
	saveGraph,
	searchDevices,
	setPendingCircuitBinding,
	status,
} from './flow/engine';
import { ensureBridge, expandFlowWindow, getFlowLayout, isFlowWindowCollapsed, noteWindowPosition } from './flow/host';

/** 扩展激活时注册主线程桥，供 IFrame 与外部 Agent 使用 */
export function activate(): void {
	ensureBridge();
}

export function about(): void {
	eda.sys_Dialog.showInformationMessage(
		eda.sys_I18n.text('Power budget flowchart extension v', undefined, undefined, extensionConfig.version),
		eda.sys_I18n.text('About'),
	);
}

/** 依据持久化的展开位置构造打开参数 */
function flowWindowOpenArgs(title: string): { width: number; height: number; options: any } {
	const expanded = getFlowLayout().expanded;
	const width = expanded?.width && expanded.width > 200 ? expanded.width : 1180;
	const height = expanded?.height && expanded.height > 120 ? expanded.height : 720;
	const options: any = {
		title,
		minimizeButton: false,
		minimizeStyle: 'constricted',
		maximizeButton: false,
		grayscaleMask: false,
	};
	if (expanded && Number.isFinite(expanded.x) && Number.isFinite(expanded.y)) {
		options.x = expanded.x;
		options.y = expanded.y;
		noteWindowPosition(expanded.x, expanded.y);
	}
	return { width, height, options };
}

export async function openFlowEditor(): Promise<void> {
	ensureBridge();
	const args = flowWindowOpenArgs('电源树驱动的硬件开发');
	const opened = await eda.sys_IFrame.openIFrame(
		'/iframe/index.html',
		args.width,
		args.height,
		'power-budget-flow-editor',
		args.options,
	);
	if (!opened) {
		await expandFlowWindow();
		if (!(await eda.sys_IFrame.isIFrameAlreadyExist('power-budget-flow-editor')))
			throw new Error('无法打开电源预算流程图编辑器');
	}
}

/* ------------------------------------------------------------------ */
/* 菜单命令                                                           */
/* ------------------------------------------------------------------ */

/** 菜单：从原理图同步到流程图 */
export async function syncFromSchematicMenu(): Promise<void> {
	ensureBridge();
	const graph = await readFlowFromSchematic();
	if (graph.meta?.projectId)
		await saveGraph(graph.meta.projectId, graph);
	eda.sys_Dialog.showInformationMessage(
		`已从原理图读回 ${graph.nodes.length} 个节点、${graph.edges.length} 条连线。\n打开「流程图编辑器」即可查看与继续编辑。`,
		'电源预算 · 原理图 → 流程图',
	);
}

/** 菜单：把上一次保存的流程图生成到原理图 */
export async function generateSchematicMenu(): Promise<void> {
	ensureBridge();
	const context = await getContext();
	const graph = await readStoredGraph(context.projectId);
	if (!graph || !graph.nodes.length) {
		eda.sys_Dialog.showInformationMessage(
			'还没有可生成的流程图。请先打开「流程图编辑器」，为节点绑定器件后点击「生成到原理图」。',
			'电源预算 · 流程图 → 原理图',
		);
		return;
	}
	const result = await generateFromFlow(graph, context);
	eda.sys_Dialog.showInformationMessage(
		`已在 ${context.schematicName} / ${context.pageName} 生成 ${result.created.length} 个器件，跳过 ${result.skipped.length} 个节点。`,
		'电源预算 · 流程图 → 原理图',
	);
}

/** 菜单：把原理图当前选区绑定到流程图节点 */
export async function bindCircuitToFlowMenu(): Promise<void> {
	ensureBridge();
	// 收起状态下先展开，再读选区，避免窗口恢复被选区读取拖慢
	const wasCollapsed = isFlowWindowCollapsed();
	if (wasCollapsed)
		await expandFlowWindow();

	const selection = await captureSelection();
	if (!selection.count) {
		eda.sys_Dialog.showInformationMessage(
			'请先在原理图中选中一段电路（可框选器件，或选中一个矩形框）再执行。',
			'电源预算 · 绑定选中电路',
		);
		return;
	}
	setPendingCircuitBinding(selection);
	const args = flowWindowOpenArgs('电源树驱动的硬件开发');
	const opened = await eda.sys_IFrame.openIFrame(
		'/iframe/index.html',
		args.width,
		args.height,
		'power-budget-flow-editor',
		args.options,
	);
	// 窗口已存在时 openIFrame 可能返回 true，不能依赖返回值判断是否需要展开
	if (!opened)
		await expandFlowWindow();
}

/* ------------------------------------------------------------------ */
/* Agent / CLI 接口                                                   */
/* ------------------------------------------------------------------ */

/** 查询当前工程、原理图上下文与流程图规模 */
export async function powerBudgetStatus(): Promise<{
	context: SchematicContext;
	nodeCount: number;
	bindingCount: number;
}> {
	return status();
}

/** 从原理图回读流程图（原理图 → 流程图） */
export async function powerBudgetSync(): Promise<FlowGraph> {
	ensureBridge();
	return readFlowFromSchematic();
}

/**
 * Agent 写入流程图（只写扩展存储，不改原理图）。
 * mode=merge 时按节点 id 合并，removeNodes 可剪枝。
 */
export async function powerBudgetApplyFlow(
	graph: FlowGraph,
	options?: { mode?: 'replace' | 'merge'; removeNodes?: string[] },
): Promise<{ revision: number; nodes: number; edges: number; added: string[]; updated: string[]; removed: string[] }> {
	ensureBridge();
	return applyFlowGraph(graph, options);
}

/** 读取已保存的流程图与修订号，供 Agent 在已有树上继续剪枝/加叶 */
export async function powerBudgetGetFlow(): Promise<{ graph?: FlowGraph; revision: number }> {
	ensureBridge();
	return getStoredFlow();
}

/** 读取原理图当前选区（图元 ID 与位号），用于把节点绑定到一段电路 */
export async function powerBudgetCaptureSelection() {
	ensureBridge();
	return captureSelection();
}

/** 在原理图中选中节点绑定的电路；传 bbox 时按区域适应缩放 */
export async function powerBudgetFocusCircuit(
	primitiveIds: string[],
	options?: { bbox?: { minX: number; minY: number; maxX: number; maxY: number }; hideWindow?: boolean; schematicName?: string; pageName?: string },
): Promise<boolean> {
	ensureBridge();
	return focusCircuit(primitiveIds, options);
}

/** 按流程图生成原理图（流程图 → 原理图）；不传参数时使用上次保存的流程图 */
export async function powerBudgetGenerate(graph?: FlowGraph): Promise<GenerateResult> {
	ensureBridge();
	const context = await getContext();
	const target = graph ?? await readStoredGraph(context.projectId);
	if (!target || !Array.isArray(target.nodes) || !target.nodes.length)
		throw new Error('没有可生成的流程图：请先在流程图编辑器中保存，或通过参数传入流程图 JSON');
	return generateFromFlow(target, context);
}

/** 检索元件库 */
export async function powerBudgetSearchDevices(keyword: string, limit?: number): Promise<DeviceSummary[]> {
	return searchDevices(keyword, limit ?? 20);
}

/** 打开当前工程的原理图图页 */
export async function powerBudgetOpenSchematic(): Promise<boolean> {
	const context = await getContext();
	const tabId = await (eda as any).dmt_EditorControl.openDocument(context.pageUuid);
	return Boolean(tabId);
}
