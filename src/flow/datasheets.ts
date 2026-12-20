import type { NodeCircuitPlan } from './node-circuit';

/** 宿主侧资料库。配置仅存字符串；PDF、逐页正文、视觉摘要分开读取，Agent 查询不读取原件。 */
export interface DatasheetKey {
	projectId: string;
	model: string;
	supplierId?: string;
}

export interface DatasheetMeta extends DatasheetKey {
	id: string;
	title: string;
	url?: string;
	revision?: string;
	pageCount: number;
	readablePages: number;
	allowAi: boolean;
	updatedAt: string;
	figurePages: number[];
	sizeBytes: number;
	indexedChars: number;
	source: 'local' | 'url';
	temporary?: boolean;
	warning?: string;
}

export interface DatasheetInput {
	id?: string;
	title: string;
	url?: string;
	revision?: string;
	allowAi: boolean;
	pages: string[];
	base64: string;
}

export interface DatasheetRequest {
	tool: 'readDatasheet' | 'searchDatasheetContent' | 'readDatasheetPages' | 'readDatasheetFigure' | 'getDeviceKnowledge';
	keywords?: string[];
	pages?: number[];
	page?: number;
}

interface Excerpt {
	page: number;
	text: string;
	figure?: string;
	source: 'text' | 'figure' | 'both' | 'none';
}

interface Evidence {
	topic: string;
	page: number;
	text: string;
	source: 'text' | 'figure';
}

export interface DatasheetResult {
	id: string;
	title: string;
	pageCount: number;
	pages: Excerpt[];
	knowledge?: Evidence[];
	truncated?: boolean;
	note?: string;
}

const MIB = 1024 * 1024;
const MAX_BYTES = 20 * MIB;
const MAX_PAGES = 1500;
const MAX_TEXT = 8 * MIB;
const MAX_FIGURES = 2 * MIB;
const CHUNK = 128 * 1024;
const MAX_STORED = 48 * MIB;
const MAX_SESSION = 64 * MIB;
const MAX_DOCS = 12;
const PREFIX = 'powerBudget.datasheets.v1.';
const CORRUPT = '资料缓存不完整或已损坏，请重新导入';
const DENIED = '资料不存在或不属于当前工程和器件';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function field(value: string, name: string, max: number): string {
	if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
		throw new Error(`${name}不能为空或超过 ${max} 个字符`);
	return value.trim();
}

function scope(key: DatasheetKey): DatasheetKey {
	const projectId = field(key.projectId, '工程标识', 256);
	const model = field(key.model, '器件型号', 256);
	const supplierId = key.supplierId === undefined || key.supplierId === '' ? undefined : field(key.supplierId, '供应商编号', 256);
	return { projectId, model, ...(supplierId ? { supplierId } : {}) };
}

function libraryName(key: DatasheetKey): string {
	// 不使用分隔符拼原字段，也不模糊匹配大小写、缺失供应商或相似型号。
	return PREFIX + encodeURIComponent(JSON.stringify([key.projectId, key.model, key.supplierId ?? '']));
}

function token(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function pdfSize(data: string): number {
	if (typeof data !== 'string' || !data || data.length > Math.ceil(MAX_BYTES / 3) * 4 || data.length % 4
		|| !/^[a-z0-9+/]+={0,2}$/i.test(data)) {
		throw new Error('请提供不超过 20 MiB 的 PDF 纯 base64 数据');
	}
	const size = data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
	if (size > MAX_BYTES)
		throw new Error('PDF 不得超过 20 MiB');
	// 宿主不一定有 atob。仅解码开头检查文件签名；结构、页数由导入端 PDF.js 解析。
	let head = '';
	for (let i = 0; i < data.length && head.length < 1028; i += 4) {
		const n = (alphabet.indexOf(data[i]) << 18) | (alphabet.indexOf(data[i + 1]) << 12)
			| (Math.max(0, alphabet.indexOf(data[i + 2])) << 6) | Math.max(0, alphabet.indexOf(data[i + 3]));
		head += String.fromCharCode(n >> 16, (n >> 8) & 255, n & 255);
	}
	if (!head.slice(0, 1028).includes('%PDF-'))
		throw new Error('未找到 PDF 文件头');
	return size;
}

interface Block {
	version: string;
	length: number;
}
interface Entry {
	meta: DatasheetMeta;
	pdf: Block;
	text: Block;
	figures: Block;
}
type Part = 'pdf' | 'text' | 'figures';
type Data = Record<Part, string>;
interface Library {
	key: DatasheetKey;
	name: string;
	entries: Entry[];
	unavailable: boolean;
}
const parts: Part[] = ['pdf', 'text', 'figures'];
const session = new Map<string, { entry: Entry; data: Data }>();

function size(entry: Entry): number {
	return entry.pdf.length + entry.text.length + entry.figures.length;
}

function sessionKey(name: string, id: string): string {
	return `${name}.${id}`;
}

function chunkKey(lib: Library, entry: Entry, part: Part, index: number): string {
	return `${lib.name}.${entry.meta.id}.${part}.${entry[part].version}.${index}`;
}

function open(key: DatasheetKey): Library {
	const name = libraryName(key);
	let raw: unknown;
	let unavailable = false;
	try {
		raw = eda.sys_Storage.getExtensionUserConfig(name);
	}
	catch {
		unavailable = true;
	}
	let entries: Entry[] = [];
	if (raw !== undefined && raw !== null) {
		try {
			entries = JSON.parse(String(raw));
			if (!Array.isArray(entries) || entries.length > MAX_DOCS || new Set(entries.map(e => e.meta.id)).size !== entries.length)
				throw new Error(CORRUPT);
			for (const entry of entries) {
				const m = entry.meta;
				if (m.projectId !== key.projectId || m.model !== key.model || m.supplierId !== key.supplierId
					|| typeof m.id !== 'string' || !/^[a-z0-9-]+$/.test(m.id) || typeof m.allowAi !== 'boolean' || m.temporary
					|| typeof m.updatedAt !== 'string' || !Number.isFinite(Date.parse(m.updatedAt))
					|| !Number.isInteger(m.pageCount) || m.pageCount < 1 || m.pageCount > MAX_PAGES
					|| parts.some(p => !/^[a-z0-9-]+$/.test(entry[p].version) || !Number.isInteger(entry[p].length) || entry[p].length <= 0)
					|| size(entry) > MAX_STORED) {
					throw new Error(CORRUPT);
				}
			}
		}
		catch {
			throw new Error('资料目录损坏或器件标识不匹配，已拒绝访问');
		}
	}
	for (const { entry } of session.values()) {
		if (libraryName(entry.meta) === name)
			entries.push(entry);
	}
	return { key, name, entries, unavailable };
}

// 一次只执行一个目录事务。每次重新读授权，不缓存持久化目录或已授权的查询结果。
let tail: Promise<void> = Promise.resolve();
function transaction<T>(key: DatasheetKey, work: (lib: Library) => T | Promise<T>, beforeOpen?: () => Promise<unknown>): Promise<T> {
	const exact = scope(key);
	const ready = beforeOpen ? tail.then(beforeOpen) : tail;
	const result = ready.then(() => work(open(exact)));
	tail = result.then(() => {}, () => {});
	return result;
}

function find(lib: Library, id: string): Entry {
	const entry = lib.entries.find(e => e.meta.id === id);
	if (!entry)
		throw new Error(lib.unavailable ? '扩展配置暂不可用，无法读取已保存的资料' : DENIED);
	return entry;
}

function copy(meta: DatasheetMeta): DatasheetMeta {
	return { ...meta, figurePages: [...meta.figurePages] };
}

// updatedAt 同时是面板确认的版本号。同一毫秒内的更新或系统时钟回拨也不能复用旧版本。
function nextUpdatedAt(old?: Entry): string {
	const now = Date.now();
	return new Date(old ? Math.max(now, Date.parse(old.meta.updatedAt) + 1) : now).toISOString();
}

function readPart(lib: Library, entry: Entry, part: Part): string {
	if (entry.meta.temporary)
		return session.get(sessionKey(lib.name, entry.meta.id))!.data[part];
	const { length } = entry[part];
	const chunks: string[] = [];
	for (let offset = 0; offset < length; offset += CHUNK) {
		const data = eda.sys_Storage.getExtensionUserConfig(chunkKey(lib, entry, part, offset / CHUNK));
		if (typeof data !== 'string' || data.length !== Math.min(length - offset, CHUNK))
			throw new Error(CORRUPT);
		chunks.push(data);
	}
	return chunks.join('');
}

function readIndex(lib: Library, entry: Entry, part: 'text' | 'figures'): string[] {
	const raw = readPart(lib, entry, part);
	try {
		const index = JSON.parse(raw);
		if (Array.isArray(index) && index.length === entry.meta.pageCount && index.every(v => typeof v === 'string'))
			return index;
	}
	catch { /* 不在异常中透露原文 */ }
	throw new Error(CORRUPT);
}

async function put(key: string, value: string): Promise<void> {
	if (!await eda.sys_Storage.setExtensionUserConfig(key, value))
		throw new Error('扩展配置写入失败');
}

async function cleanup(keys: string[]): Promise<boolean> {
	let ok = true;
	for (const key of keys) {
		try {
			if (!await eda.sys_Storage.deleteExtensionUserConfig(key))
				ok = false;
		}
		catch {
			ok = false;
		}
	}
	return ok;
}

function obsolete(lib: Library, old: Entry, next?: Entry): string[] {
	const keys: string[] = [];
	for (const part of parts) {
		if (old[part].version === next?.[part].version)
			continue;
		for (let i = 0; i * CHUNK < old[part].length; i++)
			keys.push(chunkKey(lib, old, part, i));
	}
	return keys;
}

function keepTemporary(lib: Library, entry: Entry, changed: Partial<Data>, reason: string): DatasheetMeta {
	const key = sessionKey(lib.name, entry.meta.id);
	const previous = session.get(key);
	let total = size(entry) - (previous ? size(previous.entry) : 0);
	for (const item of session.values())
		total += size(item.entry);
	if (total > MAX_SESSION)
		throw new Error(`${reason}，且会话缓存超过 64 Mi 字符，请先删除旧资料`);
	entry.meta = { ...entry.meta, temporary: true, warning: `${reason}。仅本次会话可用，重启后需重新导入。` };
	session.set(key, { entry, data: { ...previous?.data, ...changed } as Data });
	return copy(entry.meta);
}

/** 先写新版本块，再一次性切换目录。已持久化资料禁止用临时授权覆盖，防止重启后恢复旧授权。 */
async function commit(lib: Library, old: Entry | undefined, meta: DatasheetMeta, changed: Partial<Data>): Promise<DatasheetMeta> {
	const version = token();
	const block = (part: Part): Block => changed[part] === undefined ? old![part] : { version, length: changed[part].length };
	const next: Entry = { meta, pdf: block('pdf'), text: block('text'), figures: block('figures') };
	const entries = lib.entries.filter(e => !e.meta.temporary && e !== old);
	entries.push(next);
	const over = entries.reduce((sum, e) => sum + size(e), 0) > MAX_STORED;
	const staged: string[] = [];
	let reason = over ? '当前器件的永久缓存超过 48 Mi 字符' : '扩展配置不可用或空间不足';
	if (!old?.meta.temporary && !lib.unavailable && !over) {
		try {
			for (const part of parts) {
				const data = changed[part];
				if (data === undefined)
					continue;
				for (let offset = 0; offset < data.length; offset += CHUNK) {
					const key = chunkKey(lib, next, part, offset / CHUNK);
					await put(key, data.slice(offset, offset + CHUNK));
					staged.push(key);
				}
			}
			await put(lib.name, JSON.stringify(entries));
		}
		catch {
			if (!await cleanup(staged))
				reason += '，部分未提交缓存块未清除';
			if (old)
				throw new Error(`${reason}；更新失败，原资料和授权未改变`);
			return keepTemporary(lib, next, changed, reason);
		}
		const result = copy(meta);
		if (old && !await cleanup(obsolete(lib, old, next)))
			result.warning = '已更新，但部分旧缓存块未清除';
		return result;
	}
	if (old && !old.meta.temporary)
		throw new Error(`${reason}；更新失败，原资料和授权未改变`);
	return keepTemporary(lib, next, changed, reason);
}

export async function listDatasheets(key: DatasheetKey): Promise<DatasheetMeta[]> {
	return transaction(key, lib => lib.entries.map(e => copy(e.meta)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
}

export async function saveDatasheet(key: DatasheetKey, input: DatasheetInput): Promise<DatasheetMeta> {
	return transaction(key, (lib) => {
		const old = input.id === undefined ? undefined : find(lib, input.id);
		if (!old && lib.entries.length >= MAX_DOCS)
			throw new Error(`每个器件最多保存 ${MAX_DOCS} 份资料`);
		if (typeof input.allowAi !== 'boolean')
			throw new Error('请明确指定是否允许 Agent 读取');
		const title = field(input.title, '资料标题', 256);
		const url = input.url ? field(input.url, '来源链接', 4096) : undefined;
		if (url && !/^https?:\/\/[^\s/]+(?:\/\S*)?$/i.test(url))
			throw new Error('资料来源必须为 HTTP(S) 链接');
		const revision = input.revision ? field(input.revision, '资料版本', 128) : undefined;
		const { pages, base64 } = input;
		if (!Array.isArray(pages) || !pages.length || pages.length > MAX_PAGES)
			throw new Error('PDF 应为 1 至 1500 页');
		let indexedChars = 0;
		let readablePages = 0;
		for (const page of pages) {
			if (typeof page !== 'string' || page.length > 65536 || indexedChars + page.length > MAX_TEXT)
				throw new Error('正文须为逐页文本，每页最多 65536 字符，合计最多 8 Mi 字符');
			indexedChars += page.length;
			if (page.trim())
				readablePages++;
		}
		const meta: DatasheetMeta = {
			...lib.key,
			id: old?.meta.id ?? token(),
			title,
			url,
			revision,
			pageCount: pages.length,
			readablePages,
			allowAi: !old && input.allowAi,
			updatedAt: nextUpdatedAt(old),
			figurePages: [],
			sizeBytes: pdfSize(base64),
			indexedChars,
			source: url ? 'url' : 'local',
		};
		return commit(lib, old, meta, { pdf: base64, text: JSON.stringify(pages), figures: JSON.stringify(pages.map(() => '')) });
	});
}

export async function deleteDatasheet(key: DatasheetKey, id: string): Promise<void> {
	return transaction(key, async (lib) => {
		const old = find(lib, id);
		if (old.meta.temporary) {
			session.delete(sessionKey(lib.name, id));
			return;
		}
		const entries = lib.entries.filter(e => !e.meta.temporary && e !== old);
		if (entries.length)
			await put(lib.name, JSON.stringify(entries));
		else if (!await eda.sys_Storage.deleteExtensionUserConfig(lib.name))
			throw new Error('删除资料目录失败，原资料和授权未改变');
		if (!await cleanup(obsolete(lib, old)))
			throw new Error('已移除资料及授权，但部分扩展配置缓存块未清除');
	});
}

export async function setDatasheetAccess(key: DatasheetKey, id: string, allowAi: boolean): Promise<DatasheetMeta> {
	return transaction(key, (lib) => {
		const old = find(lib, id);
		if (typeof allowAi !== 'boolean')
			throw new Error('授权状态应为布尔值');
		return commit(lib, old, { ...old.meta, allowAi, updatedAt: nextUpdatedAt(old) }, {});
	});
}

/** 仅供宿主 PDF 查看/渲染，绝非 Agent 工具。 */
export async function getDatasheetPdf(key: DatasheetKey, id: string): Promise<string> {
	return transaction(key, (lib) => {
		const entry = find(lib, id);
		const data = readPart(lib, entry, 'pdf');
		if (pdfSize(data) !== entry.meta.sizeBytes)
			throw new Error(CORRUPT);
		return data;
	});
}

function pageNumber(page: number | undefined, count: number): number {
	if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > count)
		throw new Error(`请指定 1 至 ${count} 的整数页码`);
	return page;
}

/** 确认卡可能来自历史记录；写入前重新核对型号、授权、版本和未截断原文。 */
export async function verifyPlanSources(projectId: string, plans: NodeCircuitPlan[]): Promise<void> {
	const invalid = new Error('手册引用与当前器件、授权、版本或原文不符。请重新核对资料并生成方案。');
	for (const plan of plans) {
		if (plan.references === undefined)
			continue;
		if (!Array.isArray(plan.references) || plan.references.length > 12)
			throw invalid;
		for (const ref of plan.references) {
			if (!ref?.model || !plan.parts.some(p => p.name === ref.model && p.supplierId === ref.supplierId))
				throw invalid;
			await transaction({ projectId, model: ref.model, supplierId: ref.supplierId }, (lib) => {
				const entry = find(lib, ref.docId);
				if (!entry.meta.allowAi || entry.meta.updatedAt !== ref.updatedAt || entry.meta.title !== ref.title
					|| !['text', 'figure'].includes(ref.source) || typeof ref.quote !== 'string' || ref.quote.trim().length < 8 || ref.quote.length > 400) {
					throw invalid;
				}
				const page = pageNumber(ref.page, entry.meta.pageCount);
				const source = readIndex(lib, entry, ref.source === 'figure' ? 'figures' : 'text')[page - 1];
				if (!source.replace(/\s+/g, ' ').includes(ref.quote.replace(/\s+/g, ' ')))
					throw invalid;
			});
		}
	}
}

interface FigureConfirmation {
	updatedAt: string;
	checkProject: () => Promise<unknown>;
}

function figureSource(lib: Library, id: string, page: number, confirmation?: FigureConfirmation): Entry {
	const entry = find(lib, id);
	if (confirmation && entry.meta.updatedAt !== confirmation.updatedAt)
		throw new Error('资料版本或授权已变更，请重新打开手册并确认读图');
	pageNumber(page, entry.meta.pageCount);
	return entry;
}

/** 排到本次事务后再核验当前工程和版本，不在网络请求期间占用目录事务。 */
export async function checkDatasheetFigureSource(key: DatasheetKey, id: string, page: number, confirmation: FigureConfirmation): Promise<void> {
	return transaction(key, (lib) => {
		figureSource(lib, id, page, confirmation);
	}, confirmation.checkProject);
}

export async function saveDatasheetFigure(key: DatasheetKey, id: string, page: number, summary: string, confirmation?: FigureConfirmation): Promise<DatasheetMeta> {
	return transaction(key, (lib) => {
		// 宿主回填时必须在本次写事务内重新比对，不能使用网络请求前读取的目录。
		const old = figureSource(lib, id, page, confirmation);
		const figures = readIndex(lib, old, 'figures');
		figures[page - 1] = field(summary, '读图摘要', 8192);
		const data = JSON.stringify(figures);
		if (data.length > MAX_FIGURES)
			throw new Error('单份资料的读图索引最多 2 Mi 字符');
		const figurePages = figures.flatMap((v, i) => v ? [i + 1] : []);
		return commit(lib, old, { ...old.meta, updatedAt: nextUpdatedAt(old), figurePages }, { figures: data });
	}, confirmation?.checkProject);
}

// 只摘录来源，不推算器件参数。按专题分桶，避免首页多次出现的同一词占满档案。
const topics: [string, RegExp][] = [
	['典型应用', /典型(?:应用|电路)|应用(?:电路|示例|原理图)|参考设计|typical\s+(?:application|circuit|schematic)|application\s+(?:circuit|example)|reference design/i],
	['推荐值', /推荐|建议(?:值|使用)|元件选型|recommended|component selection|capacitor selection|inductor selection|\d\s*(?:[pnuμ]F|[nμu]H|[kM]?Ω)(?!\w)/i],
	['引脚', /引脚|管脚|端子功能|\bpins?\b|pinout|terminal functions?/i],
	['公式', /公式|计算|方程|equation|formula|calculat(?:e|ion)|[a-z][\w.()]*\s*=\s*\S/i],
	['电气特性', /电气特性|电气参数|工作条件|electrical characteristics|operating conditions/i],
	['绝对最大额定值', /绝对最大|极限参数|absolute maximum/i],
	['布局与散热', /布局|布线|热阻|散热|layout|thermal/i],
];

function terms(values: string[] | undefined): string[] {
	if (values === undefined)
		return [];
	if (!Array.isArray(values) || values.length > 12)
		throw new Error('每次最多检索 12 个关键词');
	return [...new Set(Array.from(values, s => field(s, '关键词', 96).toLowerCase()))];
}

function matches(text: string, words: string[]): { hits: number; start: number } {
	const lower = text.toLowerCase();
	let hits = 0;
	let start = text.length;
	for (const word of words) {
		const i = lower.indexOf(word);
		if (i >= 0) {
			hits++;
			start = Math.min(start, i);
		}
	}
	return { hits, start };
}

function excerpt(text: string, start: number, limit: number): string {
	if (text.length <= limit)
		return text;
	const offset = Math.min(text.length - limit, Math.max(0, start - Math.floor(limit / 3)));
	return (offset ? '…' : '') + text.slice(offset, offset + limit) + (offset + limit < text.length ? '…' : '');
}

function pageResult(page: number, text: string, figure: string): Excerpt {
	const source = text.trim() ? (figure ? 'both' : 'text') : (figure ? 'figure' : 'none');
	return { page, text, ...(figure ? { figure } : {}), source };
}

function knowledge(result: DatasheetResult, numbers: number[], texts: string[], figures: string[], words: string[]): void {
	const selected = topics.filter(([name, pattern]) => words.some(w => name.includes(w) || pattern.test(w)));
	const categories: [string, RegExp | undefined][] = selected.length ? selected : words.length ? [['关键词', undefined]] : topics;
	const items: Evidence[] = [];
	for (const [topic, pattern] of categories) {
		let count = 0;
		for (const page of numbers) {
			for (const source of ['text', 'figure'] as const) {
				const data = (source === 'text' ? texts : figures)[page - 1];
				if (!data)
					continue;
				const pos = pattern ? data.search(pattern) : matches(data, words).start;
				if (pos < 0 || pos === data.length)
					continue;
				if (++count > (categories.length === 1 ? 8 : 2)) {
					result.truncated = true;
					break;
				}
				const text = excerpt(data, pos, 420);
				items.push({ topic, page, source, text });
				let item = result.pages.find(p => p.page === page);
				if (!item) {
					item = pageResult(page, '', '');
					result.pages.push(item);
				}
				if (!item[source]?.includes(text)) {
					item[source] = item[source] ? `${item[source]}\n…\n${text}` : text;
					item.source = item.text && item.figure ? 'both' : source;
				}
			}
			if (count > (categories.length === 1 ? 8 : 2))
				break;
		}
	}
	result.knowledge = items;
	result.note = items.length ? '以下为原文或读图摘要的节选，请按页复核条件、单位及公式。' : '未找到对应的正文或读图证据。';
}

function search(result: DatasheetResult, numbers: number[], texts: string[], figures: string[], words: string[]): void {
	const ranked = numbers.map((page) => {
		const text = matches(texts[page - 1], words);
		const figure = matches(figures[page - 1], words);
		return { page, text, figure, score: text.hits + figure.hits };
	}).filter(r => r.score).sort((a, b) => b.score - a.score || a.page - b.page);
	result.pages = ranked.slice(0, 10).map(({ page, text, figure }) => pageResult(
		page,
		text.hits ? excerpt(texts[page - 1], text.start, 720) : '',
		figure.hits ? excerpt(figures[page - 1], figure.start, 480) : '',
	));
	if (ranked.length > result.pages.length)
		result.truncated = true;
	if (!ranked.length)
		result.note = '未找到匹配的正文或读图摘要。';
}

/** 页码从 1 开始。forAi 由宿主指定，不能取自模型参数；仅显式 false 表示本地用户查看。 */
export async function queryDatasheet(key: DatasheetKey, id: string, request: DatasheetRequest, forAi: boolean): Promise<DatasheetResult> {
	return transaction(key, (lib) => {
		const entry = find(lib, id);
		const { title, pageCount, allowAi } = entry.meta;
		if (forAi !== false && allowAi !== true)
			throw new Error('尚未授权 Agent 读取此资料');
		const result: DatasheetResult = { id, title, pageCount, pages: [] };
		const { tool } = request;
		if (tool === 'readDatasheetFigure') {
			const page = pageNumber(request.page, pageCount);
			const summary = readIndex(lib, entry, 'figures')[page - 1];
			result.pages.push(pageResult(page, '', summary));
			if (!summary)
				result.note = `第 ${page} 页尚未读图，暂无视觉识别摘要。`;
			return result;
		}
		if (!['readDatasheet', 'readDatasheetPages', 'searchDatasheetContent', 'getDeviceKnowledge'].includes(tool))
			throw new Error('未知资料查询操作');
		const words = terms(request.keywords);
		if (tool === 'searchDatasheetContent' && !words.length)
			throw new Error('请指定检索关键词');
		const requested = request.pages ?? (request.page === undefined ? undefined : [request.page]);
		if ((requested !== undefined || tool === 'readDatasheetPages') && (!Array.isArray(requested) || !requested.length || requested.length > 6))
			throw new Error('请指定 1 至 6 个页码');
		let numbers = requested ? [...new Set(Array.from(requested, n => pageNumber(n, pageCount)))] : Array.from({ length: pageCount }, (_, i) => i + 1);
		const texts = readIndex(lib, entry, 'text');
		const figures = readIndex(lib, entry, 'figures');
		if (tool === 'getDeviceKnowledge') {
			knowledge(result, numbers, texts, figures, words);
		}
		else if (words.length) {
			search(result, numbers, texts, figures, words);
		}
		else {
			if (!requested) {
				numbers = numbers.filter(n => texts[n - 1].trim() || figures[n - 1]);
				if (numbers.length > 3)
					result.truncated = true;
				numbers = numbers.slice(0, 3);
			}
			const max = !requested ? 1400 : forAi === false ? 65536 + 8192 : Math.min(10000, Math.floor(15000 / numbers.length));
			result.pages = numbers.map((page) => {
				const text = texts[page - 1];
				const figure = figures[page - 1];
				const budget = text && figure ? Math.min(Math.floor(max / 3), figure.length) : max;
				const limit = figure ? max - budget : max;
				if (text.length > limit || figure.length > budget)
					result.truncated = true;
				return pageResult(page, excerpt(text, 0, limit), excerpt(figure, 0, budget));
			});
			if (!result.pages.some(p => p.source !== 'none'))
				result.note = '无可读正文，尚未读图；请先对所需页面执行视觉识别。';
		}
		return result;
	});
}
