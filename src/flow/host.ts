/**
 * 电源预算 / 扩展主线程桥
 *
 * 流程图编辑器运行在 IFrame 里，EDA API 只在扩展主线程可用。
 * 这里把主线程能力暴露成两种通道，供 IFrame 与外部 Agent 使用：
 * 1. 同源直连：IFrame 直接调用 window.parent.powerBudgetHost.invoke(...)
 * 2. postMessage：跨源时的请求/响应通道
 */
import type { FlowGraph } from './types';
import {
	applyFlowGraph,
	captureSelection,
	focusCircuit,
	generateFromFlow,
	getContext,
	getStoredFlow,
	readFlowFromSchematic,
	renderCircuitPreview,
	saveGraph,
	searchDevices,
	status,
	takePendingCircuitBinding,
} from './engine';

/** 流程图浮窗 ID 与收起前尺寸（收起/恢复共用） */
const FLOW_WINDOW_ID = 'power-budget-flow-editor';
let lastWindowSize: { width: number; height: number } | null = null;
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
	/** iframe 内容区坐标与宿主窗口坐标的偏移（标题栏高度等） */
	offset?: { x: number; y: number };
}

const LAYOUT_KEY = 'powerBudget.windowLayout';
let layoutCache: FlowWindowLayout | null = null;
let lastAppliedPosition: { x: number; y: number; at: number } | null = null;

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

/** 读取持久化的窗口布局（打开窗口时用于定位） */
export function getFlowLayout(): FlowWindowLayout {
	return loadFlowLayout();
}

/** 记录宿主刚设置过的位置，用于校准 iframe 坐标偏移 */
export function noteWindowPosition(x?: number, y?: number): void {
	if (Number.isFinite(x) && Number.isFinite(y))
		lastAppliedPosition = { x: Number(x), y: Number(y), at: Date.now() };
}

/** iframe 上报内容区坐标后换算、保存 */
function recordWindowRect(raw: any, collapsed: boolean, allowCalibration = true): void {
	if (!raw || typeof raw.x !== 'number' || typeof raw.y !== 'number')
		return;
	const layout = loadFlowLayout();
	if (allowCalibration && lastAppliedPosition && !layout.offset && Date.now() - lastAppliedPosition.at < 2500) {
		const dx = raw.x - lastAppliedPosition.x;
		const dy = raw.y - lastAppliedPosition.y;
		if (Math.abs(dx) <= 120 && Math.abs(dy) <= 120) {
			layout.offset = { x: dx, y: dy };
			if (layout.expanded) {
				layout.expanded.x -= dx;
				layout.expanded.y -= dy;
			}
			if (layout.collapsed) {
				layout.collapsed.x -= dx;
				layout.collapsed.y -= dy;
			}
		}
	}
	const offset = layout.offset ?? { x: 0, y: 0 };
	const x = Math.round(raw.x - offset.x);
	const y = Math.round(raw.y - offset.y);
	if (collapsed) {
		layout.collapsed = { x, y };
	}
	else if (Number(raw.width) > 200 && Number(raw.height) > 120) {
		layout.expanded = { x, y, width: Math.round(Number(raw.width)), height: Math.round(Number(raw.height)) };
	}
	persistFlowLayout();
}

function applyWindowRect(target: FlowWindowRect): Promise<boolean> {
	const params: Record<string, number> = {};
	if (Number.isFinite(target.width))
		params.width = Number(target.width);
	if (Number.isFinite(target.height))
		params.height = Number(target.height);
	if (Number.isFinite(target.x) && Number.isFinite(target.y)) {
		params.x = Number(target.x);
		params.y = Number(target.y);
		lastAppliedPosition = { x: params.x, y: params.y, at: Date.now() };
	}
	return (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, params);
}

/** 把流程图窗口从隐藏/收起状态恢复为原尺寸（有保存的展开位置时回到该位置） */
export async function expandFlowWindow(): Promise<boolean> {
	try {
		const exists = await (eda as any).sys_IFrame.isIFrameAlreadyExist(FLOW_WINDOW_ID);
		if (!exists)
			return false;
		try {
			await (eda as any).sys_IFrame.showIFrame(FLOW_WINDOW_ID);
		}
		catch {
			// 窗口未隐藏时忽略
		}
		const layout = loadFlowLayout();
		const fallback = lastWindowSize ?? { width: 1180, height: 720 };
		const target: FlowWindowRect = layout.expanded
			? {
					x: layout.expanded.x,
					y: layout.expanded.y,
					width: layout.expanded.width ?? fallback.width,
					height: layout.expanded.height ?? fallback.height,
				}
			: { x: Number.NaN, y: Number.NaN, ...fallback };
		const resized = await applyWindowRect(target);
		if (!resized) {
			// 某些宿主在最小化状态下不接受 resize，先隐藏再显示以恢复普通窗口状态
			try {
				await (eda as any).sys_IFrame.hideIFrame(FLOW_WINDOW_ID);
				await (eda as any).sys_IFrame.showIFrame(FLOW_WINDOW_ID);
				const retried = await applyWindowRect(target);
				if (retried)
					flowWindowCollapsed = false;
				return retried;
			}
			catch {
				return false;
			}
		}
		flowWindowCollapsed = false;
		return true;
	}
	catch {
		return false;
	}
}

/** 统一方法分发 */
export async function invoke(method: string, params?: Record<string, any>): Promise<any> {
	switch (method) {
		case 'status':
			return status();

		case 'context':
			return getContext();

		case 'sync': {
			const graph = await readFlowFromSchematic();
			if (graph.meta?.projectId)
				await saveGraph(graph.meta.projectId, graph);
			return graph;
		}

		case 'generate': {
			const graph = params?.graph as FlowGraph | undefined;
			if (!graph || !Array.isArray(graph.nodes))
				throw new Error('缺少流程图数据');
			const context = await getContext();
			return generateFromFlow(graph, context);
		}

		case 'search':
			return searchDevices(String(params?.keyword ?? ''), Number(params?.limit ?? 20));

		case 'save': {
			const graph = params?.graph as FlowGraph | undefined;
			const projectId = String(params?.projectId ?? graph?.meta?.projectId ?? '');
			if (!graph || !projectId)
				throw new Error('缺少流程图或工程标识');
			await saveGraph(projectId, graph);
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

		case 'focusCircuit':
			return focusCircuit(Array.isArray(params?.primitiveIds) ? params.primitiveIds : [], {
				bbox: params?.bbox,
				hideWindow: Boolean(params?.hideWindow),
				schematicName: params?.schematicName,
				pageName: params?.pageName,
			});

		case 'renderCircuitPreview':
			if (!params?.bbox)
				throw new Error('缺少预览区域');
			return renderCircuitPreview(params.bbox, {
				schematicName: params?.schematicName,
				pageName: params?.pageName,
			});

		case 'takePendingBind':
			return takePendingCircuitBinding();

		case 'collapseWindow': {
			const width = Number(params?.width) || 0;
			const height = Number(params?.height) || 0;
			if (width > 200 && height > 120) {
				lastWindowSize = { width, height };
				// 收起前的位置作为展开状态的位置保存（不参与偏移校准）
				recordWindowRect(params?.rect, false, false);
			}
			const layout = loadFlowLayout();
			const target: FlowWindowRect = { x: Number.NaN, y: Number.NaN, width: 380, height: 44 };
			if (layout.collapsed) {
				target.x = layout.collapsed.x;
				target.y = layout.collapsed.y;
			}
			const collapsed = await applyWindowRect(target);
			if (collapsed)
				flowWindowCollapsed = true;
			return collapsed;
		}

		case 'restoreWindow': {
			// 展开前的位置作为收起状态的位置保存（不参与偏移校准）
			recordWindowRect(params?.rect, true, false);
			const layout = loadFlowLayout();
			const fallback = lastWindowSize ?? { width: 1180, height: 720 };
			const target: FlowWindowRect = layout.expanded
				? {
						x: layout.expanded.x,
						y: layout.expanded.y,
						width: layout.expanded.width ?? fallback.width,
						height: layout.expanded.height ?? fallback.height,
					}
				: { x: Number.NaN, y: Number.NaN, width: fallback.width, height: fallback.height };
			const restored = await applyWindowRect(target);
			if (restored)
				flowWindowCollapsed = false;
			return restored;
		}

		case 'saveWindowRect':
			recordWindowRect(params?.rect, Boolean(params?.collapsed));
			return true;

		case 'setWindowTitle':
			return (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, { title: String(params?.title || '电源树驱动的硬件开发') });

		case 'expandWindow':
			return expandFlowWindow();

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
