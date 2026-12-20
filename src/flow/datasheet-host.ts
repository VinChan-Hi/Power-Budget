/**
 * 数据手册宿主桥。面板与 Agent 工具都经过这里，工程标识绑定真实 EDA 当前工程，
 * 不信任 params.projectId。面板查询一律 forAi=false；Agent 走 request-scoped 的
 * 只读 reader（forAi=true，见 datasheet-agent.ts），模型永远不能通过宿主写配置、
 * 触发视觉请求或读取未授权资料。
 */
import type { DatasheetKey } from './datasheets';
import { searchWeb } from './ai-tools';
import { analyzeDatasheetFigure, downloadDatasheet, getVisionConfig, saveVisionConfig } from './datasheet-network';
import {
	checkDatasheetFigureSource,
	deleteDatasheet,
	getDatasheetPdf,
	listDatasheets,
	queryDatasheet,
	saveDatasheet,
	saveDatasheetFigure,
	setDatasheetAccess,
} from './datasheets';

/** 统一器件键：型号去首尾空格、合并空白；C 编号大写。面板、宿主、子智能体共用同一规则。 */
export function normalizeDatasheetDevice(model: unknown, supplierId: unknown): { model: string; supplierId?: string } {
	const modelText = String(model ?? '').trim().replace(/\s+/g, ' ');
	if (!modelText || modelText.length > 256)
		throw new Error('请填写有效的器件型号（不超过 256 字符）');
	const supplier = String(supplierId ?? '').trim().toUpperCase().slice(0, 256);
	const result: { model: string; supplierId?: string } = { model: modelText };
	if (supplier)
		result.supplierId = supplier;
	return result;
}

async function checkProject(expected: unknown): Promise<string> {
	const info = await eda.dmt_Project.getCurrentProjectInfo();
	if (!info?.uuid)
		throw new Error('请先打开一个 EDA 工程');
	if (typeof expected !== 'string' || !expected.trim() || expected !== info.uuid)
		throw new Error('工程标识缺失或当前工程已切换，请重新打开数据手册面板');
	return expected;
}

export interface DatasheetHostOptions {
	webAccess: boolean;
}

export async function invokeDatasheetHost(params: any, options: DatasheetHostOptions): Promise<any> {
	const action = String(params?.action || '').trim();
	const projectId = await checkProject(params?.projectId);
	switch (action) {
		case 'project':
			return { projectId };
		case 'visionConfig':
			return getVisionConfig();
		case 'saveVisionConfig':
			return saveVisionConfig({
				baseUrl: String(params?.baseUrl || ''),
				model: String(params?.model || ''),
				...(typeof params?.apiKey === 'string' ? { apiKey: params.apiKey } : {}),
				...(params?.clear === true ? { clear: true } : {}),
			});
		case 'download': {
			if (options.webAccess !== true)
				throw new Error('联网下载已关闭：请先在「配置 → 可关闭能力」中开启联网搜索与网页读取，或改用本地 PDF 导入。');
			return downloadDatasheet(String(params?.url || '').trim(), eda.sys_ClientUrl);
		}
	}
	const key: DatasheetKey = { projectId, ...normalizeDatasheetDevice(params?.model, params?.supplierId) };
	switch (action) {
		case 'search':
			if (options.webAccess !== true)
				throw new Error('联网搜索已关闭，请先在「配置 → 可关闭能力」中开启联网搜索与网页读取。');
			return searchWeb(`${key.model} datasheet filetype:pdf`, 8, eda.sys_ClientUrl);
		case 'list':
			return listDatasheets(key);
		case 'save': {
			const input = {
				id: params?.id === undefined ? undefined : String(params.id),
				title: String(params?.title || ''),
				url: params?.url ? String(params.url) : undefined,
				revision: params?.revision ? String(params.revision) : undefined,
				// 新导入和替换都需要针对新 PDF 单独授权。
				allowAi: false,
				pages: params?.pages,
				base64: String(params?.base64 || ''),
			};
			return saveDatasheet(key, input);
		}
		case 'pdf': {
			const id = String(params?.id || '');
			if (!id)
				throw new Error('缺少资料 ID');
			// 仅供面板渲染原页，绝不通过 Agent 工具或模型暴露。
			return getDatasheetPdf(key, id);
		}
		case 'access':
			return setDatasheetAccess(key, String(params?.id || ''), params?.allowAi === true);
		case 'delete':
			return deleteDatasheet(key, String(params?.id || ''));
		case 'query':
			// 面板为本地用户查看（forAi=false），可读整页与全部资料。
			return queryDatasheet(key, String(params?.id || ''), params?.request, false);
		case 'figure': {
			const { id, page, image, updatedAt, baseUrl, visionModel } = params;
			const confirmation = { updatedAt, checkProject: () => checkProject(projectId) };
			await checkDatasheetFigureSource(key, id, page, confirmation);
			// 文件名、供应商编号和工程标识不在单页授权范围内。
			const summary = await analyzeDatasheetFigure({ image, model: key.model, page }, eda.sys_ClientUrl, { baseUrl, model: visionModel });
			const meta = await saveDatasheetFigure(key, id, page, summary, confirmation);
			return { summary, meta };
		}
		default:
			throw new Error(`未知的数据手册操作：${action}`);
	}
}
