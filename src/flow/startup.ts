/**
 * 电源预算 / 本地流程图文件与 Startup 绑定
 *
 * startup 配置保存在扩展用户配置（sys_Storage）的 powerBudget.startup：
 * {
 *   version: 1,
 *   projects: {
 *     [projectId]: {
 *       projectName,
 *       flowcharts: [{ path, title, updatedAt }]
 *     }
 *   }
 * }
 *
 * 文件读写通过 SYS_FileSystem：路径对话框拿绝对路径后再读写，避免浏览器下载
 * 拿不到真实路径、无法在下次启动时自动打开。
 */
import { clearStoredGraph, getContext } from './engine';

const E = () => eda as any;
const STARTUP_KEY = 'powerBudget.startup';

export interface StartupFlowchart {
	path: string;
	title?: string;
	updatedAt?: string;
}

interface StartupProject {
	projectName?: string;
	flowcharts: StartupFlowchart[];
	/** 用户主动解绑：在重新绑定前不再自动记录/自动打开 */
	unbound?: boolean;
	updatedAt?: string;
}

interface StartupConfig {
	version: number;
	projects: Record<string, StartupProject>;
}

interface FlowFileRecord {
	path: string;
	title: string;
	content?: string;
	error?: string;
}

function emptyStartupConfig(): StartupConfig {
	return { version: 1, projects: {} };
}

function loadStartupConfig(): StartupConfig {
	try {
		const raw = E().sys_Storage.getExtensionUserConfig(STARTUP_KEY);
		if (raw && typeof raw === 'object' && raw.projects && typeof raw.projects === 'object')
			return raw as StartupConfig;
	}
	catch {
		// 配置读取失败时使用空配置
	}
	return emptyStartupConfig();
}

function persistStartupConfig(config: StartupConfig): void {
	try {
		void E().sys_Storage.setExtensionUserConfig(STARTUP_KEY, config);
	}
	catch {
		// 存储不可用时仅当前会话有效
	}
}

function baseName(path: string): string {
	const parts = String(path || '').split(/[\\/]/);
	return parts[parts.length - 1] || String(path || '');
}

function stripFlowExt(name: string): string {
	return name.replace(/\.powerbudget\.json$/i, '').replace(/\.json$/i, '') || '流程图';
}

function joinPath(folder: string, name: string): string {
	const separator = folder.includes('\\') ? '\\' : '/';
	return `${folder.replace(/[\\/]+$/, '')}${separator}${name}`;
}

function sanitizeFileName(name: string): string {
	return (name || 'power-budget').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-').slice(0, 80) || 'power-budget';
}

function titleOfContent(path: string, content: string): string {
	try {
		const parsed = JSON.parse(content);
		if (parsed?.document?.title)
			return String(parsed.document.title);
	}
	catch {
		// 读取标题失败时用文件名
	}
	return stripFlowExt(baseName(path));
}

async function readFlowchartFile(path: string): Promise<FlowFileRecord> {
	try {
		const file = await E().sys_FileSystem.readFileFromFileSystem(path);
		if (!file)
			return { path, title: stripFlowExt(baseName(path)), error: '文件不存在或无法读取' };
		const content = await file.text();
		try {
			JSON.parse(content);
		}
		catch {
			return { path, title: stripFlowExt(baseName(path)), content, error: '不是有效的 JSON 文件' };
		}
		return { path, title: titleOfContent(path, content), content };
	}
	catch (error) {
		return { path, title: stripFlowExt(baseName(path)), error: String((error as Error).message || error) };
	}
}

async function readFlowchartPaths(paths: string[]): Promise<FlowFileRecord[]> {
	const files: FlowFileRecord[] = [];
	for (const path of paths)
		files.push(await readFlowchartFile(path));
	return files;
}

/** 选择本地流程图文件（客户端路径对话框）并读取内容 */
export async function openLocalFlowchart(): Promise<{ files: FlowFileRecord[] }> {
	const paths = await E().sys_FileSystem.openReadFilePathDialog(['.json']);
	const list = Array.isArray(paths) ? paths : (paths ? [paths] : []);
	return { files: await readFlowchartPaths(list) };
}

/** 选择文件夹并读取其中所有 .json 流程图文件 */
export async function openFlowchartFolder(): Promise<{ folder?: string; files: FlowFileRecord[] }> {
	const folder = await E().sys_FileSystem.openReadFolderPathDialog();
	if (!folder)
		return { files: [] };
	const entries: any[] = await E().sys_FileSystem.listFilesOfFileSystem(folder, false) ?? [];
	const paths = entries
		.filter(entry => !entry.isDirectory && /\.json$/i.test(entry.name || ''))
		.map(entry => entry.fullPath || joinPath(folder, entry.name));
	return { folder, files: await readFlowchartPaths(paths) };
}

interface SavePathResult {
	path?: string;
	cancelled?: boolean;
	supported: boolean;
}

/** 尝试调用客户端自带的“另存为”文件对话框并拿到用户选择的路径 */
async function chooseSavePath(defaultName: string): Promise<SavePathResult> {
	const clientUrl = E().sys_ClientUrl;
	if (!clientUrl || typeof clientUrl.request !== 'function')
		return { supported: false };
	const body = JSON.stringify({
		title: defaultName,
		isExport: false,
		filters: JSON.stringify([{ name: 'Power Budget Flow', extensions: ['json'] }]),
	});
	try {
		// 扩展内的全局 fetch 被 EDA 禁用，使用 sys_ClientUrl.request 调本地客户端接口
		const response = await clientUrl.request('https://client/api/fileDialog/saveFile', 'POST', body, {
			headers: { 'Content-Type': 'application/json' },
		});
		if (!response?.ok)
			return { supported: false };
		const text = await response.text();
		let data: any;
		try {
			data = JSON.parse(text);
		}
		catch {
			return { supported: false };
		}
		const result = data?.result ?? data;
		if (result && result.code === 1 && typeof result.path === 'string' && result.path)
			return { path: result.path, supported: true };
		if (result && result.code === 2)
			return { cancelled: true, supported: true };
		if (result && result.code === 0) {
			const message = String(result.message || '').toLowerCase();
			if (!message || message.includes('cancel') || message.includes('取消'))
				return { cancelled: true, supported: true };
			// 接口返回错误信息（如权限/参数问题），交给目录选择兜底
		}
	}
	catch {
		// 客户端不支持/权限不足时交给目录选择兜底
	}
	return { supported: false };
}

/** 保存单个流程图文件；没有路径或原路径不可写时弹出“另存为” */
export async function saveFlowchartFile(params: { path?: string; title?: string; content: string }): Promise<{ ok: boolean; path?: string; cancelled?: boolean; error?: string }> {
	if (!params || typeof params.content !== 'string')
		throw new Error('缺少流程图内容');
	const fileSystem = E().sys_FileSystem;
	const defaultName = `${sanitizeFileName(params.title || 'power-budget')}.powerbudget.json`;

	const pickFolderFile = async () => {
		const folder = await fileSystem.openReadFolderPathDialog();
		if (!folder)
			return undefined;
		return { folder, path: joinPath(folder, defaultName) };
	};
	const pickDestination = async (): Promise<SavePathResult> => {
		const picked = await chooseSavePath(defaultName);
		if (picked.path || picked.cancelled)
			return picked;
		// 客户端不支持另存为对话框时，退回选择目录
		const legacy = await pickFolderFile();
		return legacy ? { path: legacy.path, supported: true } : { cancelled: true, supported: true };
	};
	const write = (path: string) => fileSystem.saveFileToFileSystem(path, new Blob([params.content], { type: 'application/json' }));

	let target = params.path;
	if (!target) {
		const picked = await pickDestination();
		if (!picked.path)
			return { ok: false, cancelled: true };
		target = picked.path;
	}

	let saved = false;
	let error: string | undefined;
	try {
		saved = Boolean(await write(target));
	}
	catch (cause) {
		error = String((cause as Error).message || cause);
	}

	if (!saved) {
		// 路径不在白名单或原文件不可写时，让用户重新另存为
		const picked = await pickDestination();
		if (!picked.path)
			return { ok: false, cancelled: true, error: error || '写入失败（路径不可写）' };
		try {
			saved = Boolean(await write(picked.path));
			target = picked.path;
		}
		catch (cause) {
			error = String((cause as Error).message || cause);
		}
	}

	return saved ? { ok: true, path: target } : { ok: false, error: error || '写入失败' };
}

/** 把导入的流程图保存为当前工程目录下的副本，返回副本绝对路径（不弹目录选择） */
export async function saveImportedFlowchart(params: { title?: string; content: string }): Promise<{ ok: boolean; path?: string; error?: string }> {
	if (!params || typeof params.content !== 'string')
		throw new Error('缺少流程图内容');
	const fileSystem = E().sys_FileSystem;
	const context = await getContext();
	let base = '';
	try {
		base = await fileSystem.getDocumentsPath();
	}
	catch {
		base = '';
	}
	if (!base) {
		try {
			base = await fileSystem.getEdaPath();
		}
		catch {
			base = '';
		}
	}
	if (!base)
		return { ok: false, error: '无法获取文档目录' };
	const projectId = String(context.projectId || '');
	const projectName = sanitizeFileName(context.projectName || 'project');
	const folder = joinPath(joinPath(base, 'PowerBudget'), `${projectName}${projectId ? `-${projectId.slice(0, 8)}` : ''}`);
	const baseName = sanitizeFileName(params.title || 'power-budget');
	let target = joinPath(folder, `${baseName}.powerbudget.json`);
	try {
		if (await fileSystem.existsPathInFileSystem(target)) {
			for (let index = 2; index < 1000; index++) {
				const candidate = joinPath(folder, `${baseName}-${index}.powerbudget.json`);
				if (!(await fileSystem.existsPathInFileSystem(candidate))) {
					target = candidate;
					break;
				}
			}
		}
	}
	catch {
		// 检查失败时使用默认文件名
	}
	try {
		await fileSystem.createDirectoryInFileSystem(folder);
	}
	catch {
		// 目录可能已存在，继续尝试写入
	}
	try {
		const saved = Boolean(await fileSystem.saveFileToFileSystem(target, new Blob([params.content], { type: 'application/json' })));
		return saved ? { ok: true, path: target } : { ok: false, error: '写入工程副本失败' };
	}
	catch (error) {
		return { ok: false, error: String((error as Error).message || error) };
	}
}

/** 读取当前工程的启动绑定与文件内容，供扩展打开时自动加载 */
export async function startupLoad(): Promise<{
	projectId?: string;
	projectName?: string;
	bound: boolean;
	autoBind: boolean;
	flowcharts: FlowFileRecord[];
	error?: string;
}> {
	let context;
	try {
		context = await getContext();
	}
	catch (error) {
		return { bound: false, autoBind: false, flowcharts: [], error: String((error as Error).message || error) };
	}
	const config = loadStartupConfig();
	const project = config.projects[context.projectId];
	const autoBind = !project?.unbound;
	if (!autoBind)
		await clearStoredGraph(context.projectId);
	const entries = autoBind && Array.isArray(project?.flowcharts) ? project.flowcharts : [];
	const flowcharts: FlowFileRecord[] = [];
	for (const entry of entries) {
		if (!entry?.path)
			continue;
		const file = await readFlowchartFile(entry.path);
		flowcharts.push({ ...file, title: entry.title || file.title });
	}
	return {
		projectId: context.projectId,
		projectName: context.projectName,
		bound: Boolean(project && !project.unbound),
		autoBind,
		flowcharts,
	};
}

/** 把流程图路径列表绑定到当前工程（覆盖该工程原有绑定） */
export async function startupBind(flowcharts: StartupFlowchart[]): Promise<{ ok: boolean; projectId: string; flowcharts: StartupFlowchart[] }> {
	const context = await getContext();
	const config = loadStartupConfig();
	const unique = new Map<string, StartupFlowchart>();
	for (const item of Array.isArray(flowcharts) ? flowcharts : []) {
		if (!item?.path)
			continue;
		unique.set(item.path, {
			path: item.path,
			title: item.title || stripFlowExt(baseName(item.path)),
			updatedAt: new Date().toISOString(),
		});
	}
	const list = [...unique.values()];
	config.projects[context.projectId] = {
		projectName: context.projectName,
		flowcharts: list,
		unbound: false,
		updatedAt: new Date().toISOString(),
	};
	persistStartupConfig(config);
	return { ok: true, projectId: context.projectId, flowcharts: list };
}

/** 解绑当前工程：下次打开本工程时不再自动打开流程图，也不再自动记录 */
export async function startupUnbind(): Promise<{ ok: boolean; existed: boolean }> {
	const context = await getContext();
	const config = loadStartupConfig();
	const previous = config.projects[context.projectId];
	const existed = Boolean(previous && !previous.unbound && previous.flowcharts?.length);
	config.projects[context.projectId] = {
		projectName: context.projectName,
		flowcharts: [],
		unbound: true,
		updatedAt: new Date().toISOString(),
	};
	persistStartupConfig(config);
	// 同时清除旧的流程图缓存，避免解绑后仍被自动载入
	await clearStoredGraph(context.projectId);
	return { ok: true, existed };
}

/** 已绑定工程新增/更新一张流程图；未配置工程会自动开始绑定，主动解绑后不再记录 */
export async function startupAdd(flowchart: StartupFlowchart): Promise<{ ok: boolean; bound: boolean; flowcharts?: StartupFlowchart[] }> {
	if (!flowchart?.path)
		return { ok: false, bound: false };
	const context = await getContext();
	const config = loadStartupConfig();
	const project = config.projects[context.projectId];
	const list = Array.isArray(project?.flowcharts) ? project.flowcharts : [];
	const existing = list.find(item => item.path === flowchart.path);
	if (existing) {
		existing.title = flowchart.title || existing.title;
		existing.updatedAt = new Date().toISOString();
	}
	else {
		list.push({
			path: flowchart.path,
			title: flowchart.title || stripFlowExt(baseName(flowchart.path)),
			updatedAt: new Date().toISOString(),
		});
	}
	config.projects[context.projectId] = {
		projectName: context.projectName,
		flowcharts: list,
		unbound: false,
		updatedAt: new Date().toISOString(),
	};
	persistStartupConfig(config);
	return { ok: true, bound: true, flowcharts: list };
}

/** 只解绑当前工程中的某一张流程图（按路径）；其它流程图保持绑定 */
export async function startupRemove(flowchart: StartupFlowchart | string): Promise<{ ok: boolean; removed: boolean; projectId: string; flowcharts: StartupFlowchart[] }> {
	const context = await getContext();
	const path = typeof flowchart === 'string' ? flowchart : String(flowchart?.path || '');
	const config = loadStartupConfig();
	const project = config.projects[context.projectId];
	const list = Array.isArray(project?.flowcharts) ? project.flowcharts : [];
	const remaining = path ? list.filter(item => item.path !== path) : list;
	const removed = remaining.length !== list.length;
	config.projects[context.projectId] = {
		projectName: context.projectName,
		flowcharts: remaining,
		unbound: remaining.length === 0,
		updatedAt: new Date().toISOString(),
	};
	persistStartupConfig(config);
	return { ok: true, removed, projectId: context.projectId, flowcharts: remaining };
}
