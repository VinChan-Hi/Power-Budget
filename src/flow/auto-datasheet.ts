/** Only called by the host's library workflow, never with a model-supplied URL. */
import type { DatasheetKey, DatasheetMeta } from './datasheets';
import { getAiCapabilities } from './ai';
import { downloadDatasheet, publicHttps } from './datasheet-network';
import { listDatasheets, saveDatasheet } from './datasheets';

type Status = 'ready' | 'existing' | 'no_text' | 'unavailable' | 'disabled' | 'stopped' | 'timeout';

export interface AutoDatasheetResult extends Partial<Pick<DatasheetMeta, 'id' | 'title' | 'pageCount' | 'readablePages' | 'allowAi'>> {
	status: Status;
	note: string;
}

interface Job {
	requestId: string;
	key: DatasheetKey;
	url: string;
	ticket: string;
	deadline: number;
	shouldStop: () => boolean;
	phase: 'download' | 'queued' | 'parse' | 'save' | 'done';
	pdf?: Awaited<ReturnType<typeof downloadDatasheet>>;
	finish: (result: AutoDatasheetResult) => void;
	endSave: () => void;
}

const jobs = new Map<string, Job>();
const reservations = new Set<string>();
const LIMIT_MS = 55_000;
const FALLBACK = '可在「数据手册」面板查库并打开原页，下载后本地导入。';

function result(status: Status, note: string, meta?: DatasheetMeta): AutoDatasheetResult {
	return meta
		? { status, note, id: meta.id, title: meta.title, pageCount: meta.pageCount, readablePages: meta.readablePages, allowAi: meta.allowAi }
		: { status, note };
}

function networkAllowed(): boolean {
	try {
		return getAiCapabilities().webAccess === true && !eda.sys_Environment?.isOfflineMode?.()
			&& typeof eda.sys_ClientUrl?.request === 'function';
	}
	catch {
		return false;
	}
}

function stopped(job: Job): AutoDatasheetResult | undefined {
	let cancelled = true;
	try {
		cancelled = job.shouldStop();
	}
	catch { /* If the request is no longer readable, stop rather than save. */ }
	if (cancelled)
		return result('stopped', '本轮对话已停止，已停止自动导入。');
	if (Date.now() >= job.deadline)
		return result('timeout', `自动导入超时。${FALLBACK}`);
	if (!networkAllowed())
		return result('disabled', `联网能力已关闭或不可用。${FALLBACK}`);
	return undefined;
}

async function currentProject(projectId: string): Promise<boolean> {
	try {
		return (await eda.dmt_Project.getCurrentProjectInfo())?.uuid === projectId;
	}
	catch {
		return false;
	}
}

function active(job: Job): boolean {
	if (job.phase === 'done')
		return false;
	const reason = stopped(job);
	if (!reason)
		return true;
	job.finish(reason);
	return false;
}

async function checkScope(job: Job): Promise<boolean> {
	if (!active(job))
		return false;
	if (!await currentProject(job.key.projectId)) {
		job.finish(result('stopped', '当前工程已切换或不可读取，已停止自动导入。'));
		return false;
	}
	return active(job);
}

/** The library, panel and scoped reader must agree on their exact keys. */
export function normalizeDatasheetDevice(model: unknown, supplierId: unknown): Omit<DatasheetKey, 'projectId'> {
	const modelText = String(model ?? '').trim().replace(/\s+/g, ' ');
	if (!modelText || modelText.length > 256)
		throw new Error('请填写有效的器件型号（不超过 256 字符）');
	const supplier = String(supplierId ?? '').trim().toUpperCase().slice(0, 256);
	return { model: modelText, ...(supplier ? { supplierId: supplier } : {}) };
}

async function findExisting(job: Job): Promise<DatasheetMeta | undefined> {
	return (await listDatasheets(job.key)).find((meta) => {
		try {
			return meta.url && publicHttps(meta.url).href === job.url;
		}
		catch {
			return false;
		}
	});
}

function existing(meta: DatasheetMeta): AutoDatasheetResult {
	return result('existing', meta.allowAi
		? '同一来源的手册已存在，未重新下载或改动原资料。'
		: '同一来源的手册已存在，未重新下载或改动原资料。若要让 Agent 阅读，请先在「数据手册」面板核对并授权。', meta);
}

function newTicket(): string {
	if (typeof globalThis.crypto?.getRandomValues === 'function') {
		return Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
	}
	// Older EDA sandboxes have no Web Crypto. The ticket still requires the separate request and project identifiers.
	return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join('-');
}

/** Download one exact library candidate. The editor returns only the local PDF index to the host. */
export async function attachLibraryManual(
	requestId: string,
	projectId: string,
	device: Omit<DatasheetKey, 'projectId'>,
	url: string,
	shouldStop: () => boolean,
): Promise<AutoDatasheetResult> {
	if (!requestId.trim() || requestId.length > 256 || !projectId.trim() || projectId.length > 256)
		return result('unavailable', `缺少对话、工程或器件标识。${FALLBACK}`);
	if (shouldStop())
		return result('stopped', '本轮对话已停止，未开始自动导入。');
	if (!networkAllowed())
		return result('disabled', `联网能力已关闭或不可用。${FALLBACK}`);
	let href: string;
	try {
		href = publicHttps(url.trim()).href;
	}
	catch {
		return result('unavailable', `库入口不是可用的公网 HTTPS 地址。${FALLBACK}`);
	}
	let key: DatasheetKey;
	try {
		key = { projectId, ...normalizeDatasheetDevice(device.model, device.supplierId) };
	}
	catch {
		return result('unavailable', `缺少有效的库器件标识。${FALLBACK}`);
	}
	const reservation = JSON.stringify([projectId, key.model, key.supplierId || '', href]);
	if (jobs.has(requestId) || reservations.has(reservation) || reservations.size >= 3)
		return result('unavailable', `已有自动导入任务，未重复下载。${FALLBACK}`);
	const ticket = newTicket();
	reservations.add(reservation);
	return new Promise((resolve) => {
		let done = false;
		let preparing = true;
		let saving = false;
		let timer: ReturnType<typeof setInterval>;
		const release = () => {
			if (done && !preparing && !saving)
				reservations.delete(reservation);
		};
		const job: Job = {
			requestId,
			key,
			url: href,
			ticket,
			deadline: Date.now() + LIMIT_MS,
			shouldStop,
			phase: 'download',
			finish(outcome) {
				if (done)
					return;
				done = true;
				saving = job.phase === 'save';
				job.phase = 'done';
				job.pdf = undefined;
				clearInterval(timer);
				jobs.delete(requestId);
				release();
				resolve(outcome);
			},
			// Keep the URL reserved until an already-started storage transaction settles.
			endSave() {
				saving = false;
				release();
			},
		};
		jobs.set(requestId, job);
		let lastProjectCheck = Date.now();
		let checking = false;
		timer = setInterval(() => {
			if (!active(job) || checking || Date.now() - lastProjectCheck < 1000)
				return;
			lastProjectCheck = Date.now();
			checking = true;
			void checkScope(job).finally(() => {
				checking = false;
			});
		}, 200);
		void (async () => {
			if (!await checkScope(job))
				return;
			const meta = await findExisting(job);
			if (!await checkScope(job))
				return;
			if (meta) {
				job.finish(existing(meta));
				return;
			}
			let pdf: Job['pdf'];
			try {
				pdf = await downloadDatasheet(href, eda.sys_ClientUrl);
			}
			catch (error) {
				job.finish(result('unavailable', `库手册下载失败：${error instanceof Error ? error.message : '无法下载'} ${FALLBACK}`));
				return;
			}
			if (await checkScope(job)) {
				job.pdf = pdf;
				job.phase = 'queued';
			}
		})().catch(() => job.finish(result('unavailable', `无法准备手册资料。${FALLBACK}`))).finally(() => {
			preparing = false;
			release();
		});
	});
}

export function peekAutoDatasheet(projectId: string, requestId: unknown, webAccess: boolean) {
	const job = typeof requestId === 'string' ? jobs.get(requestId) : undefined;
	if (!job || job.key.projectId !== projectId || !webAccess || !active(job) || job.phase !== 'queued' || !job.pdf)
		return null;
	job.phase = 'parse';
	return { requestId: job.requestId, projectId, ticket: job.ticket, base64: job.pdf.base64, ttlMs: Math.max(0, job.deadline - Date.now()) };
}

export async function completeAutoDatasheet(projectId: string, requestId: unknown, ticket: unknown, pages: unknown, webAccess: boolean): Promise<boolean> {
	const job = typeof requestId === 'string' ? jobs.get(requestId) : undefined;
	if (!job || job.key.projectId !== projectId || job.ticket !== ticket || !webAccess || !active(job) || job.phase !== 'parse' || !job.pdf)
		return false;
	const pdf = job.pdf;
	job.phase = 'save'; // One claim and one completion, even while awaiting the library transaction.
	job.pdf = undefined;
	try {
		if (pages === null) {
			job.finish(result('unavailable', `未能解析下载的 PDF。${FALLBACK}`));
			return true;
		}
		if (!await checkScope(job))
			return false;
		const duplicate = await findExisting(job);
		if (!await checkScope(job))
			return false;
		if (duplicate) {
			job.finish(existing(duplicate));
			return true;
		}
		// 自动流程只接收经库器件核验的公开链接；手动文件仍走单独授权。
		const meta = await saveDatasheet(job.key, { ...pdf, pages: pages as string[], autoCache: true, allowAi: true }, async () => {
			if (!await checkScope(job))
				throw new Error('自动导入已停止或工程已切换。');
		});
		const storage = meta.temporary ? '仅保存到本次扩展会话。' : '已保存到手册资料库。';
		const eviction = meta.evicted ? `缓存满额，已淘汰最早缓存《${meta.evicted.title}》。` : '';
		job.finish(meta.readablePages
			? result('ready', `${storage}${eviction}公开库手册可供 Agent 读取。`, meta)
			: result('no_text', `${storage}${eviction}未提取到可读正文，可能是扫描件；未自动上传图片。`, meta));
		return true;
	}
	catch (error) {
		job.finish(result('unavailable', error instanceof Error ? error.message : `无法保存 PDF 或逐页索引。${FALLBACK}`));
		return false;
	}
	finally {
		job.endSave();
	}
}
