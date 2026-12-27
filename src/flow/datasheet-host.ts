/**
 * 数据手册宿主桥。面板与 Agent 工具都经过这里，工程标识绑定真实 EDA 当前工程，
 * 不信任 params.projectId。面板查询一律 forAi=false；Agent 走 request-scoped 的
 * 只读 reader（forAi=true，见 datasheet-agent.ts），模型永远不能通过宿主写配置、
 * 触发视觉请求或读取未授权资料。
 */
import type { DatasheetKey } from './datasheets';
import { searchWeb } from './ai-tools';
import { completeAutoDatasheet, normalizeDatasheetDevice, peekAutoDatasheet } from './auto-datasheet';
import { analyzeDatasheetFigure, datasheetSource, downloadDatasheet, getVisionConfig, saveVisionConfig } from './datasheet-network';
import {
	checkDatasheetFigureSource,
	deleteDatasheet,
	deleteSavedDatasheet,
	getDatasheetPdf,
	getSavedDatasheetPdf,
	listDatasheets,
	listSavedDatasheets,
	queryDatasheet,
	querySavedDatasheet,
	saveDatasheet,
	saveDatasheetFigure,
	setDatasheetAccess,
} from './datasheets';
import { readLibraryDatasheetLinks, searchDevices } from './engine';

/** 统一器件键：面板、宿主、子智能体共用同一规则。 */
export { normalizeDatasheetDevice } from './auto-datasheet';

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
	deviceSearch?: boolean;
}

export async function invokeDatasheetHost(params: any, options: DatasheetHostOptions): Promise<any> {
	const action = String(params?.action || '').trim();
	const projectId = await checkProject(params?.projectId);
	// 只有两个显式只读入口接受其他工程的归属；旧操作不能忽略 selector 后误写当前工程。
	if (Object.prototype.hasOwnProperty.call(params, 'document') && !['savedPdf', 'savedQuery', 'deleteSaved'].includes(action))
		throw new Error('资料归属标识仅可用于打开或删除已保存手册，不支持此操作');
	switch (action) {
		case 'listSaved': {
			const result = await listSavedDatasheets();
			await checkProject(projectId);
			const names = new Map<string, string>();
			const remember = (id: string, info: any) => {
				const name = String(info?.friendlyName || info?.name || '').trim();
				if (name)
					names.set(id, name);
			};
			try { remember(projectId, await eda.dmt_Project.getCurrentProjectInfo()); } catch { /* 名称仅用于显示 */ }
			for (const id of new Set(result.map(meta => meta.projectId))) {
				if (names.has(id))
					continue;
				try { remember(id, await (eda.dmt_Project as any).getProjectInfo?.(id)); } catch { /* 其他工程可能已不可读 */ }
			}
			return result.map(meta => ({ ...meta, projectName: names.get(meta.projectId) || '' }));
		}
		case 'deleteSaved': {
			await deleteSavedDatasheet(params?.document);
			await checkProject(projectId);
			return true;
		}
		case 'savedPdf': {
			const result = await getSavedDatasheetPdf(params?.document);
			await checkProject(projectId);
			return result;
		}
		case 'savedQuery': {
			const result = await querySavedDatasheet(params?.document, params?.request);
			await checkProject(projectId);
			return result;
		}
		case 'project':
			return { projectId };
		case 'autoPeek':
			return peekAutoDatasheet(projectId, params?.requestId, options.webAccess === true);
		case 'autoComplete':
			return completeAutoDatasheet(projectId, params?.requestId, params?.ticket, params?.pages, options.webAccess === true);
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
		case 'librarySearch': {
			if (options.deviceSearch === false)
				throw new Error('请先开启元件库搜索能力。');
			const query = String(params?.query || '').trim();
			if (!query)
				throw new Error('请输入芯片型号或 C 编号。');
			const candidates = await searchDevices(query, 10);
			const results = [];
			for (const candidate of candidates.slice(0, 8)) {
				let links: string[] = [];
				try {
					links = (await readLibraryDatasheetLinks(candidate)).links || [];
				}
				catch {
					links = [];
				}
				results.push({
					name: candidate.name,
					supplierId: candidate.supplierId || '',
					manufacturer: candidate.manufacturer || '',
					description: candidate.description || '',
					links: links.slice(0, 2),
				});
			}
			await checkProject(projectId);
			return { results: results.slice(0, 8), note: results.length ? '' : '未找到匹配的嘉立创器件。' };
		}
	}
	const key: DatasheetKey = { projectId, ...normalizeDatasheetDevice(params?.model, params?.supplierId) };
	switch (action) {
		case 'library': {
			if (options.deviceSearch === false)
				throw new Error('请先开启元件库搜索能力。');
			const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();
			const candidates = (await searchDevices(key.supplierId || key.model, 20)).filter(d => normalize(d.name) === normalize(key.model)
				&& (!key.supplierId || d.supplierId?.toUpperCase() === key.supplierId));
			if (candidates.length !== 1)
				return { links: [], note: candidates.length ? '有多个同名匹配，请核对型号及 C 编号，或在嘉立创库下载后本地导入。' : '未找到精确库器件，请核对完整型号及 C 编号。' };
			const { links, detailStatus } = await readLibraryDatasheetLinks(candidates[0]);
			await checkProject(projectId);
			return { links, note: links.length ? '已找到入口，尚未读取 PDF 正文。' : detailStatus === 'checked' ? '当前库接口未返回手册入口；可在原生放置器件面板下载。' : '库详情未能核实，不能断定没有手册。' };
		}
		case 'openManual':
			if (!options.webAccess)
				throw new Error('联网已关闭，可在嘉立创器件库下载后本地导入。');
			eda.sys_Window.open(datasheetSource(String(params?.url || '')).href, '_blank' as Parameters<typeof eda.sys_Window.open>[1]);
			return true;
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
				// 用户发起的导入默认供 Agent 阅读；后续仍可撤回。
				allowAi: true,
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
