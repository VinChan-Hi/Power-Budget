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

/** 把流程图窗口从隐藏/收起状态恢复为原尺寸 */
export async function expandFlowWindow(): Promise<boolean> {
	try {
		const exists = await (eda as any).sys_IFrame.isIFrameAlreadyExist(FLOW_WINDOW_ID);
		if (!exists)
			return false;
		const size = lastWindowSize ?? { width: 1180, height: 720 };
		try {
			await (eda as any).sys_IFrame.showIFrame(FLOW_WINDOW_ID);
		}
		catch {
			// 窗口未隐藏时忽略
		}
		const resized = Boolean(await (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, { width: size.width, height: size.height }));
		if (!resized) {
			// 某些宿主在最小化状态下不接受 resize，先隐藏再显示以恢复普通窗口状态
			try {
				await (eda as any).sys_IFrame.hideIFrame(FLOW_WINDOW_ID);
				await (eda as any).sys_IFrame.showIFrame(FLOW_WINDOW_ID);
				const retried = Boolean(await (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, { width: size.width, height: size.height }));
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
			if (width > 200 && height > 120)
				lastWindowSize = { width, height };
			const collapsed = Boolean(await (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, { width: 380, height: 44 }));
			if (collapsed)
				flowWindowCollapsed = true;
			return collapsed;
		}

		case 'restoreWindow': {
			const size = lastWindowSize ?? { width: 1180, height: 720 };
			const restored = Boolean(await (eda as any).sys_IFrame.modifyIFrame(FLOW_WINDOW_ID, { width: size.width, height: size.height }));
			if (restored)
				flowWindowCollapsed = false;
			return restored;
		}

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
