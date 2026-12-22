import type { AiMcpConfig } from './mcp-client';
import { callJlcMcpTool, isValidAiMcpUrl } from './mcp-client';

export interface EdaTarget { projectId: string; documentUuid: string; documentType: number }
type Route = 'cli' | 'native' | 'blocked';
type Progress = (message: string) => void;
let lastRoute: { method: string; route: Route; message: string } | null = null;
export function edaLastRoute() {
	return lastRoute;
}

export async function edaDocument() {
	const e = eda as any;
	const project = await e.dmt_Project?.getCurrentProjectInfo?.();
	const doc = await e.dmt_SelectControl?.getCurrentDocumentInfo?.();
	if (!project?.uuid || !doc?.uuid || (doc.parentProjectUuid && project.uuid !== doc.parentProjectUuid))
		return null;
	let documentName = '';
	function locate(rows: any[], parent = '') {
		for (const row of rows) {
			if (row?.uuid === doc.uuid)
				documentName = [parent, row.name].filter(Boolean).join(' / ');
			for (const value of Object.values(row || {})) {
				if (!documentName && Array.isArray(value))
					locate(value, row.name);
			}
		}
	}
	if (Array.isArray(project.data))
		locate(project.data);
	return { projectId: String(project.uuid), projectName: String(project.name || project.friendlyName || ''), documentUuid: String(doc.uuid), documentType: Number(doc.documentType), documentName: documentName || doc.name || doc.uuid };
}

function matches(a: EdaTarget | null, b: EdaTarget) {
	return a?.projectId === b.projectId && a?.documentUuid === b.documentUuid && a?.documentType === b.documentType;
}

// Code is constant. The model cannot submit JS or specify a session through this path.
const probe = `const p=await eda.dmt_Project.getCurrentProjectInfo();const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
return {projectId:p?.uuid,documentUuid:d?.uuid,documentType:Number(d?.documentType)};`;
const execute = `const {target,ticket}=__CLI__.args; const p=await eda.dmt_Project.getCurrentProjectInfo();const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
if(p?.uuid!==target.projectId||d?.uuid!==target.documentUuid||Number(d.documentType)!==target.documentType)throw Error('EDA target changed');
return await external.powerBudget.dispatchEdaTask({ticket});`;

async function cli(config: AiMcpConfig, path: string, input: Record<string, unknown>, timeout = 4500) {
	const response = await callJlcMcpTool((eda as any).sys_ClientUrl, config, 'lceda-pro.call', { path, input }, timeout);
	if (!response.ok)
		throw new Error(response.error || 'CLI 调用未成功');
	const data = response.data as any;
	if (data?.ok !== true || (data.path && data.path !== path) || !('data' in data || 'value' in data))
		throw new Error('CLI 业务响应无效');
	return data.data ?? data.value;
}

async function findSession(config: AiMcpConfig, target: EdaTarget) {
	if (!config.token || !isValidAiMcpUrl(config.url))
		throw new Error('未配置本机 CLI 地址和 Token');
	const list = await cli(config, 'session.list', {});
	if (!Array.isArray(list))
		throw new Error('无法读取 CLI 会话列表');
	const alive = list.filter(s => s.status === 'alive' && s.sessionId);
	if (!alive.length || alive.length > 12)
		throw new Error('没有可用的编辑器会话，或活动会话过多');
	const found = await Promise.all(alive.map(async (s) => {
		const info = await cli(config, 'invoke', { session: s.sessionId, code: probe, timeout: 3500 });
		return matches(info, target) ? s.sessionId : null;
	}));
	const ids = found.filter(Boolean);
	if (ids.length !== 1)
		throw new Error(ids.length ? '同一工程和文档在多个会话中打开，无法唯一定位' : 'CLI 中未找到当前工程及文档');
	return String(ids[0]);
}

// Only a local closure that already passed host policy can be dispatched. Large graph and
// PDF data stay in-process. The CLI runs a one-shot request on the exact selected session.
interface Pending {
	target: EdaTarget;
	start: () => Promise<unknown>;
	outcome?: Promise<{ value: unknown } | { error: unknown }>;
}
const pending = new Map<string, Pending>();
const activeTickets = new Set<string>();

export async function dispatchEdaTask(input: unknown) {
	const ticket = (input as any)?.ticket;
	const task = typeof ticket === 'string' && pending.get(ticket);
	if (!task)
		throw new Error('无效、已使用或已过期的 EDA 任务');
	pending.delete(ticket);
	if (!matches(await edaDocument(), task.target) || !activeTickets.has(ticket))
		throw new Error('任务已结束或 EDA 目标已变化');
	task.outcome = Promise.resolve().then(task.start).then(value => ({ value }), error => ({ error }));
	// Acknowledge dispatch immediately: long EDA operations keep their original timeout,
	// not the MCP transport deadline. The caller awaits the actual local completion below.
	return { accepted: true };
}

async function schedule<T>(config: AiMcpConfig, session: string, target: EdaTarget, work: () => Promise<T>): Promise<T> {
	const random = new Uint32Array(4);
	if (typeof globalThis.crypto?.getRandomValues !== 'function')
		throw new Error('宿主不支持安全任务票据，请更新嘉立创客户端');
	globalThis.crypto.getRandomValues(random);
	const ticket = Array.from(random, n => n.toString(16).padStart(8, '0')).join('');
	const task: Pending = { target, start: work };
	pending.set(ticket, task);
	activeTickets.add(ticket);
	try {
		await cli(config, 'invoke', { session, code: execute, args: { target, ticket }, timeout: 10000 }, 12500);
	}
	catch (error) {
		if (!task.outcome)
			throw error;
	}
	finally {
		activeTickets.delete(ticket);
		pending.delete(ticket);
	}
	if (!task.outcome)
		throw new Error('CLI 未在当前插件会话中领取任务，请检查插件版本');
	const outcome = await task.outcome;
	if ('error' in outcome)
		throw outcome.error;
	return outcome.value as T;
}

export async function diagnoseEda(config: AiMcpConfig) {
	const mode = config.mode || 'native';
	const target = await edaDocument();
	if (!target)
		return { ok: false, mode, route: 'blocked', message: '请先打开目标工程的原理图或 PCB' };
	if (mode === 'native')
		return { ...target, ok: true, mode, route: 'native', message: '当前使用原生 API' };
	try {
		const sessionId = await findSession(config, target);
		const doctor = await cli(config, 'doctor', {});
		if (doctor?.connected !== true || doctor.versionMatch === false)
			throw new Error('CLI 未连接或编辑器版本不匹配');
		await schedule(config, sessionId, target, async () => true);
		return { ...target, ok: true, mode, route: 'cli', sessionId, version: doctor.bridgeVersion, message: '已核实 CLI、工程和活动文档，插件任务回环正常' };
	}
	catch (error) {
		const detail = String((error as Error).message);
		return { ...target, mode, ok: false, route: mode === 'prefer' ? 'native' : 'blocked', message: (config.token ? detail.replaceAll(config.token, '***') : detail).slice(0, 260) };
	}
}

export async function executeEda<T>(config: AiMcpConfig, method: string, expected: EdaTarget | undefined, work: () => Promise<T>, options: { progress?: Progress; cliOnly?: boolean; cancelled?: () => boolean } = {}): Promise<T> {
	const report = (route: Route, message: string) => {
		lastRoute = { method, route, message };
		options.progress?.(`${method} · ${message}`);
	};
	const guarded = async () => {
		if (options.cancelled?.())
			throw new Error('任务已取消');
		return work();
	};
	const strict = options.cliOnly || config.mode === 'cli';
	if (!config.enabled || config.mode === 'native' || !config.token) {
		if (strict) {
			report('blocked', '该操作需要已连接的官方 CLI');
			throw new Error('请配置本机官方 CLI 服务和 Token，再检测连接');
		}
		report('native', config.mode === 'native' ? '原生 API' : '未配置 CLI Token，使用原生 API');
		return guarded();
	}
	const target = await edaDocument();
	if (!target || (expected && !matches(target, expected))) {
		report('blocked', '目标工程或文档已变化');
		throw new Error('目标工程或文档已变化，未执行');
	}
	let started = false;
	try {
		const session = await findSession(config, target);
		return await schedule(config, session, target, async () => {
			started = true;
			report('cli', '官方 CLI · 已匹配活动文档');
			return guarded();
		});
	}
	catch (error) {
		// A claimed write is never reissued, including on HTTP timeout or a lost reply.
		if (started)
			throw error;
		if (strict || !matches(await edaDocument(), target)) {
			report('blocked', 'CLI 未能核实或目标已变化，未执行');
			throw error;
		}
		report('native', 'CLI 未领取任务，已核实当前文档并回退原生 API');
		return guarded();
	}
}
