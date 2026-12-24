/**
 * 入口文件 / Entry File
 *
 * 本扩展把「电源树流程图」与嘉立创 EDA 原理图打通：
 * - 流程图 → 原理图：按节点放置器件、电源符号与导线；
 * - 原理图 → 流程图：回读器件属性与网表，重建节点与连线；
 * - 元件库检索：为节点绑定器件。
 *
 * 所有能力同时导出为函数；外部 Agent 通过嘉立创 MCP 或 CLI 调用 external.powerBudget.*：
 *   lceda-pro invoke --session <id> --code "return await external.powerBudget.getFlow();"
 */

import type { AiSkillRecord } from './flow/ai';
import type { CircuitBoardScope } from './flow/engine';
import type { DeviceSummary, FlowGraph, GenerateResult, SchematicContext, SchematicOperationsResult, SchematicSnapshot } from './flow/types';
import extensionConfig from '../extension.json' with { type: 'json' };
import { getAiSkills, saveAiSkills } from './flow/ai';
import {
	applyFlowGraph,
	applySchematicOperations,
	captureSelection,
	focusCircuit,
	generateFromFlow,
	getContext,
	getStoredFlow,
	readFlowFromSchematic,
	readSchematicSnapshot,
	readStoredGraph,
	saveGraph,
	searchDevices,
	setPendingCircuitBinding,
	status,
} from './flow/engine';
import { registerPowerBudgetExternalApi } from './flow/external-api';
import { ensureBridge, expandFlowWindow, isFlowWindowCollapsed, prepareFlowWindowLayout, showAbout } from './flow/host';

/** 扩展激活时注册主线程桥，供 IFrame 与外部 Agent 使用 */
export function activate(): void {
	ensureBridge();
	registerPowerBudgetExternalApi();
}

// 尽量在入口模块加载时即注册 external.powerBudget.*（部分启动路径不会立刻调用 activate）。
try {
	registerPowerBudgetExternalApi();
}
catch {
	// activate 会再次尝试。
}

export function about(): void {
	showAbout();
}

/** 依据持久化的展开位置构造打开参数 */
function flowWindowOpenArgs(title: string): { width: number; height: number; options: any } {
	const expanded = prepareFlowWindowLayout();
	const width = expanded.width && expanded.width > 200 ? expanded.width : 1180;
	const height = expanded.height && expanded.height > 120 ? expanded.height : 720;
	const options: any = {
		title,
		minimizeButton: false,
		minimizeStyle: 'constricted',
		maximizeButton: false,
		grayscaleMask: false,
		x: expanded.x,
		y: expanded.y,
	};
	return { width, height, options };
}

const FLOW_WINDOW_ID = 'power-budget-flow-editor';
const FLOW_WINDOW_STATE_KEY = '__powerBudgetFlowWindowVersion';

/**
 * EDA 可能在每次菜单点击时重新执行入口脚本，模块级变量不可靠；
 * 用 globalThis 记录上次成功打开窗口的扩展版本，版本变化（扩展更新）时才清理旧窗口。
 */
function flowWindowNeedsFreshOpen(): boolean {
	try {
		return (globalThis as any)[FLOW_WINDOW_STATE_KEY] !== extensionConfig.version;
	}
	catch {
		return true;
	}
}

function markFlowWindowOpened(): void {
	try {
		(globalThis as any)[FLOW_WINDOW_STATE_KEY] = extensionConfig.version;
	}
	catch {
		// 无法写入全局标记时仍允许打开
	}
}

/**
 * 打开流程图窗口。
 * EDA 4.1.128 的 sys_IFrame.isIFrameAlreadyExist 不可靠（窗口真实存在时也会返回 false），
 * 且扩展更新后旧版本遗留的同 ID 窗口会残留为隐藏窗口，导致 openIFrame 返回 true 但界面无反应。
 * 因此版本变化后的首次打开先清理残留窗口，打开后再显式 show 并恢复展开尺寸。
 */
async function showFlowWindow(): Promise<void> {
	ensureBridge();
	const args = flowWindowOpenArgs('电源预算 | 电源树驱动的硬件开发工具');
	const open = (): Promise<boolean> => eda.sys_IFrame.openIFrame(
		'/iframe/index.html',
		args.width,
		args.height,
		FLOW_WINDOW_ID,
		args.options,
	);
	if (flowWindowNeedsFreshOpen()) {
		try {
			await eda.sys_IFrame.closeIFrame(FLOW_WINDOW_ID);
		}
		catch {}
		await new Promise(resolve => setTimeout(resolve, 400));
	}
	let opened = await open();
	if (!opened) {
		try {
			await eda.sys_IFrame.closeIFrame(FLOW_WINDOW_ID);
		}
		catch {}
		await new Promise(resolve => setTimeout(resolve, 400));
		opened = await open();
	}
	if (!opened)
		throw new Error('无法打开电源预算流程图编辑器');
	markFlowWindowOpened();
	try {
		await eda.sys_IFrame.showIFrame(FLOW_WINDOW_ID);
	}
	catch {}
	await expandFlowWindow();
}

export async function openFlowEditor(): Promise<void> {
	try {
		await showFlowWindow();
	}
	catch (error) {
		try {
			eda.sys_Dialog.showInformationMessage(
				`无法打开流程图编辑器：${String((error as Error)?.message || error)}`,
				'电源预算',
			);
		}
		catch {
			// 对话框不可用时仍向上抛错
		}
		throw error;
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
		`已从原理图读回 ${graph.nodes.length} 个节点、${graph.edges.length} 条连线。\n点击「启动电源预算」即可查看与继续编辑。`,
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
			'还没有可生成的流程图。请先点击「启动电源预算」，为节点绑定器件后点击「生成到原理图」。',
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

/** 兼容入口：把原理图当前选区带入流程图节点绑定模式（不再注册为 EDA 菜单项） */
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
	await showFlowWindow();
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

/** 读取当前原理图页快照（器件、引脚/网络、导线、网络标记），供 Agent 阅读原理图 */
export async function powerBudgetReadSchematicSnapshot(): Promise<SchematicSnapshot> {
	ensureBridge();
	return readSchematicSnapshot();
}

/** 按操作列表修改当前原理图（Source API）：支持增删改器件、换型、增删导线与网络标记 */
export async function powerBudgetApplySchematicOperations(operations: unknown[]): Promise<SchematicOperationsResult> {
	ensureBridge();
	return applySchematicOperations(operations);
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
	options?: {
		bbox?: { minX: number; minY: number; maxX: number; maxY: number };
		hideWindow?: boolean;
		schematicUuid?: string;
		schematicName?: string;
		pageUuid?: string;
		pageName?: string;
		scope?: CircuitBoardScope;
	},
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
		throw new Error('没有可生成的流程图：请先在「启动电源预算」中保存，或通过参数传入流程图 JSON');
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

/** 读取配置中的自定义 Skills（仅在 fullAccess 上下文注入给内置 AI） */
export function powerBudgetGetAiSkills(): AiSkillRecord[] {
	return getAiSkills();
}

/** 导入/更新配置中的自定义 Skills；skills 为 {source,content} 或已规范化的 Skill 数组 */
export async function powerBudgetSaveAiSkills(skills: unknown[]): Promise<AiSkillRecord[]> {
	return saveAiSkills({ skills });
}
