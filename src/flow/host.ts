/**
 * 电源预算 / 扩展主线程桥
 *
 * 流程图编辑器运行在 IFrame 里，EDA API 只在扩展主线程可用。
 * 这里把主线程能力暴露成两种通道，供 IFrame 与外部 Agent 使用：
 * 1. 同源直连：IFrame 直接调用 window.parent.powerBudgetHost.invoke(...)
 * 2. postMessage：跨源时的请求/响应通道
 */
import type { FlowGraph, SchematicContext } from './types';
import extensionConfig from '../../extension.json' with { type: 'json' };
import {
	adaptAiSkill,
	analyzeAiSkill,
	cancelAiChatGeneration,
	chatWithAi,
	completeDesignReview,
	confirmAiSkill,
	disableAiSkill,
	getAiCapabilities,
	getAiChatProgress,
	getAiConfig,
	getAiHistory,
	getAiSkills,
	getAiUserProfile,
	getEdaRunnerConfig,
	replaceAiSkill,
	restoreAiSkillOriginal,
	saveAiConfig,
	saveAiHistory,
	saveAiSkills,
	setAiSkillScope,
} from './ai';
import { checkNodeCircuits } from './circuit-check';
import { invokeDatasheetHost } from './datasheet-host';
import { verifyPlanSources } from './datasheets';
import { validateDesignPlan, validatePortBindings } from './design-plan';
import { designReview, recordDesignBlock } from './design-review';
import { diagnoseEda, edaDocument, edaLastRoute, executeEda } from './eda-executor';
import {
	applyFlowGraph,
	applySchematicOperations,
	captureSchematicRestorePoint,
	captureSelection,
	flowchartSchematicState,
	focusCircuit,
	generateFromFlow,
	getContext,
	getStoredFlow,
	importCoreComponentsToSchematic,
	openFlowchartBoardSchematic,
	readFlowFromSchematic,
	readSchematicSnapshot,
	readSelectionState,
	renderCircuitPreview,
	restoreSchematicRestorePoint,
	saveGraph,
	searchDevices,
	status,
	takePendingCircuitBinding,
	validateCircuitBindings,
} from './engine';
import { renameSchematicNets } from './net-rename';
import { applyNodeCircuits, discardNodeCircuitFrames, previewNodeCircuits } from './node-circuit';
import { exportFlowchartPdf } from './pdf';
import { reconcileBinding } from './reconcile-binding';
import { listFlowSamples } from './samples';
import { buildPowerTreeIR } from './semantic';
import {
	openFlowchartFolder,
	openLocalFlowchart,
	saveFlowchartFile,
	saveImportedFlowchart,
	startupAdd,
	startupBind,
	startupLoad,
	startupRemove,
	startupUnbind,
} from './startup';
import { calculateTraceWidths } from './trace-width';

/** 流程图窗口 ID */
const FLOW_WINDOW_ID = 'power-budget-flow-editor';

/** 显示关于对话框（导出命令与编辑器设置里的「关于」按钮共用） */
export function showAbout(): void {
	eda.sys_Dialog.showInformationMessage(
		eda.sys_I18n.text('Power budget flowchart extension v', undefined, undefined, extensionConfig.version),
		eda.sys_I18n.text('About'),
	);
}

/** 收起状态变量：收起后置 true，展开后置 false，供绑定菜单优先判断 */
let flowWindowCollapsed = false;

/** 当前是否处于收起（紧凑栏）状态 */
export function isFlowWindowCollapsed(): boolean {
	return flowWindowCollapsed;
}

/** 流程图窗口布局（持久化到扩展用户配置） */
export interface FlowWindowRect {
	x: number;
	y: number;
	width?: number;
	height?: number;
}

export interface FlowWindowLayout {
	expanded?: FlowWindowRect;
	collapsed?: { x: number; y: number };
	reader?: { x: number; y: number };
}

const LAYOUT_KEY = 'powerBudget.windowLayout';
const DEFAULT_FLOW_RECT: FlowWindowRect = { x: 80, y: 60, width: 1180, height: 720 };
let layoutCache: FlowWindowLayout | null = null;
let lastReportedRect: { x: number; y: number; width: number; height: number } | null = null;
let currentWindowState: 'expanded' | 'collapsed' | 'reader' = 'expanded';
let suppressWindowReportsUntil = 0;

function loadFlowLayout(): FlowWindowLayout {
	if (layoutCache)
		return layoutCache;
	try {
		const raw = (eda as any).sys_Storage.getExtensionUserConfig(LAYOUT_KEY);
		layoutCache = raw && typeof raw === 'object' ? raw as FlowWindowLayout : {};
	}
	catch {
		layoutCache = {};
	}
	return layoutCache;
}

function persistFlowLayout(): void {
	try {
		void (eda as any).sys_Storage.setExtensionUserConfig(LAYOUT_KEY, loadFlowLayout());
	}
	catch {
		// 存储不可用时仅当前会话有效
	}
}

/** 保证有展开布局（首次打开使用默认位置），返回展开布局 */
export function prepareFlowWindowLayout(): FlowWindowRect {
	const layout = loadFlowLayout();
	if (!layout.expanded)
		layout.expanded = { ...DEFAULT_FLOW_RECT };
	layout.expanded.width = layout.expanded.width && layout.expanded.width > 200 ? layout.expanded.width : DEFAULT_FLOW_RECT.width;
	layout.expanded.height = layout.expanded.height && layout.expanded.height > 120 ? layout.expanded.height : DEFAULT_FLOW_RECT.height;
	persistFlowLayout();
	return layout.expanded;
}

/**
 * iframe 位置上报：只按拖动/缩放的相对增量更新布局。
 * 不再用内容区坐标做绝对换算，避免标题栏偏移在反复展开/收起时累积。
 */
function handleWindowRect(raw: any, collapsed: boolean): void {
	if (!raw || typeof raw.x !== 'number' || typeof raw.y !== 'number')
		return;
	const rect = { x: raw.x, y: raw.y, width: Number(raw.width) || 0, height: Number(raw.height) || 0 };
	const state = collapsed ? 'collapsed' : currentWindowState === 'reader' ? 'reader' : 'expanded';
	const layout = loadFlowLayout();

	if (!lastReportedRect || state !== currentWindowState) {
		currentWindowState = state;
		lastReportedRect = rect;
		return;
	}
	if (Date.now() < suppressWindowReportsUntil) {
		lastReportedRect = rect;
		return;
	}

	const previous = lastReportedRect;
	lastReportedRect = rect;
	const dx = rect.x - previous.x;
	const dy = rect.y - previous.y;
	const sizeChanged = Math.abs(rect.width - previous.width) >= 1 || Math.abs(rect.height - previous.height) >= 1;
	if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !sizeChanged)
		return;

	if (state === 'collapsed') {
		if (layout.collapsed) {
			layout.collapsed.x += Math.round(dx);
			layout.collapsed.y += Math.round(dy);
			persistFlowLayout();
		}
		return;
	}
	if (state === 'reader') {
		if (layout.reader) {
			layout.reader.x += Math.round(dx);
			layout.reader.y += Math.round(dy);
			persistFlowLayout();
		}
		return;
	}

	const expanded = layout.expanded;
	if (!expanded)
		return;
	expanded.x += Math.round(dx);
	expanded.y += Math.round(dy);
	if (rect.width > 200 && rect.height > 120 && sizeChanged) {
		expanded.width = Math.round(rect.width);
		expanded.height = Math.round(rect.height);
	}
	persistFlowLayout();
}

/** 应用窗口位置/尺寸；应用后短暂忽略上报，等 iframe 稳定后再继续按增量跟踪 */
async function applyWindowRect(target: FlowWindowRect, state: 'expanded' | 'collapsed' | 'reader'): Promise<boolean> {
	const params: Record<string, number> = {};
	if (Number.isFinite(target.width))
		params.width = Number(target.width);
	if (Number.isFinite(target.height))
		params.height = Number(target.height);
	if (Number.isFinite(target.x) && Number.isFinite(target.y)) {
		params.x = Number(target.x);
		params.y = Number(target.y);
	}
	currentWindowState = state;
	lastReportedRect = null;
	suppressWindowReportsUntil = Date.now() + 600;
	const applied = Boolean(await (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, params));
	if (applied)
		flowWindowCollapsed = state === 'collapsed';
	return applied;
}

/** 把流程图窗口从隐藏/收起状态恢复为原尺寸（有保存的展开位置时回到该位置） */
export async function expandFlowWindow(): Promise<boolean> {
	try {
		let shown = false;
		try {
			shown = Boolean(await (eda as any).sys_IFrame.showIFrame(FLOW_WINDOW_ID));
		}
		catch {
			shown = false;
		}
		if (!shown)
			return false;
		const expanded = prepareFlowWindowLayout();
		const target: FlowWindowRect = {
			x: expanded.x,
			y: expanded.y,
			width: expanded.width ?? DEFAULT_FLOW_RECT.width,
			height: expanded.height ?? DEFAULT_FLOW_RECT.height,
		};
		const resized = await applyWindowRect(target, 'expanded');
		if (!resized) {
			// 某些宿主在最小化状态下不接受 resize，先隐藏再显示以恢复普通窗口状态
			try {
				await (eda as any).sys_IFrame.hideIFrame(FLOW_WINDOW_ID);
				await (eda as any).sys_IFrame.showIFrame(FLOW_WINDOW_ID);
				return await applyWindowRect(target, 'expanded');
			}
			catch {
				return false;
			}
		}
		return true;
	}
	catch {
		return false;
	}
}

const editorTasks = new Set([
	'generate',
	'importCoreComponents',
	'captureSelection',
	'readSchematicSnapshot',
	'applySchematicOperations',
	'checkNodeCircuits',
	'applyNodeCircuits',
	'previewNodeCircuits',
	'discardNodeCircuitFrames',
	'renameSchematicNets',
	'reconcileBinding',
]);

/** Only EDA work goes through the selected transport. Graph, UI and settings stay local. */
export async function invoke(method: string, params?: Record<string, any>): Promise<any> {
	if (method === 'edaDocument')
		return edaDocument();
	if (method === 'edaLastRoute')
		return edaLastRoute();
	if (method === 'edaConnection')
		return diagnoseEda(getEdaRunnerConfig(params?.mcp));
	if (editorTasks.has(method)) {
		const target = params?.context;
		const expected = target?.projectId && target?.pageUuid ? { projectId: target.projectId, documentUuid: target.pageUuid, documentType: 1 } : undefined;
		const config = getEdaRunnerConfig();
		return executeEda(config, method, expected, async () => {
			if (config.enabled && config.token) {
				const doc = await edaDocument();
				if (!doc || doc.documentType !== 1 || (expected && (doc.documentUuid !== expected.documentUuid || doc.projectId !== expected.projectId)))
					throw new Error('请激活目标原理图页后操作，未跨页执行');
			}
			return invokeNative(method, params);
		}, expected ? { remote: { method, params }, timeoutMs: 600000 } : {});
	}
	return invokeNative(method, params);
}

async function invokeNative(method: string, params?: Record<string, any>): Promise<any> {
	switch (method) {
		case 'about':
			return showAbout();

		case 'status': {
			try {
				return await status();
			}
			catch (error) {
				const doc = await edaDocument();
				if (doc?.documentType !== 3)
					throw error;
				return { context: { projectId: doc.projectId, projectName: doc.projectName }, revision: 0, pcbOnly: true };
			}
		}

		case 'context':
			return getContext();

		case 'sync': {
			const graph = await readFlowFromSchematic(undefined, params?.graph);
			if (graph.meta?.projectId)
				await saveGraph(graph.meta.projectId, graph);
			return graph;
		}

		case 'generate': {
			const graph = params?.graph as FlowGraph | undefined;
			if (!graph || !Array.isArray(graph.nodes))
				throw new Error('缺少流程图数据');
			const targetContext = params?.context && typeof params.context === 'object' && !Array.isArray(params.context)
				? params.context as SchematicContext
				: undefined;
			const context = targetContext ?? await getContext();
			return generateFromFlow(graph, context);
		}

		case 'search':
			return searchDevices(String(params?.keyword ?? ''), Number(params?.limit ?? 20));

		case 'importCoreComponents': {
			const graph = params?.graph as FlowGraph | undefined;
			if (!graph || !Array.isArray(graph.nodes))
				throw new Error('缺少流程图数据');
			const targetContext = params?.context && typeof params.context === 'object' && !Array.isArray(params.context)
				? params.context as SchematicContext
				: undefined;
			return importCoreComponentsToSchematic(graph, targetContext);
		}

		case 'save': {
			const graph = params?.graph as FlowGraph | undefined;
			const projectId = String(params?.projectId ?? graph?.meta?.projectId ?? '');
			if (!graph || !projectId)
				throw new Error('缺少流程图或工程标识');
			if (!await saveGraph(projectId, graph))
				throw new Error('扩展配置未能保存流程图快照');
			return true;
		}

		case 'load':
			return getStoredFlow();

		case 'applyFlow':
			return applyFlowGraph(params?.graph, {
				mode: params?.mode,
				removeNodes: Array.isArray(params?.removeNodes) ? params.removeNodes : undefined,
			});

		case 'captureSelection':
			return captureSelection();

		case 'readSelectionState':
			return readSelectionState();

		case 'flowchartSchematicState':
			return flowchartSchematicState({ scope: params?.scope, refs: params?.refs });

		case 'openFlowchartBoardSchematic':
			return openFlowchartBoardSchematic({
				scope: params?.scope,
				refs: params?.refs,
				targetPageUuid: params?.targetPageUuid,
			});

		case 'focusCircuit':
			return focusCircuit(Array.isArray(params?.primitiveIds) ? params.primitiveIds : [], {
				bbox: params?.bbox,
				hideWindow: Boolean(params?.hideWindow),
				schematicUuid: params?.schematicUuid,
				schematicName: params?.schematicName,
				pageUuid: params?.pageUuid,
				pageName: params?.pageName,
				scope: params?.scope,
			});

		case 'renderCircuitPreview':
			if (!params?.bbox)
				throw new Error('缺少预览区域');
			return renderCircuitPreview(params.bbox, {
				schematicUuid: params?.schematicUuid,
				schematicName: params?.schematicName,
				pageUuid: params?.pageUuid,
				pageName: params?.pageName,
				scope: params?.scope,
			});

		case 'validateCircuitBindings':
			return validateCircuitBindings(params?.refs, params?.scope);

		case 'takePendingBind':
			return takePendingCircuitBinding();

		case 'collapseWindow': {
			const expanded = prepareFlowWindowLayout();
			const layout = loadFlowLayout();
			if (!layout.collapsed)
				layout.collapsed = { x: expanded.x, y: expanded.y };
			persistFlowLayout();
			return applyWindowRect({ x: layout.collapsed.x, y: layout.collapsed.y, width: 380, height: 44 }, 'collapsed');
		}

		case 'enterReaderWindow': {
			const expanded = prepareFlowWindowLayout();
			const layout = loadFlowLayout();
			if (!layout.reader)
				layout.reader = { x: expanded.x, y: expanded.y };
			persistFlowLayout();
			return applyWindowRect({ x: layout.reader.x, y: layout.reader.y, width: 600, height: 425 }, 'reader');
		}

		case 'restoreWindow': {
			const expanded = prepareFlowWindowLayout();
			return applyWindowRect({
				x: expanded.x,
				y: expanded.y,
				width: expanded.width ?? DEFAULT_FLOW_RECT.width,
				height: expanded.height ?? DEFAULT_FLOW_RECT.height,
			}, 'expanded');
		}

		case 'resetWindowPositions': {
			if (flowWindowCollapsed)
				return false;
			const layout = loadFlowLayout();
			const position = { x: DEFAULT_FLOW_RECT.x, y: DEFAULT_FLOW_RECT.y };
			const expanded = { ...DEFAULT_FLOW_RECT, ...layout.expanded, ...position };
			if (!await applyWindowRect(expanded, 'expanded'))
				return false;
			layout.expanded = expanded;
			layout.collapsed = position;
			persistFlowLayout();
			return true;
		}

		case 'saveWindowRect':
			handleWindowRect(params?.rect, Boolean(params?.collapsed));
			return true;

		case 'setWindowTitle':
			return (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, { title: String(params?.title || '电源预算 | 电源树驱动的硬件开发工具') });

		case 'expandWindow':
			return expandFlowWindow();

		case 'openLocalFlow':
			return openLocalFlowchart();

		case 'openFlowFolder':
			return openFlowchartFolder();

		case 'saveFlowFile':
			return saveFlowchartFile(params as { path?: string; title?: string; content: string });

		case 'saveImportedFlow':
			return saveImportedFlowchart(params as { title?: string; content: string });

		case 'startupLoad':
			return startupLoad();

		case 'startupBind':
			return startupBind(params?.flowcharts);

		case 'startupUnbind':
			return startupUnbind();

		case 'startupAdd':
			return startupAdd(params?.flowchart ?? params);

		case 'startupRemove':
			return startupRemove(params?.flowchart ?? params);

		case 'showMessage':
			(eda as any).sys_Dialog.showInformationMessage(
				String(params?.message ?? ''),
				String(params?.title ?? '电源预算'),
			);
			return true;

		case 'confirm':
			return await new Promise<boolean>((resolve) => {
				let settled = false;
				const done = (value: boolean) => {
					if (settled)
						return;
					settled = true;
					resolve(Boolean(value));
				};
				try {
					const dialog = (eda as any).sys_Dialog;
					const result = dialog.showConfirmationMessage(
						String(params?.message ?? ''),
						String(params?.title ?? '电源预算'),
						String(params?.confirmText ?? '确定'),
						String(params?.cancelText ?? '取消'),
						(value: boolean) => done(value),
					);
					if (typeof result === 'boolean')
						done(result);
					if (result && typeof result.then === 'function') {
						result.then((value: any) => {
							if (typeof value === 'boolean')
								done(value);
						}).catch(() => done(false));
					}
				}
				catch {
					done(false);
				}
			});

		case 'exportPdf':
			return exportFlowchartPdf(params ?? {});

		case 'traceWidth':
			return calculateTraceWidths(params ?? {});

		case 'aiGetConfig':
			return getAiConfig();

		case 'aiGetUserProfile':
			return getAiUserProfile();

		case 'aiSaveConfig':
			return saveAiConfig(params ?? {});

		case 'aiChat':
			return chatWithAi(params ?? {});

		case 'aiChatProgress':
			return getAiChatProgress(params?.requestId);

		case 'aiChatCancel':
			return cancelAiChatGeneration(params?.requestId);

		case 'aiGetHistory':
			return getAiHistory(params ?? {});

		case 'aiSaveHistory':
			return saveAiHistory(params ?? {});

		case 'aiGetSkills':
			return getAiSkills();

		case 'aiSaveSkills':
			return saveAiSkills(params ?? {});

		case 'aiSetSkillScope':
			return setAiSkillScope(params ?? {});

		case 'aiAnalyzeSkill':
			return analyzeAiSkill(params ?? {});

		case 'aiAdaptSkill':
			return adaptAiSkill(params ?? {});

		case 'aiConfirmSkill':
			return confirmAiSkill(params ?? {});

		case 'aiDisableSkill':
			return disableAiSkill(params ?? {});

		case 'aiReplaceSkill':
			return replaceAiSkill(params ?? {});

		case 'aiRestoreSkillOriginal':
			return restoreAiSkillOriginal(params ?? {});

		case 'datasheet':
			return invokeDatasheetHost(params ?? {}, getAiCapabilities());

		case 'getFlowSamples':
			return listFlowSamples();

		case 'designBrief':
			return buildPowerTreeIR(params?.graph, params?.selectedNodeIds, params?.calcById);
		case 'designReview':
			return designReview({ ...params, schematicRead: getAiCapabilities().schematicRead }, completeDesignReview);
		case 'validatePorts':
			validatePortBindings(params?.graph);
			return true;
		case 'reconcileBinding':
			return reconcileBinding(params?.graph, params?.nodeId, params?.context, params?.choice);
		case 'checkNodeCircuits': {
			const target = params?.context;
			if (!target?.projectId || !target.pageUuid || !Array.isArray(params?.nodes) || !params.nodes.length || params.nodes.length > 40)
				throw new Error('请选择同一原理图页的 1–40 个已绑定节点');
			const current = await getContext();
			if (target.projectId !== current.projectId || target.pageUuid !== current.pageUuid || (target.schematicUuid && target.schematicUuid !== current.schematicUuid))
				throw new Error('原理图检查目标已变化，请重新打开对应图页');
			return checkNodeCircuits(params.nodes, current);
		}

		case 'validateNodeCircuitPlan': {
			if (params?.phase !== 'circuit')
				throw new Error('仅支持补绘方案预检');
			validateDesignPlan(params.graph, params.modules, 'circuit', params.selectedNodeIds, { allowIncomplete: params.allowIncomplete === true });
			return true;
		}

		case 'applyNodeCircuits': {
			const caps = getAiCapabilities();
			if (params?.contextType !== 'fullAccess' || !caps.deviceSearch || !caps.schematicGenerate || !caps.schematicRead
				|| !['cores', 'circuit'].includes(params?.phase) || (params?.phase === 'circuit' && !caps.schematicModify)) {
				throw new Error('请切换至完全权限并启用元件库搜索、原理图读取及对应的生成/修改能力');
			}
			const current = await getContext();
			const target = params.context;
			if (!target || current.projectId !== target.projectId || current.schematicUuid !== target.schematicUuid || current.pageUuid !== target.pageUuid)
				throw new Error('当前工程或图页与确认目标不一致，请重新确认');
			try {
				validateDesignPlan(params.graph, params.modules, params.phase, params.selectedNodeIds, { allowIncomplete: params.allowIncomplete === true });
				await verifyPlanSources(current.projectId, params.modules);
				return await applyNodeCircuits(params.graph, params.modules, current, params.phase, { allowIncomplete: params.allowIncomplete === true });
			}
			catch (error) {
				if (Array.isArray(params.modules) && params.graph?.nodes && params.modules.length <= 40) {
					const ids = params.modules.map((m: any) => m?.nodeId).filter(Boolean);
					if (ids.length)
						await recordDesignBlock(params.graph, ids, current, String((error as Error)?.message || error)).catch(() => {});
				}
				throw error;
			}
		}

		case 'previewNodeCircuits': {
			const caps = getAiCapabilities();
			if (params?.contextType !== 'fullAccess' || !caps.deviceSearch || !caps.schematicGenerate || !caps.schematicRead || !caps.schematicModify)
				throw new Error('请切换至完全权限并启用元件库搜索、原理图读取及生成/修改能力');
			const current = await getContext();
			const target = params.context;
			if (!target || current.projectId !== target.projectId || current.schematicUuid !== target.schematicUuid || current.pageUuid !== target.pageUuid)
				throw new Error('当前工程或图页与确认目标不一致，请重新确认');
			try {
				validateDesignPlan(params.graph, params.modules, 'circuit', params.selectedNodeIds);
				await verifyPlanSources(current.projectId, params.modules);
				return await previewNodeCircuits(params.graph, params.modules, current);
			}
			catch (error) {
				if (Array.isArray(params.modules) && params.graph?.nodes && params.modules.length <= 40) {
					const ids = params.modules.map((m: any) => m?.nodeId).filter(Boolean);
					if (ids.length)
						await recordDesignBlock(params.graph, ids, current, String((error as Error)?.message || error)).catch(() => {});
				}
				throw error;
			}
		}

		case 'discardNodeCircuitFrames': {
			const current = await getContext();
			const target = params?.context;
			if (!target || current.projectId !== target.projectId || current.schematicUuid !== target.schematicUuid || current.pageUuid !== target.pageUuid)
				throw new Error('当前工程或图页已变化，无法移除预画框');
			return await discardNodeCircuitFrames(params?.rectangleIds || [], params?.textIds || [], current);
		}

		case 'readSchematicSnapshot':
			return readSchematicSnapshot();
		case 'captureSchematicRestorePoint':
			return captureSchematicRestorePoint(
				params?.context && typeof params.context === 'object' && !Array.isArray(params.context)
					? params.context as SchematicContext
					: undefined,
			);
		case 'restoreSchematicRestorePoint':
			return restoreSchematicRestorePoint(params?.restorePoint);
		case 'renameSchematicNets': {
			const caps = getAiCapabilities();
			const target = params?.context;
			if (params?.contextType !== 'fullAccess' || !caps.schematicRead || !caps.schematicModify || params?.selectedNodeIds != null)
				throw new Error('跨节点改名需要完全权限、原理图读写能力和整树范围');
			const current = await getContext();
			if (!target?.projectId || current.projectId !== target.projectId || current.schematicUuid !== target.schematicUuid || current.pageUuid !== target.pageUuid)
				throw new Error('改名目标已改变，未写入');
			return renameSchematicNets(current, params.renames, params.wires);
		}

		case 'applySchematicOperations':
			return applySchematicOperations(
				params?.operations,
				params?.context && typeof params.context === 'object' && !Array.isArray(params.context)
					? params.context as SchematicContext
					: undefined,
			);

		case 'openSchematic': {
			const context = await getContext();
			const tabId = await (eda as any).dmt_EditorControl.openDocument(context.pageUuid);
			return Boolean(tabId);
		}

		case 'ping':
			return { ok: true, version: '0.3.10' };

		default:
			throw new Error(`未知的桥接方法：${method}`);
	}
}

let bridgeReady = false;

/** 注册桥接通道（幂等） */
export function ensureBridge(): void {
	if (bridgeReady)
		return;
	bridgeReady = true;

	const global = globalThis as any;
	global.powerBudgetHost = { invoke, version: '0.3.10' };

	try {
		global.addEventListener('message', (event: MessageEvent) => {
			const data = event.data;
			if (!data || data.__powerBudget !== 1 || data.kind !== 'request')
				return;
			const source = event.source as WindowProxy | null;
			const reply = (payload: Record<string, any>) => {
				try {
					source?.postMessage({ __powerBudget: 1, kind: 'response', id: data.id, ...payload }, '*');
				}
				catch {
					// 源窗口已关闭时忽略
				}
			};
			invoke(data.method, data.params)
				.then(value => reply({ ok: true, value }))
				.catch(error => reply({ ok: false, error: String(error?.message ?? error) }));
		});
	}
	catch {
		// 宿主禁止消息通道时，仍保留同源直连
	}
}
