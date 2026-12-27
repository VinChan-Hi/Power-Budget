import type { NodeCircuitPlan } from './node-circuit';

/** 宿主侧资料库。配置仅存字符串；PDF、逐页正文、视觉摘要分开读取，Agent 查询不读取原件。 */
export interface DatasheetKey {
	projectId: string;
	model: string;
	supplierId?: string;
}

/** 仅用于用户显式打开已保存资料；不用于 Agent 白名单或写入作用域。 */
export interface SavedDatasheetDocument extends DatasheetKey {
	id: string;
}

interface EvictedDatasheet extends DatasheetKey {
	id: string;
	title: string;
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
	/** 自动缓存的首次保存时间；授权和读图不重排淘汰顺序。 */
	cachedAt?: string;
	/** 仅新增成功时返回，不入库。 */
	evicted?: EvictedDatasheet;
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
	/** 仅新增时生效；手动保存及替换不会自动淘汰资料。 */
	autoCache?: boolean;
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
const MAX_DOCS = 35;
const PREFIX = 'powerBudget.datasheets.v1.';
const CORRUPT = '资料缓存不完整或已损坏，请重新导入';
const DENIED = '资料不存在或不属于当前工程和器件';
const UNKNOWN_CAPACITY = '无法核对插件的手册总数，暂不能新增。已保存的手册不会被删除；请在支持读取扩展全部配置的宿主中重试。';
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
	raw: unknown;
	unavailable: boolean;
}
interface CacheSlot {
	lib: Library;
	entry: Entry;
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

function validCacheDate(value: unknown): value is string {
	return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function readDirectory(raw: unknown, key: DatasheetKey): Entry[] {
	try {
		const entries: Entry[] = JSON.parse(String(raw));
		// 容量只限制新增。升级前同一个器件就可能保存了 36～37 本，仍需正常读、改和删。
		if (!Array.isArray(entries) || new Set(entries.map(e => e.meta.id)).size !== entries.length)
			throw new Error(CORRUPT);
		for (const entry of entries) {
			const m = entry.meta;
			if (m.projectId !== key.projectId || m.model !== key.model || m.supplierId !== key.supplierId
				|| typeof m.id !== 'string' || !/^[a-z0-9-]+$/.test(m.id) || typeof m.allowAi !== 'boolean' || m.temporary
				|| typeof m.updatedAt !== 'string' || !Number.isFinite(Date.parse(m.updatedAt))
				|| (m.cachedAt !== undefined && !validCacheDate(m.cachedAt))
				|| !Number.isInteger(m.pageCount) || m.pageCount < 1 || m.pageCount > MAX_PAGES
				|| parts.some(p => !/^[a-z0-9-]+$/.test(entry[p].version) || !Number.isInteger(entry[p].length) || entry[p].length <= 0)
				|| size(entry) > MAX_STORED) {
				throw new Error(CORRUPT);
			}
		}
		return entries;
	}
	catch {
		throw new Error('资料目录损坏或器件标识不匹配，已拒绝访问');
	}
}

/** 与容量扫描共用目录识别规则；不读取正文分块，也不合并会话资料。 */
function savedLibraries(configs: Record<string, unknown>): Library[] {
	const libraries: Library[] = [];
	for (const name of Object.keys(configs)) {
		if (!name.startsWith(`${PREFIX}%5B`) || !name.endsWith('%5D'))
			continue;
		const tuple: unknown = JSON.parse(decodeURIComponent(name.slice(PREFIX.length)));
		if (!Array.isArray(tuple) || tuple.length !== 3 || !tuple.every(v => typeof v === 'string'))
			throw new Error(CORRUPT);
		const key = scope({ projectId: tuple[0], model: tuple[1], supplierId: tuple[2] });
		if (libraryName(key) !== name)
			throw new Error(CORRUPT);
		const raw = configs[name];
		libraries.push({ key, name, raw, entries: readDirectory(raw, key), unavailable: false });
	}
	return libraries;
}

function capacity(lib: Library, autoCache: boolean): { cachedAt?: string; victim?: CacheSlot } {
	let count = 0;
	let oldest: CacheSlot | undefined;
	let earliest = Infinity;
	let latest = -Infinity;
	const countEntries = (owner: Library) => {
		count += owner.entries.length;
		if (!autoCache)
			return;
		for (const entry of owner.entries) {
			if (entry.meta.cachedAt === undefined)
				continue;
			const time = Date.parse(entry.meta.cachedAt);
			if (!oldest || time < earliest || (time === earliest && sessionKey(owner.name, entry.meta.id) < sessionKey(oldest.lib.name, oldest.entry.meta.id))) {
				oldest = { lib: owner, entry };
				earliest = time;
			}
			latest = Math.max(latest, time);
		}
	};
	try {
		// 官方同步 API。只计 v1 目录中的条目，不遍历 PDF/索引内容，也不把孤立分块计为手册。
		const configs = eda.sys_Storage.getExtensionAllUserConfigs();
		if (Object.prototype.toString.call(configs) !== '[object Object]')
			throw new Error(UNKNOWN_CAPACITY);
		// 单键和全量快照不一致时拒绝落盘；不能用空目录覆盖已有手册。
		if (!lib.unavailable && (configs[lib.name] ?? undefined) !== (lib.raw ?? undefined))
			throw new Error(UNKNOWN_CAPACITY);
		for (const owner of savedLibraries(configs))
			countEntries(owner);
		for (const { entry } of session.values()) {
			const name = libraryName(entry.meta);
			countEntries({ key: entry.meta, name, entries: [entry], raw: undefined, unavailable: false });
		}
	}
	catch {
		// 无法辨认旧目录时不能把它当成空目录，否则降级到临时缓存也可能超额。
		throw new Error(UNKNOWN_CAPACITY);
	}
	// 不驱逐手动或旧版手册，也不为新增自动资料批量清理已超额的旧库。
	if (count >= MAX_DOCS && !(count === MAX_DOCS && oldest))
		throw new Error(`本插件最多保存 ${MAX_DOCS} 本手册（跨工程和器件，含临时手册），请先手动删除不再需要的手册。`);
	return autoCache ? { cachedAt: new Date(Math.max(Date.now(), latest + 1)).toISOString(), victim: count === MAX_DOCS ? oldest : undefined } : {};
}

function open(key: DatasheetKey, persistentOnly = false): Library {
	const name = libraryName(key);
	let raw: unknown;
	let unavailable = false;
	try {
		raw = eda.sys_Storage.getExtensionUserConfig(name);
	}
	catch {
		if (persistentOnly)
			throw new Error('扩展配置暂不可用，无法读取已保存的资料');
		unavailable = true;
	}
	const entries = raw === undefined || raw === null ? [] : readDirectory(raw, key);
	if (!persistentOnly) {
		for (const { entry } of session.values()) {
			if (libraryName(entry.meta) === name)
				entries.push(entry);
		}
	}
	return { key, name, entries, raw, unavailable };
}

// 一次只执行一个目录事务。每次重新读授权，不缓存持久化目录或已授权的查询结果。
let tail: Promise<void> = Promise.resolve();
function queued<T>(work: () => T | Promise<T>, beforeOpen?: () => Promise<unknown>): Promise<T> {
	const ready = beforeOpen ? tail.then(beforeOpen) : tail;
	const result = ready.then(work);
	tail = result.then(() => {}, () => {});
	return result;
}

function transaction<T>(key: DatasheetKey, work: (lib: Library) => T | Promise<T>, beforeOpen?: () => Promise<unknown>, persistentOnly = false): Promise<T> {
	const exact = scope(key);
	return queued(() => work(open(exact, persistentOnly)), beforeOpen);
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

function evictionResult(result: DatasheetMeta, victim: CacheSlot): DatasheetMeta {
	const { projectId, model, supplierId, id, title } = victim.entry.meta;
	result.evicted = { projectId, model, ...(supplierId ? { supplierId } : {}), id, title };
	return result;
}

async function unlinkCached(victim: CacheSlot): Promise<void> {
	const { lib, entry } = victim;
	if (eda.sys_Storage.getExtensionUserConfig(lib.name) !== lib.raw)
		throw new Error('最旧自动缓存所在目录已变更');
	const entries = lib.entries.filter(e => e !== entry);
	if (entries.length)
		await put(lib.name, JSON.stringify(entries));
	else if (!await eda.sys_Storage.deleteExtensionUserConfig(lib.name))
		throw new Error('最旧自动缓存目录无法删除');
}

async function finishEviction(result: DatasheetMeta, victim: CacheSlot): Promise<DatasheetMeta> {
	if (victim.entry.meta.temporary)
		session.delete(sessionKey(victim.lib.name, victim.entry.meta.id));
	else if (!await cleanup(obsolete(victim.lib, victim.entry)))
		result.warning = `${result.warning ?? ''}已淘汰最旧自动缓存，但部分旧缓存块未清除。`;
	return evictionResult(result, victim);
}

async function keepTemporary(lib: Library, entry: Entry, changed: Partial<Data>, reason: string, victim?: CacheSlot): Promise<DatasheetMeta> {
	const key = sessionKey(lib.name, entry.meta.id);
	const previous = session.get(key);
	let total = size(entry) - (previous ? size(previous.entry) : 0) - (victim?.entry.meta.temporary ? size(victim.entry) : 0);
	for (const item of session.values())
		total += size(item.entry);
	if (total > MAX_SESSION)
		throw new Error(`${reason}，且会话缓存超过 64 Mi 字符，请先删除旧资料`);
	entry.meta = { ...entry.meta, temporary: true, warning: `${reason}。仅本次会话可用，重启后需重新导入。` };
	if (victim && !victim.entry.meta.temporary) {
		try {
			await unlinkCached(victim);
		}
		catch {
			throw new Error(`${reason}，且无法安全淘汰最旧的自动缓存；本次未保存新手册`);
		}
	}
	session.set(key, { entry, data: { ...previous?.data, ...changed } as Data });
	const result = copy(entry.meta);
	return victim ? finishEviction(result, victim) : result;
}

/** 先写新版本块，再一次性切换目录。已持久化资料禁止用临时授权覆盖，防止重启后恢复旧授权。 */
async function commit(lib: Library, old: Entry | undefined, meta: DatasheetMeta, changed: Partial<Data>, victim?: CacheSlot): Promise<DatasheetMeta> {
	const version = token();
	const block = (part: Part): Block => changed[part] === undefined ? old![part] : { version, length: changed[part].length };
	const next: Entry = { meta, pdf: block('pdf'), text: block('text'), figures: block('figures') };
	const sameDirectory = victim && !victim.entry.meta.temporary && victim.lib.name === lib.name;
	const entries = lib.entries.filter(e => !e.meta.temporary && e !== old && !(sameDirectory && e.meta.id === victim.entry.meta.id));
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
			return keepTemporary(lib, next, changed, reason, victim);
		}
		const result = copy(meta);
		if (victim) {
			if (!sameDirectory && !victim.entry.meta.temporary) {
				// 多个器件目录不能一起写入。先提交新目录；淘汰目录切换失败则恢复新目录，旧块始终保留到切换成功。
				try {
					await unlinkCached(victim);
				}
				catch {
					try {
						if (typeof lib.raw === 'string')
							await put(lib.name, lib.raw);
						else if (!await eda.sys_Storage.deleteExtensionUserConfig(lib.name))
							throw new Error('目录回滚失败');
					}
					catch {
						throw new Error('淘汰及新目录回滚失败；旧手册未主动清除，新手册可能已保存，请检查缓存容量');
					}
					const cleaned = await cleanup(staged);
					throw new Error(`无法安全淘汰最旧的自动缓存；本次未保存新手册${cleaned ? '' : '，部分未提交缓存块未清除'}`);
				}
			}
			return finishEviction(result, victim);
		}
		if (old && !await cleanup(obsolete(lib, old, next)))
			result.warning = '已更新，但部分旧缓存块未清除';
		return result;
	}
	if (old && !old.meta.temporary)
		throw new Error(`${reason}；更新失败，原资料和授权未改变`);
	return keepTemporary(lib, next, changed, reason, victim);
}

export async function listDatasheets(key: DatasheetKey): Promise<DatasheetMeta[]> {
	return transaction(key, lib => lib.entries.map(e => copy(e.meta)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
}

/** 显式挑选元数据，目录中的额外字段和其他扩展配置绝不透传给面板。 */
function savedMetadata(meta: DatasheetMeta): DatasheetMeta {
	const { projectId, model, supplierId, id, title, url, revision, pageCount, readablePages, allowAi, updatedAt, figurePages, sizeBytes, indexedChars, source, cachedAt } = meta;
	if (typeof title !== 'string' || !title.trim() || title.length > 256
		|| (url !== undefined && (typeof url !== 'string' || url.length > 4096))
		|| (revision !== undefined && (typeof revision !== 'string' || revision.length > 128))
		|| !Number.isInteger(readablePages) || readablePages < 0 || readablePages > pageCount
		|| !Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_BYTES
		|| !Number.isInteger(indexedChars) || indexedChars < 0 || indexedChars > MAX_TEXT
		|| !Array.isArray(figurePages) || figurePages.some(page => !Number.isInteger(page) || page < 1 || page > pageCount)
		|| !['local', 'url'].includes(source)) {
		throw new Error(CORRUPT);
	}
	return {
		projectId,
		model,
		...(supplierId ? { supplierId } : {}),
		id,
		title,
		...(url !== undefined ? { url } : {}),
		...(revision !== undefined ? { revision } : {}),
		pageCount,
		readablePages,
		allowAi,
		updatedAt,
		figurePages: [...figurePages],
		sizeBytes,
		indexedChars,
		source,
		...(cachedAt !== undefined ? { cachedAt } : {}),
	};
}

/** 用户的跨工程持久资料目录；不读取任何正文分块或会话候选。 */
export async function listSavedDatasheets(): Promise<DatasheetMeta[]> {
	return queued(() => {
		try {
			const configs = eda.sys_Storage.getExtensionAllUserConfigs();
			if (Object.prototype.toString.call(configs) !== '[object Object]')
				throw new Error(CORRUPT);
			return savedLibraries(configs).flatMap(lib => lib.entries.map(entry => savedMetadata(entry.meta))).sort((a, b) => {
				const time = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
				const left = sessionKey(libraryName(a), a.id);
				const right = sessionKey(libraryName(b), b.id);
				return time || (left < right ? -1 : left > right ? 1 : 0);
			});
		}
		catch {
			throw new Error('无法读取已保存的手册目录：扩展配置枚举不可用或资料目录损坏，请重试。');
		}
	});
}

function savedDocument(document: SavedDatasheetDocument): SavedDatasheetDocument {
	if (!document || typeof document !== 'object' || Array.isArray(document)
		|| Object.keys(document).some(name => !['projectId', 'model', 'supplierId', 'id'].includes(name))
		|| typeof document.id !== 'string' || !/^[a-z0-9-]+$/.test(document.id)) {
		throw new Error('已保存资料的归属标识或资料 ID 无效');
	}
	const key = scope(document);
	if (key.projectId !== document.projectId || key.model !== document.model
		|| (document.supplierId !== undefined && document.supplierId !== '' && key.supplierId !== document.supplierId)) {
		throw new Error('已保存资料的归属标识无效');
	}
	return { ...key, id: document.id };
}

/** beforeOpen 在本次写入排到队首后执行，可重新核对工程或请求有效性。 */
export async function saveDatasheet(key: DatasheetKey, input: DatasheetInput, beforeOpen?: () => Promise<unknown>): Promise<DatasheetMeta> {
	return transaction(key, (lib) => {
		const old = input.id === undefined ? undefined : find(lib, input.id);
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
			allowAi: input.allowAi,
			updatedAt: nextUpdatedAt(old),
			figurePages: [],
			sizeBytes: pdfSize(base64),
			indexedChars,
			source: url ? 'url' : 'local',
		};
		const { cachedAt, victim } = old ? {} : capacity(lib, input.autoCache === true);
		if (cachedAt !== undefined)
			meta.cachedAt = cachedAt;
		return commit(lib, old, meta, { pdf: base64, text: JSON.stringify(pages), figures: JSON.stringify(pages.map(() => '')) }, victim);
	}, beforeOpen);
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

/** 用户在全库手册视图显式删除；document 必须完整描述原归属，不能按当前器件猜测。 */
export async function deleteSavedDatasheet(document: SavedDatasheetDocument): Promise<void> {
	const ref = savedDocument(document);
	return deleteDatasheet(ref, ref.id);
}

export async function setDatasheetAccess(key: DatasheetKey, id: string, allowAi: boolean): Promise<DatasheetMeta> {
	return transaction(key, (lib) => {
		const old = find(lib, id);
		if (typeof allowAi !== 'boolean')
			throw new Error('授权状态应为布尔值');
		return commit(lib, old, { ...old.meta, allowAi, updatedAt: nextUpdatedAt(old) }, {});
	});
}

function readPdf(key: DatasheetKey, id: string, persistentOnly: boolean): Promise<string> {
	return transaction(key, (lib) => {
		const entry = find(lib, id);
		const data = readPart(lib, entry, 'pdf');
		if (pdfSize(data) !== entry.meta.sizeBytes)
			throw new Error(CORRUPT);
		return data;
	}, undefined, persistentOnly);
}

/** 仅供宿主 PDF 查看/渲染，绝非 Agent 工具。 */
export async function getDatasheetPdf(key: DatasheetKey, id: string): Promise<string> {
	return readPdf(key, id, false);
}

/** 显式归属必须命中持久目录；不能回退到同 ID 的会话资料。 */
export async function getSavedDatasheetPdf(document: SavedDatasheetDocument): Promise<string> {
	const key = savedDocument(document);
	return readPdf(key, key.id, true);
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
	return readQuery(key, id, request, forAi, false);
}

export async function querySavedDatasheet(document: SavedDatasheetDocument, request: DatasheetRequest): Promise<DatasheetResult> {
	const key = savedDocument(document);
	return readQuery(key, key.id, request, false, true);
}

function readQuery(key: DatasheetKey, id: string, request: DatasheetRequest, forAi: boolean, persistentOnly: boolean): Promise<DatasheetResult> {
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
	}, undefined, persistentOnly);
}
