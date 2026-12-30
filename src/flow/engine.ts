/**
 * 电源预算 / EDA 引擎
 *
 * 只做三件事：
 * 1. 把流程图节点写成真实的原理图器件、电源符号与导线；
 * 2. 从原理图器件属性与网表回读，重建流程图（原理图 → 流程图）；
 * 3. 提供元件库检索。
 *
 * 已实测的 EDA 行为（见 scripts/api-probe.js）：
 * - Source 类接口返回 { ok, value } 信封，文档层接口直接返回值；
 * - 网络符号只有落在**导线端点**上才会成网，直接贴在引脚上不成网；
 * - 器件自定义属性可通过 properties 写入，并能在 getState_OtherProperty() 读回。
 */
import type {
	BoundSchematicDevice,
	DeviceSummary,
	FlowBinding,
	FlowCircuitBinding,
	FlowCoreImport,
	FlowEdge,
	FlowEdgeGeometry,
	FlowEdgeSignal,
	FlowGraph,
	FlowModulePart,
	FlowNode,
	FlowNodePower,
	FlowRole,
	GenerateResult,
	ImportCoreComponentsResult,
	SchematicContext,
	SchematicOperationResult,
	SchematicOperationsResult,
	SchematicPageGeometry,
	SchematicRestorePoint,
	SchematicRestoreResult,
	SchematicSnapshot,
	SchematicSnapshotComponent,
	SchematicSnapshotNetFlag,
	SchematicSnapshotNetPort,
	SchematicSnapshotPin,
	SchematicSnapshotWire,
} from './types';
import { parsePinNets } from './circuit-check';
import { publicHttps } from './datasheet-network';
import { verifyNativePackage } from './multipart';
import { normalizeEdgePower, normalizePcbInfo } from './trace-width';
import { PROP, ROLE_LABEL } from './types';

const E = () => eda as any;

/** 拆 Source 接口的 { ok, value } 信封；文档层结果原样返回 */
function unwrap<T>(result: any): T {
	if (result && typeof result === 'object' && 'ok' in result) {
		if (result.ok)
			return result.value as T;
		throw new Error(`EDA 调用失败：${JSON.stringify(result.error)}`);
	}
	return result as T;
}

function storageKey(projectId: string): string {
	return `powerBudget.graph.${projectId}`;
}

function revisionKey(projectId: string): string {
	return `powerBudget.revision.${projectId}`;
}

/** 读取流程图修订号 */
export async function getRevision(projectId: string): Promise<number> {
	try {
		const value = E().sys_Storage.getExtensionUserConfig(revisionKey(projectId));
		return Number(value) || 0;
	}
	catch {
		return 0;
	}
}

export interface ProjectSchematicEntry {
	uuid: string;
	name: string;
	boardName?: string;
	pages: Array<{ uuid: string; name: string }>;
}

interface ResolvedProjectPage {
	pageUuid: string;
	pageName: string;
	schematicUuid: string;
	schematicName: string;
	boardName: string;
}

/** 当前流程图绑定的板子范围；用于阻止跨板子解析/跳转 */
export interface CircuitBoardScope {
	projectId?: string;
	/** 有值表示 Board 级别范围；为空时按独立原理图 UUID 限定 */
	boardName?: string;
	schematicUuid?: string;
}

function projectDisplayName(info: any): string {
	return String(info?.friendlyName || info?.name || '未命名工程');
}

/**
 * 收集当前工程里的全部原理图与图页。
 * 工程树中既可能有板子下属的原理图（Board.schematic），也可能有游离原理图（Schematic）。
 */
function collectProjectSchematics(info: any): ProjectSchematicEntry[] {
	const entries = new Map<string, ProjectSchematicEntry>();
	const add = (raw: any, boardName?: string): void => {
		if (!raw || typeof raw !== 'object' || !raw.uuid)
			return;
		const pages = Array.isArray(raw.page)
			? raw.page
					.filter((page: any) => page && page.uuid)
					.map((page: any) => ({ uuid: String(page.uuid), name: String(page.name || '图页') }))
			: [];
		if (!pages.length)
			return;
		const uuid = String(raw.uuid);
		if (entries.has(uuid))
			return;
		entries.set(uuid, {
			uuid,
			name: String(raw.name || ''),
			boardName: raw.parentBoardName ? String(raw.parentBoardName) : boardName,
			pages,
		});
	};
	for (const item of Array.isArray(info?.data) ? info.data : []) {
		if (!item || typeof item !== 'object')
			continue;
		const itemType = String(item.itemType || '');
		if (item.schematic)
			add(item.schematic, itemType === 'Board' ? String(item.name || '') : undefined);
		if (Array.isArray(item.page) && (itemType === 'Schematic' || itemType === 'CBB Schematic'))
			add(item);
	}
	return [...entries.values()];
}

function contextFromPage(project: any, entry: ProjectSchematicEntry, page: { uuid: string; name: string }): SchematicContext {
	return {
		projectId: String(project.uuid),
		projectName: projectDisplayName(project),
		boardName: entry.boardName || '',
		schematicUuid: entry.uuid,
		schematicName: entry.name,
		pageUuid: page.uuid,
		pageName: page.name,
	};
}

/** 当前工程的全部原理图与图页（用于校验绑定并导出 PDF） */
export async function getProjectSchematicEntries(): Promise<{
	projectId: string;
	projectName: string;
	entries: ProjectSchematicEntry[];
}> {
	const info = await E().dmt_Project.getCurrentProjectInfo();
	if (!info)
		throw new Error('请先在嘉立创 EDA 专业版中打开一个工程');
	return {
		projectId: String(info.uuid),
		projectName: projectDisplayName(info),
		entries: collectProjectSchematics(info),
	};
}

function findContextByPageUuid(project: any, pageUuid: string): SchematicContext | undefined {
	for (const entry of collectProjectSchematics(project)) {
		const page = entry.pages.find(item => item.uuid === pageUuid);
		if (page)
			return contextFromPage(project, entry, page);
	}
	return undefined;
}

/** 通过当前焦点图页/原理图信息补全上下文（不打开或切换文档） */
async function currentSchematicContext(project: any, pageUuidHint?: string): Promise<SchematicContext | undefined> {
	let page: any;
	let schematic: any;
	try {
		page = await E().dmt_Schematic?.getCurrentSchematicPageInfo?.();
	}
	catch {
		page = undefined;
	}
	try {
		schematic = await E().dmt_Schematic?.getCurrentSchematicInfo?.();
	}
	catch {
		schematic = undefined;
	}
	const pageUuid = String(page?.uuid || pageUuidHint || '');
	if (pageUuid) {
		const fromTree = findContextByPageUuid(project, pageUuid);
		if (fromTree)
			return fromTree;
	}
	const schematicPages: any[] = Array.isArray(schematic?.page) ? schematic.page : [];
	const pageName = String(page?.name || schematicPages.find((item: any) => String(item?.uuid) === pageUuid)?.name || '');
	const schematicUuid = String(schematic?.uuid || page?.parentSchematicUuid || '');
	if (!pageUuid || !pageName || !schematicUuid || !schematic?.name)
		return undefined;
	const entry = collectProjectSchematics(project).find(item => item.uuid === schematicUuid);
	return {
		projectId: String(project.uuid),
		projectName: projectDisplayName(project),
		boardName: entry?.boardName || String(schematic?.parentBoardName || ''),
		schematicUuid,
		schematicName: String(schematic.name),
		pageUuid,
		pageName,
	};
}

/** 取当前焦点所在的原理图图页；焦点不在原理图页时返回 undefined */
async function getActiveSchematicContext(project: any): Promise<SchematicContext | undefined> {
	let doc: any;
	try {
		doc = await E().dmt_SelectControl?.getCurrentDocumentInfo?.();
	}
	catch {
		doc = undefined;
	}
	if (doc?.uuid) {
		const fromTree = findContextByPageUuid(project, String(doc.uuid));
		if (fromTree)
			return fromTree;
		if (Number(doc.documentType) === 1)
			return await currentSchematicContext(project, String(doc.uuid));
		return undefined;
	}
	return await currentSchematicContext(project);
}

/**
 * 取当前工程与原理图上下文。
 * 优先使用当前激活的原理图图页，让绑定、定位与预览都能对应到用户正在看的图纸；
 * 当焦点不在原理图（或宿主不提供当前文档信息）时，回退到工程内第一张可用图页。
 */
export async function getContext(): Promise<SchematicContext> {
	const info = await E().dmt_Project.getCurrentProjectInfo();
	if (!info)
		throw new Error('请先在嘉立创 EDA 专业版中打开一个工程');
	const entries = collectProjectSchematics(info);
	const active = await getActiveSchematicContext(info);
	if (active)
		return active;
	const entry = entries.find(item => item.boardName) ?? entries[0];
	if (!entry)
		throw new Error('当前工程没有可用的原理图图页');
	return contextFromPage(info, entry, entry.pages[0]);
}

/** 打开图页并等待画布就绪（读取网表/器件的前置条件） */
async function ensurePageOpen(ctx: SchematicContext): Promise<void> {
	const tabId = await E().dmt_EditorControl.openDocument(ctx.pageUuid);
	if (tabId)
		await E().dmt_EditorControl.waitForDocumentReady(tabId);
}

/** 元件库检索 */
export async function searchDevices(keyword: string, limit = 20): Promise<DeviceSummary[]> {
	const key = (keyword || '').trim();
	if (!key)
		return [];
	const lib = E().lib_Device;
	const exactId = /^C\d+$/i.test(key) ? key.toUpperCase() : '';
	const normalize = (list: any[]) => list.map(item => ({
		name: item.name,
		uuid: item.uuid,
		libraryUuid: item.libraryUuid || item.symbol?.libraryUuid || '',
		symbolUuid: item.symbol?.uuid ?? item.symbolUuid,
		symbolLibraryUuid: item.symbol?.libraryUuid || item.libraryUuid || '',
		symbolName: item.symbol?.name ?? item.symbolName ?? item.name,
		supplierId: String(item.otherProperty?.['Supplier Part'] || item.supplierId || '').trim() || undefined,
		manufacturer: item.otherProperty?.Manufacturer || item.manufacturer,
		description: item.description,
		footprintName: item.footprint?.name ?? item.footprintName,
		...libraryDatasheetFields(item.otherProperty),
	}));
	if (exactId && typeof lib.searchByProperties === 'function') {
		try {
			const exact = normalize(unwrap<any[]>(await lib.searchByProperties({ supplierId: exactId }, undefined, undefined, undefined, limit, 1)) || []);
			const matching = exact.filter(item => item.supplierId?.toUpperCase() === exactId);
			const hydrated: DeviceSummary[] = [];
			for (const item of matching) {
				if (item.libraryUuid) {
					hydrated.push(item);
					continue;
				}
				// searchByProperties 是精确命中，但结果通常不带 libraryUuid/symbol.libraryUuid；
				// 用同 uuid 的 lib.get 补齐，避免退化为关键词搜索而漏掉精确 C 编号。
				try {
					const detail = unwrap<any>(await lib.get(item.uuid));
					if (!detail || detail.uuid !== item.uuid || !detail.libraryUuid)
						continue;
					const symbol = detail.association?.symbol;
					const extra = libraryDatasheetFields(detail.property?.otherProperty, detail.property);
					hydrated.push({
						...item,
						libraryUuid: detail.libraryUuid,
						symbolUuid: symbol?.uuid || item.symbolUuid,
						symbolLibraryUuid: symbol?.libraryUuid || detail.libraryUuid,
						symbolName: symbol?.name || item.symbolName,
						supplierId: item.supplierId || String(detail.property?.supplierId || detail.property?.otherProperty?.['Supplier Part'] || '').trim() || undefined,
						manufacturer: item.manufacturer || detail.property?.manufacturer || detail.property?.otherProperty?.Manufacturer,
						description: item.description || detail.description,
						footprintName: item.footprintName || detail.association?.footprint?.name,
						...extra,
						...(item.datasheetLinks ? { datasheetLinks: item.datasheetLinks } : {}),
					});
				}
				catch { /* 该条无法补齐时跳过，仍由下方常规搜索兜底。 */ }
			}
			if (hydrated.some(item => item.name && item.libraryUuid))
				return hydrated;
		}
		catch { /* 精确查询不可用时用常规搜索，结果仍严格按 C 编号过滤。 */ }
	}
	const list = normalize(unwrap<any[]>(await lib.search(key, undefined, undefined, undefined, limit, 1)) || []);
	return exactId ? list.filter(item => item.supplierId?.toUpperCase() === exactId) : list;
}

function libraryDatasheetFields(...fields: unknown[]): { datasheetLinks?: string[] } {
	const urls = new Set<string>();
	for (const field of fields) {
		if (!field || typeof field !== 'object')
			continue;
		for (const [label, value] of Object.entries(field)) {
			if (typeof value !== 'string' || !/^(?:data[\s_-]*sheet(?:[\s_-]*(?:url|link))?|pdf|数据手册(?:链接)?|规格书(?:链接)?|技术文档)$/i.test(label.trim()))
				continue;
			for (const url of value.slice(0, 4096).match(/https:\/\/[^\s"'<>\])]+/gi) || []) {
				try {
					urls.add(publicHttps(url).href);
				}
				catch { /* 非公网 HTTPS 属性不作为资料候选。 */ }
				if (urls.size >= 4)
					return { datasheetLinks: [...urls] };
			}
		}
	}
	return urls.size ? { datasheetLinks: [...urls] } : {};
}

/** 自动下载优先走立创 item 的规格书预览页；商品详情页只保留为人工打开线索。 */
function prioritizeLibraryDatasheetLinks(links: string[]): string[] {
	return [...new Set(links)].sort((a, b) =>
		Number(/^https:\/\/item\.szlcsc\.com\/datasheet\//i.test(b)) - Number(/^https:\/\/item\.szlcsc\.com\/datasheet\//i.test(a)));
}

/** 详情链接只是线索，不下载、不自动授权、也不是手册正文。 */
export async function readLibraryDatasheetLinks(device: DeviceSummary): Promise<{ links: string[]; detailStatus: string; subPartNames?: string[]; symbol?: { uuid: string; libraryUuid: string } }> {
	const lib = E().lib_Device;
	if (typeof lib.get !== 'function' || !device.uuid)
		return { links: prioritizeLibraryDatasheetLinks(device.datasheetLinks || []), detailStatus: 'unavailable' };
	try {
		const detail = unwrap<any>(device.libraryUuid ? await lib.get(device.uuid, device.libraryUuid) : await lib.get(device.uuid));
		if (detail?.uuid !== device.uuid || (device.libraryUuid && detail?.libraryUuid !== device.libraryUuid))
			return { links: prioritizeLibraryDatasheetLinks(device.datasheetLinks || []), detailStatus: 'identity-unverified' };
		const id = detail.property?.otherProperty?.['Supplier Part'] || detail.property?.supplierId;
		if (id && String(id).trim().toUpperCase() !== device.supplierId?.toUpperCase())
			return { links: prioritizeLibraryDatasheetLinks(device.datasheetLinks || []), detailStatus: 'identity-unverified' };
		const extra = libraryDatasheetFields(detail.property?.otherProperty, detail.property);
		const symbol = detail.association?.symbol;
		const subPartNames = Array.isArray(detail.subPartNames) && detail.subPartNames.length <= 16
			&& detail.subPartNames.every((n: unknown) => typeof n === 'string' && n.trim() && n.length <= 64)
			? [...new Set<string>(detail.subPartNames)]
			: undefined;
		return { links: prioritizeLibraryDatasheetLinks([...(device.datasheetLinks || []), ...(extra.datasheetLinks || [])]).slice(0, 4), detailStatus: 'checked', subPartNames, ...(typeof symbol?.uuid === 'string' && typeof symbol?.libraryUuid === 'string' ? { symbol: { uuid: symbol.uuid, libraryUuid: symbol.libraryUuid } } : {}) };
	}
	catch {
		return { links: prioritizeLibraryDatasheetLinks(device.datasheetLinks || []), detailStatus: 'unavailable' };
	}
}

/** 读取工艺属性（兼容 getState_OtherProperty 与直接字段） */
function otherProps(component: any): Record<string, string> {
	const props = typeof component.getState_OtherProperty === 'function' ? component.getState_OtherProperty() : undefined;
	return props && typeof props === 'object' ? props : {};
}

/** 引脚名匹配 */
function pickPin(pins: any[], explicit: string | undefined, patterns: RegExp[], preferredSide?: string): any {
	if (explicit) {
		const hit = pins.find(pin => pin.pinName === explicit || pin.pinNumber === explicit);
		if (hit)
			return hit;
	}
	const hits = pins.filter(pin => patterns.some(pattern => pattern.test(pin.pinName || '')));
	if (hits.length > 1 && preferredSide)
		return hits.find(pin => pin.side === preferredSide) ?? hits[0];
	return hits[0];
}

/** 依据引脚所在边计算引出线终点 */
function outwardPoint(pin: any, distance = 150): { x: number; y: number } {
	switch (pin.side) {
		case 'left':
			return { x: pin.x - distance, y: pin.y };
		case 'right':
			return { x: pin.x + distance, y: pin.y };
		case 'top':
			return { x: pin.x, y: pin.y - distance };
		case 'bottom':
			return { x: pin.x, y: pin.y + distance };
		default:
			return { x: pin.x - distance, y: pin.y };
	}
}

/** 原理图坐标 → 流程图坐标 */
export function schematicToFlow(x: number, y: number): { x: number; y: number } {
	return { x: Math.max(0, Math.round((x - 1200) / 6)), y: Math.max(0, Math.round((y - 900) / 6)) };
}

const FLOW_NODE_DEFAULT_SIZES: Record<FlowRole, { width: number; height: number }> = {
	positive: { width: 105, height: 30 },
	convert: { width: 135, height: 45 },
	process: { width: 135, height: 60 },
	negative: { width: 105, height: 30 },
	ground: { width: 165, height: 90 },
};

const DEFAULT_SCHEMATIC_PAGE = { width: 1170, height: 825 };
const symbolBodyCenterCache = new Map<string, { x: number; y: number } | undefined>();

function flowNodeSize(node: any): { width: number; height: number } {
	const fallback = FLOW_NODE_DEFAULT_SIZES[node?.role as FlowRole] || FLOW_NODE_DEFAULT_SIZES.process;
	const width = Number(node?.width);
	const height = Number(node?.height);
	return {
		width: Number.isFinite(width) && width > 0 ? width : fallback.width,
		height: Number.isFinite(height) && height > 0 ? height : fallback.height,
	};
}

/**
 * 读取当前原理图图框大小与可用放置区。
 * 坐标与 EDA 原理图一致：10mil 单位、Y 向上；优先用标题栏 Width/Height，失败再用图纸图元包围盒。
 */
export async function readSchematicPageGeometry(): Promise<SchematicPageGeometry> {
	let pageInfo: any = null;
	try {
		pageInfo = await E().dmt_Schematic?.getCurrentSchematicPageInfo?.();
	}
	catch {
		pageInfo = null;
	}
	const block = pageInfo?.titleBlockData || {};
	let width = Number(block?.Width?.value ?? block?.Width);
	let height = Number(block?.Height?.value ?? block?.Height);
	let minX = 0;
	let minY = 0;
	let source: SchematicPageGeometry['source'] = 'title-block';
	if (!(Number.isFinite(width) && Number.isFinite(height) && width >= 300 && height >= 200)) {
		width = 0;
		height = 0;
		source = 'sheet';
		try {
			const sheets: any[] = await E().sch_PrimitiveComponent.getAll('sheet') ?? [];
			const ids = sheets
				.map(sheet => String(sheet?.getState_PrimitiveId?.() ?? '').trim())
				.filter(Boolean);
			if (ids.length && typeof E().sch_Primitive?.getPrimitivesBBox === 'function') {
				const bbox = await E().sch_Primitive.getPrimitivesBBox(ids);
				const bx = Number(bbox?.minX);
				const by = Number(bbox?.minY);
				const bx2 = Number(bbox?.maxX);
				const by2 = Number(bbox?.maxY);
				if ([bx, by, bx2, by2].every(Number.isFinite) && bx2 - bx >= 300 && by2 - by >= 200) {
					minX = bx;
					minY = by;
					width = bx2 - bx;
					height = by2 - by;
				}
			}
		}
		catch {
			// 旧版 EDA 不支持图元包围盒时退回默认图框
		}
	}
	if (!(Number.isFinite(width) && Number.isFinite(height) && width >= 300 && height >= 200)) {
		minX = 0;
		minY = 0;
		width = DEFAULT_SCHEMATIC_PAGE.width;
		height = DEFAULT_SCHEMATIC_PAGE.height;
		source = 'default';
	}
	const showTitleBlock = pageInfo?.showTitleBlock !== false;
	// 按 lceda-sch-rules 的 A4 安全区比例收敛：A4(1169×827) → safe X∈[35,1140]、
	// Y∈[37,785]（上边界对齐规则的 785）、标题栏约占底部右侧 23% 高度（到 Y=190），框底至少留到约 Y=230。
	// safe 为完整安全区；titleBlock 为右下标题栏禁布区（含安全间距）；usable 仍保留
	// “整条底带都避开标题栏”的保守矩形，供不便做非矩形避让的旧调用方使用。
	const horizontalMargin = Math.max(30, Math.round(width * 0.03));
	const rightMargin = Math.max(25, Math.round(width * 0.025));
	const topMargin = Math.max(35, Math.ceil(height * 0.05));
	const bottomBase = Math.max(35, Math.round(height * 0.045));
	const titleBlockTop = showTitleBlock ? Math.max(150, Math.round(height * 0.23)) : 0;
	const titleBlockGap = showTitleBlock ? Math.max(40, Math.round(height * 0.045)) : 0;
	const safe = {
		minX: minX + horizontalMargin,
		minY: minY + bottomBase,
		maxX: minX + width - rightMargin,
		maxY: minY + height - topMargin,
	};
	const titleBlock = showTitleBlock
		? {
				minX: minX + Math.round(width * 0.3935),
				minY: minY + Math.max(10, Math.round(height * 0.012)),
				maxX: minX + width,
				maxY: minY + titleBlockTop + titleBlockGap,
			}
		: undefined;
	const usable = {
		minX: safe.minX,
		minY: minY + (showTitleBlock ? titleBlockTop + titleBlockGap : bottomBase),
		maxX: safe.maxX,
		maxY: safe.maxY,
	};
	if (usable.maxX - usable.minX < 200 || usable.maxY - usable.minY < 120) {
		usable.minX = minX + 30;
		usable.minY = minY + 30;
		usable.maxX = minX + width - 30;
		usable.maxY = minY + height - 30;
	}
	return {
		minX,
		minY,
		maxX: minX + width,
		maxY: minY + height,
		width,
		height,
		source,
		showTitleBlock,
		safe,
		...(titleBlock ? { titleBlock } : {}),
		usable,
		coordinateSystem: 'y-up',
	};
}

export interface FlowSchematicPlacement {
	flowMinX: number;
	flowMinY: number;
	flowWidth: number;
	flowHeight: number;
	left: number;
	/** 流程 y=flowMinY 对应的原理图 Y 坐标（EDA Y 向上） */
	top: number;
	scale: number;
	page: SchematicPageGeometry;
}

/** 根据当前图框与流程图节点包围盒，计算铺进图框安全区、Y 轴翻转后的映射。 */
export function buildFlowSchematicPlacement(nodes: FlowNode[], page: SchematicPageGeometry): FlowSchematicPlacement {
	let flowMinX = Number.POSITIVE_INFINITY;
	let flowMinY = Number.POSITIVE_INFINITY;
	let flowMaxX = Number.NEGATIVE_INFINITY;
	let flowMaxY = Number.NEGATIVE_INFINITY;
	for (const node of nodes || []) {
		const size = flowNodeSize(node);
		const x = Number(node?.x);
		const y = Number(node?.y);
		if (!Number.isFinite(x) || !Number.isFinite(y))
			continue;
		flowMinX = Math.min(flowMinX, x);
		flowMinY = Math.min(flowMinY, y);
		flowMaxX = Math.max(flowMaxX, x + size.width);
		flowMaxY = Math.max(flowMaxY, y + size.height);
	}
	if (!Number.isFinite(flowMinX) || !Number.isFinite(flowMinY) || !Number.isFinite(flowMaxX) || !Number.isFinite(flowMaxY)) {
		flowMinX = 0;
		flowMinY = 0;
		flowMaxX = 1920;
		flowMaxY = 1244;
	}
	const flowWidth = Math.max(1, flowMaxX - flowMinX);
	const flowHeight = Math.max(1, flowMaxY - flowMinY);
	const usableWidth = page.usable.maxX - page.usable.minX;
	const usableHeight = page.usable.maxY - page.usable.minY;
	const scale = Math.max(0.01, Math.min(usableWidth / flowWidth, usableHeight / flowHeight, 2.5));
	const usedWidth = flowWidth * scale;
	const usedHeight = flowHeight * scale;
	const left = page.usable.minX + (usableWidth - usedWidth) / 2;
	const top = page.usable.maxY - (usableHeight - usedHeight) / 2;
	return { flowMinX, flowMinY, flowWidth, flowHeight, left, top, scale, page };
}

export function flowCenterToSchematic(placement: FlowSchematicPlacement, x: number, y: number): { x: number; y: number } {
	return {
		x: placement.left + (x - placement.flowMinX) * placement.scale,
		y: placement.top - (y - placement.flowMinY) * placement.scale,
	};
}

export function schematicCenterToFlow(placement: FlowSchematicPlacement, x: number, y: number): { x: number; y: number } {
	return {
		x: placement.flowMinX + (x - placement.left) / placement.scale,
		y: placement.flowMinY + (placement.top - y) / placement.scale,
	};
}

/** 读取符号本体中心相对放置锚点的偏移，用于把器件视觉中心对准流程节点中心。 */
async function readSymbolBodyCenter(binding: FlowBinding | undefined): Promise<{ x: number; y: number } | undefined> {
	const symbolUuid = String(binding?.symbolUuid || '').trim();
	const symbolLibraryUuid = String(binding?.symbolLibraryUuid || binding?.libraryUuid || '').trim();
	if (!symbolUuid || !symbolLibraryUuid)
		return undefined;
	const key = `${symbolLibraryUuid}|${symbolUuid}`;
	if (symbolBodyCenterCache.has(key))
		return symbolBodyCenterCache.get(key);
	let center: { x: number; y: number } | undefined;
	try {
		const geometry = await E().lib_Symbol?.getGeometry?.(symbolUuid, symbolLibraryUuid);
		const bbox = geometry?.bodyBBox || geometry?.fullBBox;
		if (bbox && [bbox.minX, bbox.minY, bbox.maxX, bbox.maxY].every(Number.isFinite)) {
			center = {
				x: (Number(bbox.minX) + Number(bbox.maxX)) / 2,
				y: (Number(bbox.minY) + Number(bbox.maxY)) / 2,
			};
		}
	}
	catch {
		center = undefined;
	}
	symbolBodyCenterCache.set(key, center);
	return center;
}

function sameCircuitPage(circuit: FlowCircuitBinding, ctx: SchematicContext): boolean {
	return (!circuit.projectId || circuit.projectId === ctx.projectId)
		&& (!circuit.boardName || circuit.boardName === ctx.boardName)
		&& (circuit.schematicUuid ? circuit.schematicUuid === ctx.schematicUuid : !circuit.schematicName || circuit.schematicName === ctx.schematicName)
		&& (circuit.pageUuid ? circuit.pageUuid === ctx.pageUuid : !circuit.pageName || circuit.pageName === ctx.pageName);
}

/** 旧生成器不会核对共用连接器的两个真实引脚，也不能在手工选区上重放。 */
function legacyPlacementGuard(graph: FlowGraph) {
	const paired = new Set(graph.nodes.filter(node => node.role === 'positive').map(node => node.binding?.pairedNegativeId?.trim()).filter(Boolean));
	return (node: FlowNode): string => {
		const binding = node.binding;
		if (binding?.portOnly)
			return '仅网络端口，不放置器件或网络标志';
		if (binding?.pairedNegativeId || paired.has(node.id))
			return '共用正负极连接器，请在正极节点使用节点电路流程核对两个引脚';
		if (binding?.circuit?.moduleParts?.length)
			return '已关联节点模块，请使用 AI「补绘电路」，避免重复放置';
		if (binding?.circuit?.primitiveIds?.length || binding?.circuit?.designators?.length)
			return '已关联原理图电路，请先核对绑定，避免重复放置';
		return '';
	};
}

/** 按图元 ID 更新位号，保留暂未读到的旧成员供缺件校验。 */
function readModuleCircuit(ctx: SchematicContext, components: any[], saved?: FlowCircuitBinding): FlowCircuitBinding {
	const parts = new Map<string, FlowModulePart>((saved?.moduleParts ?? []).map(part => [part.primitiveId, part]));
	const ids = new Set(saved?.primitiveIds);
	const renamed = new Map<string, string>();
	for (const component of components) {
		const props = otherProps(component);
		const primitiveId = String(component.getState_PrimitiveId() || '');
		if (!primitiveId)
			continue;
		const old = parts.get(primitiveId);
		const device = component.getState_Component?.();
		const symbol = component.getState_Symbol?.();
		const designator = String(component.getState_Designator() || old?.designator || '');
		if (old?.designator && old.designator !== designator)
			renamed.set(old.designator, designator);
		ids.add(primitiveId);
		parts.set(primitiveId, {
			...old,
			id: props[PROP.partId] || old?.id || primitiveId,
			role: old?.role || (props[PROP.partRole] === 'primary' || props[PROP.nodeId] ? 'primary' : 'support'),
			name: props[PROP.partName] || props.DeviceName || old?.name || device?.name || component.getState_Name?.() || '',
			supplierId: props[PROP.supplierId] || old?.supplierId || component.getState_SupplierId?.() || '',
			libraryUuid: props[PROP.libraryUuid] || old?.libraryUuid || device?.libraryUuid || '',
			symbolUuid: symbol?.uuid || old?.symbolUuid,
			symbolLibraryUuid: symbol?.libraryUuid || old?.symbolLibraryUuid,
			primitiveId,
			designator,
		});
	}
	const moduleParts = [...parts.values()];
	const designators = (saved?.designators ?? []).map(name => renamed.get(name) ?? name);
	return {
		...saved,
		projectId: ctx.projectId,
		boardName: ctx.boardName,
		schematicUuid: ctx.schematicUuid,
		schematicName: ctx.schematicName,
		pageUuid: ctx.pageUuid,
		pageName: ctx.pageName,
		primitiveIds: [...ids],
		designators: [...new Set([...designators, ...moduleParts.map(part => part.designator)].filter(Boolean))],
		count: ids.size,
		moduleParts,
	};
}

/** 从原理图回读流程图。优先以编辑器当前文档为基准，避免单页覆盖尚未保存的全树。 */
export async function readFlowFromSchematic(ctx?: SchematicContext, currentGraph?: FlowGraph): Promise<FlowGraph> {
	const context = ctx ?? await getContext();
	if (currentGraph?.meta?.projectId && currentGraph.meta.projectId !== context.projectId)
		throw new Error('当前流程图与原理图工程不一致，已取消同步');
	await ensurePageOpen(context);
	try {
		unwrap(await E().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 }));
	}
	catch {
		// 画布未就绪时忽略，不影响后续器件回读
	}

	const components: any[] = await E().sch_PrimitiveComponent.getAll('part');
	const nodes: FlowNode[] = [];
	const stored = currentGraph ?? await readStoredGraph(context.projectId);
	const storedNodes = new Map((stored?.nodes ?? []).map(node => [node.id, node]));
	// 复用旧器件时不能要求其带有新标签，按同页已存的实例 ID 恢复模块归属。
	const owners = new Map<string, { id: string; role: FlowModulePart['role'] }>();
	for (const node of storedNodes.values()) {
		const circuit = node.binding?.circuit;
		if (circuit?.moduleParts && sameCircuitPage(circuit, context)) {
			for (const part of circuit.moduleParts)
				owners.set(part.primitiveId, { id: node.id, role: part.role });
		}
	}
	const modules = new Map<string, { components: any[]; primaries: any[] }>();
	const legacy: any[] = [];
	for (const component of components) {
		const props = otherProps(component);
		const owner = owners.get(component.getState_PrimitiveId?.());
		const moduleId = props[PROP.moduleId] || owner?.id;
		if (!moduleId) {
			if (props[PROP.nodeId])
				legacy.push(component);
			continue;
		}
		if (owner && owner.id !== moduleId)
			continue;
		const group = modules.get(moduleId) ?? { components: [], primaries: [] };
		group.components.push(component);
		if (props[PROP.partRole] === 'primary' || props[PROP.nodeId] === moduleId || owner?.role === 'primary')
			group.primaries.push(component);
		modules.set(moduleId, group);
	}
	// 支持新外围件搭配仅带 PowerBudgetNodeId 的旧主件。
	for (const component of legacy) {
		const group = modules.get(otherProps(component)[PROP.nodeId]);
		group?.components.push(component);
		group?.primaries.push(component);
	}
	const moduleSync = modules.size > 0 || stored?.nodes.some(({ binding }) => binding?.circuit?.moduleParts || binding?.primitiveId || binding?.portOnly
		|| binding?.pairedNegativeId || binding?.returnNet || binding?.designNotes);
	const pageGeometry = await readSchematicPageGeometry();
	const placement = stored?.nodes?.length ? buildFlowSchematicPlacement(stored.nodes, pageGeometry) : undefined;

	for (const component of components) {
		const props = otherProps(component);
		const nodeId = props[PROP.moduleId] || owners.get(component.getState_PrimitiveId?.())?.id || props[PROP.nodeId];
		if (!nodeId)
			continue;
		const savedNode = storedNodes.get(nodeId);
		const savedBinding = savedNode?.binding;
		const savedCircuit = savedBinding?.circuit;
		const group = modules.get(nodeId);
		// 仅由唯一主件触发一次回读；无主件、多个主件或不同页时不替换已有绑定。
		if (group && (group.primaries.length !== 1 || group.primaries[0] !== component))
			continue;
		if (moduleSync && savedCircuit && !sameCircuitPage(savedCircuit, context))
			continue;
		// 手工选区不自动升级为模块；图元身份变化必须先经过显式重新关联。
		const expectedId = savedBinding?.primitiveId || savedCircuit?.moduleParts?.find(part => part.role === 'primary')?.primitiveId;
		if (savedBinding?.portOnly || (moduleSync && savedCircuit?.primitiveIds?.length && !savedCircuit.moduleParts?.length)
			|| (expectedId && expectedId !== component.getState_PrimitiveId())) {
			continue;
		}
		const role = (props[PROP.role] || 'process') as FlowRole;
		const binding: FlowBinding = {
			designator: component.getState_Designator(),
			name: props[PROP.partName] || props.DeviceName || component.getState_Name?.(),
			vin: props[PROP.vin],
			vout: props[PROP.vout],
			gndNet: props[PROP.gnd],
		};
		// 回读时保留原理图属性里没有保存的绑定字段（电路选区、库/符号、引脚覆盖等）
		if (savedBinding) {
			for (const [key, value] of Object.entries(savedBinding)) {
				if (value === undefined || value === null || value === '')
					continue;
				if ((binding as Record<string, unknown>)[key] === undefined || (binding as Record<string, unknown>)[key] === '')
					(binding as Record<string, unknown>)[key] = value;
			}
		}
		if (group) {
			const circuit = readModuleCircuit(context, group.components, savedCircuit);
			const primary = circuit.moduleParts?.find(part => part.primitiveId === component.getState_PrimitiveId());
			if (!primary)
				continue;
			binding.circuit = circuit;
			binding.primitiveId = primary.primitiveId;
			binding.name = primary.name || savedBinding?.name;
			binding.libraryUuid = primary.libraryUuid || savedBinding?.libraryUuid;
			binding.supplierId = primary.supplierId || savedBinding?.supplierId;
			binding.symbolUuid = primary.symbolUuid || savedBinding?.symbolUuid;
			binding.symbolLibraryUuid = primary.symbolLibraryUuid || savedBinding?.symbolLibraryUuid;
		}
		if (moduleSync && savedNode) {
			storedNodes.set(nodeId, { ...savedNode, binding, primitiveId: component.getState_PrimitiveId() });
			continue;
		}
		const anchorX = Number(component.getState_X()) || 0;
		const anchorY = Number(component.getState_Y()) || 0;
		let position: { x: number; y: number };
		if (placement) {
			const bodyCenter = await readSymbolBodyCenter(binding);
			const flowCenter = schematicCenterToFlow(
				placement,
				anchorX + (bodyCenter?.x || 0),
				anchorY + (bodyCenter?.y || 0),
			);
			const size = flowNodeSize(storedNodes.get(nodeId) || { role });
			position = {
				x: Math.round(flowCenter.x - size.width / 2),
				y: Math.round(flowCenter.y - size.height / 2),
			};
		}
		else {
			position = schematicToFlow(anchorX, anchorY);
		}
		nodes.push({
			id: nodeId,
			role,
			title: props[PROP.title] || component.getState_Designator() || ROLE_LABEL[role],
			...(savedNode && typeof savedNode.description === 'string' ? { description: savedNode.description } : {}),
			...(savedNode && typeof savedNode.coreComponent === 'string' ? { coreComponent: savedNode.coreComponent } : {}),
			...(savedNode && typeof savedNode.supplierId === 'string' ? { supplierId: savedNode.supplierId } : {}),
			...(savedNode?.coreImports?.length ? { coreImports: normalizeCoreImports(savedNode.coreImports) } : {}),
			x: position.x,
			y: position.y,
			binding,
			primitiveId: component.getState_PrimitiveId(),
		});
	}

	// 图页只能说明当前模块的实例，不能反推全树的拓扑、地容器、布线或未落图节点。
	if (moduleSync && stored?.nodes.length) {
		for (const node of nodes)
			storedNodes.set(node.id, node);
		return { ...stored, nodes: [...storedNodes.values()] };
	}

	// 仅按显式端口建边。网表的首末引脚不代表输入/输出。
	const edges = buildEdges(nodes);
	appendGroundNodes(nodes, edges);

	// 补回没有器件的节点（正极/负极/地网络），保留用户在流程图里的布局
	for (const node of stored?.nodes ?? []) {
		if (node.role === 'positive' || node.role === 'negative' || node.role === 'ground') {
			if (!nodes.some(item => item.id === node.id))
				nodes.push(node);
		}
	}
	synthesizeTerminals(nodes, edges);
	const storedPower = new Map((stored?.nodes ?? []).map(node => [node.id, node.power]));
	for (const node of nodes) {
		if (node.power === undefined) {
			const savedPower = storedPower.get(node.id);
			if (savedPower !== undefined)
				node.power = savedPower;
		}
	}
	// 信号连线无法从网表推导，回读时保留已有信号连线及其通信属性
	for (const edge of stored?.edges ?? []) {
		if (edge.layer !== 'signal')
			continue;
		if (!nodes.some(node => node.id === edge.from) || !nodes.some(node => node.id === edge.to))
			continue;
		const restored: FlowEdge = {
			...edge,
			layer: 'signal',
			direction: edge.direction === 'two-way' ? 'two-way' : 'one-way',
		};
		const signal = normalizeEdgeSignal(edge.signal);
		if (signal && Object.keys(signal).length)
			restored.signal = signal;
		else
			delete restored.signal;
		edges.push(restored);
	}

	return {
		nodes,
		edges: dedupeEdges(edges),
		meta: {
			projectId: context.projectId,
			schematicName: context.schematicName,
			pageName: context.pageName,
			updatedAt: new Date().toISOString(),
		},
	};
}

function buildEdges(nodes: FlowNode[]): FlowEdge[] {
	const producer = new Map<string, string>();
	for (const node of nodes) {
		const vout = node.binding?.vout;
		if (vout)
			producer.set(vout, node.id);
	}
	const edges: FlowEdge[] = [];
	for (const node of nodes) {
		const vin = node.binding?.vin;
		if (!vin)
			continue;
		const from = producer.get(vin);
		if (from && from !== node.id)
			edges.push({ from, to: node.id, layer: 'power', direction: 'one-way' });
	}
	return edges;
}

function appendGroundNodes(nodes: FlowNode[], edges: FlowEdge[]): void {
	const grounds = new Map<string, string>();
	for (const node of nodes) {
		if (node.role === 'ground')
			continue;
		const net = node.binding?.gndNet;
		if (!net)
			continue;
		if (!grounds.has(net)) {
			const id = `auto-ground-${net}`;
			grounds.set(net, id);
			if (!nodes.some(item => item.id === id)) {
				nodes.push({
					id,
					role: 'ground',
					title: net,
					x: 120,
					y: 420 + grounds.size * 120,
					binding: { gndNet: net },
				});
			}
		}
		edges.push({ from: node.id, to: grounds.get(net)!, layer: 'power', direction: 'one-way' });
	}
}

function synthesizeTerminals(nodes: FlowNode[], edges: FlowEdge[]): void {
	const produced = new Set(nodes.map(node => node.binding?.vout).filter(Boolean) as string[]);
	const consumed = nodes.map(node => node.binding?.vin).filter(Boolean) as string[];
	const sources = [...new Set(consumed)].filter(net => !produced.has(net));
	for (const [index, net] of sources.entries()) {
		const id = `auto-source-${net}`;
		if (!nodes.some(node => node.id === id)) {
			nodes.push({
				id,
				role: 'positive',
				title: net,
				x: 60,
				y: 80 + index * 120,
				binding: { vin: net },
			});
		}
		const consumer = nodes.find(node => node.binding?.vin === net);
		if (consumer)
			edges.push({ from: id, to: consumer.id, layer: 'power', direction: 'one-way' });
	}

	const hasNegative = nodes.some(node => node.role === 'negative');
	const groundNets = [...new Set(nodes.map(node => node.binding?.gndNet).filter(Boolean) as string[])];
	if (!hasNegative && groundNets.length) {
		const net = groundNets.find(item => /gnd/i.test(item)) || groundNets[0];
		nodes.push({
			id: 'auto-negative',
			role: 'negative',
			title: net,
			x: 900,
			y: 620,
			binding: { gndNet: net },
		});
	}
}

function dedupeEdges(edges: FlowEdge[]): FlowEdge[] {
	const seen = new Set<string>();
	return edges.filter((edge) => {
		const key = edgeStorageKey(edge);
		if (seen.has(key))
			return false;
		seen.add(key);
		return true;
	});
}

/** 保存流程图快照并递增修订号 */
export async function saveGraph(projectId: string, graph: FlowGraph): Promise<number> {
	try {
		const revision = (await getRevision(projectId)) + 1;
		const stamped: FlowGraph = {
			...graph,
			meta: { ...graph.meta, projectId, updatedAt: new Date().toISOString(), revision },
		};
		await E().sys_Storage.setExtensionUserConfig(storageKey(projectId), stamped);
		await E().sys_Storage.setExtensionUserConfig(revisionKey(projectId), revision);
		return revision;
	}
	catch {
		// 存储失败不影响原理图生成
		return 0;
	}
}

/** 读取流程图快照 */
export async function readStoredGraph(projectId: string): Promise<FlowGraph | undefined> {
	try {
		const stored = E().sys_Storage.getExtensionUserConfig(storageKey(projectId));
		return stored && typeof stored === 'object' && Array.isArray(stored.nodes) ? stored as FlowGraph : undefined;
	}
	catch {
		return undefined;
	}
}

/** 清除工程内保存的流程图快照与修订号（解绑当前工程时调用，避免旧样例/Agent 快照再次自动载入） */
export async function clearStoredGraph(projectId: string): Promise<void> {
	try {
		await E().sys_Storage.deleteExtensionUserConfig(storageKey(projectId));
		await E().sys_Storage.deleteExtensionUserConfig(revisionKey(projectId));
	}
	catch {
		// 清理失败不阻断后续流程
	}
}

const VALID_ROLES: FlowRole[] = ['positive', 'convert', 'process', 'ground', 'negative'];

const CORE_VALUE_MAX_CHARS = 600;
const CORE_PART_MAX_COUNT = 40;

function coreNameKey(value: unknown): string {
	return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeCoreSupplierId(value: unknown): string {
	return String(value ?? '').trim().replace(/\s+/g, '').toUpperCase().slice(0, 60);
}

function splitCoreValueList(value: unknown): string[] {
	const raw = String(value ?? '').replace(/\r?\n/g, ';');
	const seen = new Set<string>();
	const list: string[] = [];
	for (const piece of raw.split(/[;；]+/)) {
		const text = piece.trim();
		if (!text)
			continue;
		const key = coreNameKey(text);
		if (seen.has(key))
			continue;
		seen.add(key);
		list.push(text);
		if (list.length >= CORE_PART_MAX_COUNT)
			break;
	}
	return list;
}

function splitCoreSupplierList(value: unknown): string[] {
	const raw = String(value ?? '').replace(/\r?\n/g, ';');
	return raw.split(/[;；]+/).map(normalizeCoreSupplierId).filter(Boolean).slice(0, CORE_PART_MAX_COUNT);
}

/** 读取节点当前选择的多个核心器件（名称与供应商编号按位置配对；缺名称时从绑定或编号兜底）。 */
export function coreSeedsFromNode(node: Partial<FlowNode> | any): Array<{ name: string; supplierId: string }> {
	const names = splitCoreValueList(node?.coreComponent);
	const ids = splitCoreSupplierList(node?.supplierId);
	const seeds: Array<{ name: string; supplierId: string }> = [];
	if (names.length) {
		for (let index = 0; index < names.length; index++)
			seeds.push({ name: names[index], supplierId: ids[index] || '' });
	}
	else if (ids.length) {
		for (const supplierId of ids)
			seeds.push({ name: '', supplierId });
	}
	else if (node?.binding?.name) {
		seeds.push({
			name: String(node.binding.name).trim(),
			supplierId: normalizeCoreSupplierId(node.binding.supplierId),
		});
	}
	return seeds.filter(seed => seed.name || seed.supplierId);
}

function normalizeCoreImports(value: unknown): FlowCoreImport[] | undefined {
	if (!Array.isArray(value))
		return undefined;
	const imports: FlowCoreImport[] = [];
	for (const item of value) {
		if (!item || typeof item !== 'object')
			continue;
		const data = item as any;
		const name = String(data.name ?? '').trim().slice(0, 300);
		const supplierId = normalizeCoreSupplierId(data.supplierId);
		if (!name && !supplierId)
			continue;
		const read = (key: string, max: number) => {
			const text = typeof data[key] === 'string' ? data[key].trim().slice(0, max) : '';
			return text || undefined;
		};
		const entry: FlowCoreImport = {
			name,
			...(supplierId ? { supplierId } : {}),
			...(read('libraryUuid', 160) ? { libraryUuid: read('libraryUuid', 160) } : {}),
			...(read('symbolUuid', 160) ? { symbolUuid: read('symbolUuid', 160) } : {}),
			...(read('symbolLibraryUuid', 160) ? { symbolLibraryUuid: read('symbolLibraryUuid', 160) } : {}),
			...(read('designator', 60) ? { designator: read('designator', 60) } : {}),
			...(read('primitiveId', 160) ? { primitiveId: read('primitiveId', 160) } : {}),
			...(read('schematicUuid', 160) ? { schematicUuid: read('schematicUuid', 160) } : {}),
			...(read('schematicName', 180) ? { schematicName: read('schematicName', 180) } : {}),
			...(read('pageUuid', 160) ? { pageUuid: read('pageUuid', 160) } : {}),
			...(read('pageName', 180) ? { pageName: read('pageName', 180) } : {}),
			...(read('importedAt', 60) ? { importedAt: read('importedAt', 60) } : {}),
		};
		imports.push(entry);
		if (imports.length >= CORE_PART_MAX_COUNT)
			break;
	}
	return imports.length ? imports : undefined;
}

function coreImportMatches(entry: FlowCoreImport, seed: { name?: string; supplierId?: string }): boolean {
	const entrySupplier = normalizeCoreSupplierId(entry.supplierId);
	const seedSupplier = normalizeCoreSupplierId(seed.supplierId);
	if (entrySupplier && seedSupplier && entrySupplier === seedSupplier)
		return true;
	const entryName = coreNameKey(entry.name);
	const seedName = coreNameKey(seed.name);
	return Boolean(entryName && seedName && entryName === seedName);
}

function bindingMatchesCoreSeed(binding: FlowBinding | undefined, seed: { name?: string; supplierId?: string }): boolean {
	if (!binding?.name)
		return false;
	const nameMatch = coreNameKey(binding.name) === coreNameKey(seed.name);
	const supplierMatch = Boolean(normalizeCoreSupplierId(binding.supplierId))
		&& normalizeCoreSupplierId(binding.supplierId) === normalizeCoreSupplierId(seed.supplierId);
	return nameMatch || supplierMatch;
}

const POWER_NUMERIC_KEYS = [
	'outputVoltage',
	'outputCurrent',
	'outputRipple',
	'outputEfficiency',
	'outputVoltageMax',
	'outputCurrentMax',
	'outputRippleMax',
	'outputEfficiencyMax',
	'ratedPower',
	'maxPower',
	'processOutputPower',
	'filterRipple',
	'lossPower',
	'conductionResistanceOhms',
] as const;
const POWER_BOOLEAN_KEYS = [
	'outputConstant',
	'processLoad',
	'processOutputEnabled',
	'conductionResistanceEnabled',
	'conductionResistanceMilliOhms',
	'manualLossPowerMode',
] as const;

/**
 * 清洗节点电源特性。缺省/非法输入返回 undefined；显式空对象返回 {}（用于清空已有规格）。
 */
export function normalizeNodePower(raw: unknown): FlowNodePower | undefined {
	if (raw === undefined || raw === null)
		return undefined;
	if (typeof raw !== 'object' || Array.isArray(raw))
		return undefined;
	const input = raw as Record<string, unknown>;
	const power: Record<string, unknown> = {};
	for (const key of POWER_NUMERIC_KEYS) {
		const value = input[key];
		if (value === undefined || value === null || value === '')
			continue;
		const number = Number(value);
		if (Number.isFinite(number) && number >= 0)
			power[key] = number;
	}
	for (const key of POWER_BOOLEAN_KEYS) {
		const value = input[key];
		if (typeof value === 'boolean')
			power[key] = value;
		else if (value === 'true' || value === 'false')
			power[key] = value === 'true';
	}
	if (input.groundResistances && typeof input.groundResistances === 'object' && !Array.isArray(input.groundResistances)) {
		const resistances: Record<string, number> = {};
		for (const [id, value] of Object.entries(input.groundResistances as Record<string, unknown>)) {
			const number = Number(value);
			if (id && Number.isFinite(number) && number >= 0)
				resistances[id] = number;
		}
		power.groundResistances = resistances;
	}
	return power as FlowNodePower;
}

const SIGNAL_OPTIONS = {
	protocol: ['i2c', 'spi', 'uart', 'can', 'usb', 'other'],
	control: ['pwm', 'io', 'other'],
	acquisition: ['adc', 'dac', 'pwm-capture', 'io-input', 'other'],
} as const;
const SIGNAL_ALIASES: Record<string, Record<string, string>> = {
	protocol: { 'iic': 'i2c', 'i²c': 'i2c', '其他': 'other', '其他（手输）': 'other', '其他(手输)': 'other' },
	control: { 'pwm控制': 'pwm', '其他': 'other', '其他（手输）': 'other', '其他(手输)': 'other' },
	acquisition: {
		'pwm捕获': 'pwm-capture',
		'pwm capture': 'pwm-capture',
		'io输入': 'io-input',
		'io input': 'io-input',
		'其他': 'other',
		'其他（手输）': 'other',
		'其他(手输)': 'other',
	},
};

/**
 * 清洗信号层连线属性。缺省/非法输入返回 undefined；显式空对象返回 {}（用于清空已有属性）。
 */
export function normalizeEdgeSignal(raw: unknown): FlowEdgeSignal | undefined {
	if (raw === undefined || raw === null)
		return undefined;
	if (typeof raw !== 'object' || Array.isArray(raw))
		return undefined;
	const input = raw as Record<string, unknown>;
	const result: Record<string, unknown> = {};
	for (const category of ['protocol', 'control', 'acquisition'] as const) {
		const rawValue = input[category];
		if (typeof rawValue !== 'string')
			continue;
		const key = rawValue.trim().toLowerCase();
		if (!key)
			continue;
		const alias = SIGNAL_ALIASES[category][key];
		const value = alias || key;
		const allowed = new Set<string>(SIGNAL_OPTIONS[category]);
		if (!allowed.has(value))
			continue;
		result[category] = value;
		if (value === 'other') {
			const custom = input[`${category}Custom`];
			if (typeof custom === 'string' && custom.trim())
				result[`${category}Custom`] = custom.trim().slice(0, 80);
		}
	}
	const rawLevel = input.level;
	if (rawLevel !== undefined && rawLevel !== null && rawLevel !== '') {
		const level = Number(rawLevel);
		if (Number.isFinite(level) && level >= 0)
			result.level = level;
	}
	return result as FlowEdgeSignal;
}

function edgeStorageKey(edge: Pick<FlowEdge, 'from' | 'to' | 'layer'>): string {
	return `${edge.layer === 'signal' ? 'signal' : 'power'}:${edge.from}->${edge.to}`;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function normalizePoint(value: any): { x: number; y: number } | undefined {
	if (!value || typeof value !== 'object')
		return undefined;
	const x = Number(value.x);
	const y = Number(value.y);
	return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

/** 保留连线几何，保证导入后布线与折点精确还原 */
function normalizeEdgeGeometry(raw: any): FlowEdgeGeometry | undefined {
	if (!raw || typeof raw !== 'object')
		return undefined;
	const waypoints = Array.isArray(raw.waypoints)
		? raw.waypoints
				.map((item: any) => normalizePoint(item))
				.filter((item: { x: number; y: number } | undefined): item is { x: number; y: number } => Boolean(item))
		: undefined;
	const geometry: FlowEdgeGeometry = {
		d: typeof raw.d === 'string' ? raw.d.slice(0, 20000) : undefined,
		from: normalizePoint(raw.from),
		to: normalizePoint(raw.to),
		fromLocal: normalizePoint(raw.fromLocal),
		toLocal: normalizePoint(raw.toLocal),
		fromAxis: typeof raw.fromAxis === 'string' ? raw.fromAxis : undefined,
		toAxis: typeof raw.toAxis === 'string' ? raw.toAxis : undefined,
		fromOutward: Number.isFinite(Number(raw.fromOutward)) ? Number(raw.fromOutward) : undefined,
		toOutward: Number.isFinite(Number(raw.toOutward)) ? Number(raw.toOutward) : undefined,
		waypoints,
	};
	return Object.values(geometry).some(value => value !== undefined) ? geometry : undefined;
}

/**
 * 校验并规范化 Agent 传入的流程图。
 * 报错信息直接指出第几个节点、哪个字段不合法，便于 Agent 自愈重试。
 */
export function normalizeGraph(raw: unknown, knownIds?: Set<string>): FlowGraph {
	if (!raw || typeof raw !== 'object')
		throw new Error('流程图数据必须是对象');
	const input = raw as Partial<FlowGraph>;
	if (!Array.isArray(input.nodes))
		throw new Error('流程图缺少 nodes 数组');

	const nodes: FlowNode[] = input.nodes.map((nodeRaw: any, index) => {
		const role = String(nodeRaw?.role ?? '');
		if (!VALID_ROLES.includes(role as FlowRole))
			throw new Error(`第 ${index + 1} 个节点 role 非法：${role || '(空)'}，可选 positive/convert/process/ground/negative`);
		const id = String(nodeRaw?.id ?? '').trim() || `flow-${index + 1}`;
		const x = Number(nodeRaw?.x);
		const y = Number(nodeRaw?.y);
		if (!Number.isFinite(x) || !Number.isFinite(y))
			throw new Error(`节点 ${id} 缺少有效坐标 x/y`);
		const binding: FlowBinding | undefined = nodeRaw?.binding && typeof nodeRaw.binding === 'object'
			? { ...nodeRaw.binding }
			: undefined;
		if (binding?.name && !binding.libraryUuid)
			throw new Error(`节点 ${id} 绑定了器件但缺少 libraryUuid，请先用 powerBudgetSearchDevices 检索`);

		return {
			id,
			role: role as FlowRole,
			title: String(nodeRaw?.title ?? ROLE_LABEL[role as FlowRole] ?? '节点'),
			x: Math.round(clamp(x, 0, 1920 - 135)),
			y: Math.round(clamp(y, 0, 1244 - 90)),
			description: typeof nodeRaw?.description === 'string' ? nodeRaw.description.slice(0, 200) : undefined,
			coreComponent: typeof nodeRaw?.coreComponent === 'string' ? nodeRaw.coreComponent.trim().slice(0, CORE_VALUE_MAX_CHARS) || undefined : undefined,
			supplierId: typeof nodeRaw?.supplierId === 'string' ? nodeRaw.supplierId.trim().slice(0, CORE_VALUE_MAX_CHARS) || undefined : undefined,
			coreImports: normalizeCoreImports(nodeRaw?.coreImports),
			width: Number.isFinite(Number(nodeRaw?.width)) ? Number(nodeRaw.width) : undefined,
			height: Number.isFinite(Number(nodeRaw?.height)) ? Number(nodeRaw.height) : undefined,
			status: nodeRaw?.status ? String(nodeRaw.status) : 'pending',
			binding,
			...(typeof nodeRaw?.primitiveId === 'string' && nodeRaw.primitiveId.trim() ? { primitiveId: nodeRaw.primitiveId.trim() } : {}),
			power: normalizeNodePower(nodeRaw?.power),
			svg: typeof nodeRaw?.svg === 'string' && nodeRaw.svg.trim() ? nodeRaw.svg.slice(0, 20000) : undefined,
		};
	});

	const ids = new Set(nodes.map(node => node.id));
	if (ids.size !== nodes.length)
		throw new Error('节点 id 重复');

	const rawEdges: any[] = Array.isArray(input.edges) ? input.edges : [];
	const edges: FlowEdge[] = rawEdges.map((edgeRaw: any, index) => {
		const from = String(edgeRaw?.from ?? '');
		const to = String(edgeRaw?.to ?? '');
		if ((!ids.has(from) && !knownIds?.has(from)) || (!ids.has(to) && !knownIds?.has(to)))
			throw new Error(`第 ${index + 1} 条连线 ${from || '(空)'} -> ${to || '(空)'} 引用了不存在的节点`);
		const layer = edgeRaw?.layer === 'signal' ? 'signal' : 'power';
		const signal = layer === 'signal' ? normalizeEdgeSignal(edgeRaw?.signal) : undefined;
		const power = layer === 'power' ? normalizeEdgePower(edgeRaw?.power) : undefined;
		return {
			id: edgeRaw?.id ? String(edgeRaw.id) : undefined,
			from,
			to,
			layer,
			direction: layer === 'signal' && edgeRaw?.direction === 'two-way' ? 'two-way' : 'one-way',
			geometry: normalizeEdgeGeometry(edgeRaw?.geometry),
			...(signal !== undefined ? { signal } : {}),
			...(power !== undefined ? { power } : {}),
		};
	});

	const meta = input.meta ? { ...input.meta } : undefined;
	if (meta?.pcbInfo !== undefined)
		meta.pcbInfo = normalizePcbInfo(meta.pcbInfo);
	return { nodes, edges, meta };
}

export interface ApplyFlowOptions {
	/** replace 覆盖整张流程图；merge 按节点 id 合并（默认 replace） */
	mode?: 'replace' | 'merge';
	/** merge 模式下要删除的节点 id */
	removeNodes?: string[];
}

export interface ApplyFlowResult {
	revision: number;
	nodes: number;
	edges: number;
	added: string[];
	updated: string[];
	removed: string[];
}

/**
 * 写入 Agent 绘制的流程图。
 * 只改扩展存储，不动原理图；用户在编辑器里载入后再决定是否生成到原理图。
 */
export async function applyFlowGraph(raw: unknown, options: ApplyFlowOptions = {}): Promise<ApplyFlowResult> {
	const context = await getContext();
	const mode = options.mode === 'merge' ? 'merge' : 'replace';
	const previous = await readStoredGraph(context.projectId);
	const stored = mode === 'merge' ? previous : undefined;
	const previousPower = new Map((previous?.nodes ?? []).map(node => [node.id, node.power]));
	const previousCoreImports = new Map((previous?.nodes ?? []).map(node => [node.id, node.coreImports]));
	const previousNodes = new Map((previous?.nodes ?? []).map(node => [node.id, node]));
	const previousSignals = new Map<string, FlowEdgeSignal>();
	const previousPowers = new Map<string, FlowEdge['power']>();
	for (const edge of previous?.edges ?? []) {
		if (edge.layer === 'signal' && edge.signal && Object.keys(edge.signal).length)
			previousSignals.set(edgeStorageKey(edge), edge.signal);
		if (edge.layer !== 'signal' && edge.power && Object.keys(edge.power).length)
			previousPowers.set(edgeStorageKey(edge), edge.power);
	}
	const knownIds = new Set<string>((stored?.nodes ?? []).map(node => node.id));
	const incoming = normalizeGraph(raw, knownIds);

	const nodes = new Map<string, FlowNode>();
	if (stored) {
		for (const node of stored.nodes)
			nodes.set(node.id, node);
	}

	const added: string[] = [];
	const updated: string[] = [];
	for (const node of incoming.nodes) {
		// Agent 的精简输入不含电路细节；同一节点未显式改绑时保留选区、端口和绑定。
		const prior = previousNodes.get(node.id);
		const device = prior?.binding;
		if (prior?.role === node.role && device
			&& (!node.binding?.name || node.binding.name === device.name)
			&& (!node.binding?.supplierId || !device.supplierId || node.binding.supplierId === device.supplierId)
			&& (!node.binding?.libraryUuid || node.binding.libraryUuid === device.libraryUuid)
			&& (!node.binding?.primitiveId || node.binding.primitiveId === device.primitiveId)) {
			node.binding = { ...device, ...node.binding };
			if (!node.primitiveId && prior.primitiveId)
				node.primitiveId = prior.primitiveId;
		}
		if (node.power === undefined) {
			const savedPower = previousPower.get(node.id);
			if (savedPower !== undefined)
				node.power = savedPower;
		}
		if (!node.coreImports?.length) {
			const savedCoreImports = previousCoreImports.get(node.id);
			if (savedCoreImports?.length)
				node.coreImports = normalizeCoreImports(savedCoreImports);
		}
		if (nodes.has(node.id))
			updated.push(node.id);
		else
			added.push(node.id);
		nodes.set(node.id, node);
	}

	const removed: string[] = [];
	for (const id of options.removeNodes ?? []) {
		if (nodes.delete(id))
			removed.push(id);
	}

	const edges = new Map<string, FlowEdge>();
	if (stored) {
		for (const edge of stored.edges)
			edges.set(edgeStorageKey(edge), edge);
	}
	for (const edge of incoming.edges) {
		if (edge.layer === 'signal' && edge.signal === undefined) {
			const savedSignal = previousSignals.get(edgeStorageKey(edge));
			if (savedSignal !== undefined)
				edge.signal = savedSignal;
		}
		if (edge.layer !== 'signal' && edge.power === undefined) {
			const savedPower = previousPowers.get(edgeStorageKey(edge));
			if (savedPower !== undefined)
				edge.power = savedPower;
		}
		edges.set(edgeStorageKey(edge), edge);
	}
	for (const edge of edges.values()) {
		if (edge.layer !== 'signal') {
			edge.layer = 'power';
			edge.direction = 'one-way';
			delete edge.signal;
			const power = normalizeEdgePower(edge.power);
			if (power)
				edge.power = power;
			else
				delete edge.power;
			continue;
		}
		delete edge.power;
		edge.direction = edge.direction === 'two-way' ? 'two-way' : 'one-way';
		if (edge.signal !== undefined) {
			const signal = normalizeEdgeSignal(edge.signal);
			if (signal && Object.keys(signal).length)
				edge.signal = signal;
			else
				delete edge.signal;
		}
	}
	for (const key of [...edges.keys()]) {
		const edge = edges.get(key)!;
		if (!nodes.has(edge.from) || !nodes.has(edge.to))
			edges.delete(key);
	}

	const meta = { ...stored?.meta, ...incoming.meta, projectId: context.projectId } as FlowGraph['meta'];
	if (meta?.pcbInfo !== undefined)
		meta.pcbInfo = normalizePcbInfo(meta.pcbInfo);
	const graph: FlowGraph = {
		nodes: [...nodes.values()],
		edges: [...edges.values()],
		meta,
	};
	const revision = await saveGraph(context.projectId, graph);

	return {
		revision,
		nodes: graph.nodes.length,
		edges: graph.edges.length,
		added,
		updated,
		removed,
	};
}

/** 读取已保存的流程图与修订号 */
export async function getStoredFlow(): Promise<{ graph?: FlowGraph; revision: number }> {
	const context = await getContext();
	return {
		graph: await readStoredGraph(context.projectId),
		revision: await getRevision(context.projectId),
	};
}

/** 原理图里被选中的矩形框 */
export interface CircuitFrame {
	primitiveId: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

/** 轴对齐包围盒，原理图坐标为 10 mil */
export interface CircuitBBox {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

/** 原理图选区快照，用于把流程图节点绑定到一段电路 */
export interface CircuitSelection {
	selectedDevices?: BoundSchematicDevice[];
	selectedPartCount?: number;
	primitiveIds: string[];
	designators: string[];
	/** 选区里包含的矩形框，用于定位与区域截图 */
	frames: CircuitFrame[];
	bbox?: CircuitBBox;
	count: number;
	/** 捕获选区时所在工程 UUID */
	projectId?: string;
	/** 所属板子（Board）名称；独立原理图为空 */
	boardName?: string;
	/** 所属原理图 UUID（新捕获的选区会带上，用于跨原理图精确定位） */
	schematicUuid?: string;
	schematicName: string;
	/** 所属图页 UUID（新捕获的选区会带上；旧绑定缺失时按名称回退） */
	pageUuid?: string;
	pageName: string;
	capturedAt: string;
}

async function selectionContext() {
	const info = await E().dmt_Project.getCurrentProjectInfo();
	if (!info)
		throw new Error('请先在嘉立创 EDA 专业版中打开一个工程');
	const context = await getActiveSchematicContext(info);
	if (!context)
		throw new Error('当前激活的不是原理图图页，请先切换到要绑定的原理图并选中电路');
	return context;
}

function schematicDevice(p: any): BoundSchematicDevice | undefined {
	if (p.getState_ComponentType?.() && p.getState_ComponentType() !== 'part')
		return undefined;
	const props = p.getState_OtherProperty?.() || {};
	const clean = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 240) : '';
	const primitiveId = clean(p.getState_PrimitiveId?.());
	const name = clean(props['Manufacturer Part']) || clean(p.getState_Component?.()?.name) || clean(p.getState_Name?.());
	const supplierId = clean(p.getState_SupplierId?.()) || clean(props['Supplier Part']) || clean(props[PROP.supplierId]);
	if (primitiveId && name && supplierId)
		return { primitiveId, name, supplierId, designator: clean(p.getState_Designator?.()) };
	return undefined;
}

export async function readSelectionState() {
	const { projectId, schematicUuid, pageUuid } = await selectionContext();
	const primitiveIds: string[] = await E().sch_SelectControl.getAllSelectedPrimitives_PrimitiveId() ?? [];
	return { projectId, schematicUuid, pageUuid, primitiveIds: [...new Set(primitiveIds)].sort() };
}

/** 一次读取当前激活图页的真实器件，不切页、不写入。返回无坐标的核对结果供 Agent。 */
export async function verifyActiveBoundDevices(projectId: string, nodes: FlowNode[]) {
	const scope = await selectionContext();
	if (!projectId || scope.projectId !== projectId)
		return [];
	const applicable = nodes.filter(n => n.binding?.circuit?.projectId === projectId && n.binding.circuit.schematicUuid === scope.schematicUuid && n.binding.circuit.pageUuid === scope.pageUuid).slice(0, 100);
	if (!applicable.length)
		return [];
	const parts: any[] = await E().sch_PrimitiveComponent.getAll('part', false);
	if (!Array.isArray(parts))
		return [];
	const known = new Map(parts.map(p => [p.getState_PrimitiveId(), p]));
	const latest = await selectionContext();
	if (latest.projectId !== projectId || latest.schematicUuid !== scope.schematicUuid || latest.pageUuid !== scope.pageUuid)
		return [];
	return applicable.map((n) => {
		const c = n.binding!.circuit!;
		const expected = [...new Set([...(c.selectedDevices ?? []), ...(c.moduleParts ?? [])].map(p => p.primitiveId))];
		const devices = [...new Set(c.primitiveIds)].flatMap((id) => {
			const p = known.get(id);
			const value = p && schematicDevice(p);
			return value ? [{ name: value.name, supplierId: value.supplierId, designator: value.designator }] : [];
		});
		return { nodeId: n.id, schematicName: scope.schematicName, pageName: scope.pageName, devices, missingRecordedDevices: expected.filter(id => !known.has(id)).length };
	});
}

/** 仅核对传入节点在当前图页已经绑定的实际器件，不按相似位号或型号猜实例。 */
export async function readActiveBoundPins(projectId: string, nodes: FlowNode[], supplierId: string, designator?: string) {
	const scope = await selectionContext();
	if (!projectId || scope.projectId !== projectId)
		return undefined;
	const ids = new Set(nodes.flatMap((n) => {
		const c = n.binding?.circuit;
		return c?.projectId === projectId && c.schematicUuid === scope.schematicUuid && c.pageUuid === scope.pageUuid ? c.primitiveIds : [];
	}));
	if (!ids.size)
		return undefined;
	const components: any[] = await E().sch_PrimitiveComponent.getAll('part', false);
	const matches = components.map(schematicDevice).filter((p): p is BoundSchematicDevice => Boolean(p && ids.has(p.primitiveId)
		&& p.supplierId.toUpperCase() === supplierId && (!designator || p.designator.toUpperCase() === designator.toUpperCase())));
	const refs = [...new Set(matches.map(p => p.designator))];
	if (refs.length === 1 && refs[0]) {
		const siblings = components.filter(p => p.getState_Designator?.() === refs[0]);
		if (siblings.length > 1 && await verifyNativePackage(E(), siblings)) {
			const units = await Promise.all(siblings.map(async p => ({
				subPartName: p.getState_SubPartName(),
				pins: (await p.getAllPins()).map((pin: any) => ({ number: String(pin.getState_PinNumber()), name: String(pin.getState_PinName() || '') })),
			})));
			const latest = await selectionContext();
			if (latest.projectId !== projectId || latest.pageUuid !== scope.pageUuid || latest.schematicUuid !== scope.schematicUuid)
				return undefined;
			return { designator: refs[0], name: matches[0].name, supplierId, source: 'active-bound-instance', units, pins: units.flatMap(u => u.pins) };
		}
	}
	if (matches.length !== 1)
		return undefined;
	const part = matches[0];
	let geometry: any[] = [];
	try {
		geometry = unwrap<any[]>(await E().sch_SourcePin.getGeometry({ projectId, schematicName: scope.schematicName, pageName: scope.pageName, primitiveId: part.primitiveId })) || [];
	}
	catch { /* 部分符号没有几何数据，仍可能读取编辑器里的引脚属性。 */ }
	const component = components.find(p => p.getState_PrimitiveId?.() === part.primitiveId);
	if (component?.getState_SubPartName?.() || !geometry.length || geometry.some(p => !String(p.pinName ?? '').trim())) {
		const rawPins = await component?.getAllPins?.();
		if (Array.isArray(rawPins) && rawPins.length)
			geometry = rawPins.map(p => ({ pinNumber: p.getState_PinNumber?.(), pinName: p.getState_PinName?.() }));
	}
	const latest = await selectionContext();
	if (latest.projectId !== projectId || latest.pageUuid !== scope.pageUuid || latest.schematicUuid !== scope.schematicUuid || !Array.isArray(geometry) || !geometry.length)
		return undefined;
	const pins = geometry.map(p => ({ number: String(p.pinNumber ?? '').trim(), name: String(p.pinName ?? '').trim(), direction: p.direction }));
	if (pins.some(p => !p.number) || new Set(pins.map(p => p.number)).size !== pins.length)
		return undefined;
	return { designator: part.designator, name: part.name, supplierId: part.supplierId, source: 'active-bound-instance', pins };
}

/** 读取原理图当前选区（器件位号 + 矩形框 + 包围盒） */
export async function captureSelection(): Promise<CircuitSelection> {
	const context = await selectionContext();
	// 这里不能调用 openDocument/ensurePageOpen：否则会把用户从刚切到的图页拉回第一张图页
	const ids: string[] = await E().sch_SelectControl.getAllSelectedPrimitives_PrimitiveId() ?? [];
	const primitives: any[] = await E().sch_SelectControl.getAllSelectedPrimitives() ?? [];
	const designators: string[] = [];
	const selectedDevices: BoundSchematicDevice[] = [];
	let selectedPartCount = 0;
	for (const primitive of primitives) {
		try {
			const kind = primitive?.getState_ComponentType?.();
			if (kind === 'part' || (!kind && primitive?.getState_SupplierId))
				selectedPartCount++;
			const device = schematicDevice(primitive);
			if (device && ids.includes(device.primitiveId))
				selectedDevices.push(device);
			const designator = typeof primitive?.getState_Designator === 'function' ? primitive.getState_Designator() : '';
			if (designator)
				designators.push(designator);
		}
		catch {
			// 非器件图元没有位号，忽略
		}
	}

	const idSet = new Set<string>(ids);
	const rectangles: any[] = await E().sch_PrimitiveRectangle.getAll() ?? [];
	const frames: CircuitFrame[] = [];
	for (const rectangle of rectangles) {
		const primitiveId = rectangle?.getState_PrimitiveId?.();
		if (!primitiveId || !idSet.has(primitiveId))
			continue;
		frames.push({
			primitiveId,
			x: Number(rectangle.getState_TopLeftX?.() ?? 0),
			y: Number(rectangle.getState_TopLeftY?.() ?? 0),
			width: Number(rectangle.getState_Width?.() ?? 0),
			height: Number(rectangle.getState_Height?.() ?? 0),
		});
	}

	const bbox = frames.length
		? {
				minX: Math.min(...frames.map(frame => frame.x)),
				minY: Math.min(...frames.map(frame => frame.y)),
				maxX: Math.max(...frames.map(frame => frame.x + frame.width)),
				maxY: Math.max(...frames.map(frame => frame.y + frame.height)),
			}
		: undefined;

	const latest = await readSelectionState();
	if (latest.projectId !== context.projectId || latest.schematicUuid !== context.schematicUuid || latest.pageUuid !== context.pageUuid
		|| JSON.stringify(latest.primitiveIds) !== JSON.stringify([...new Set(ids)].sort())) {
		throw new Error('选区或图页已变化，请停止移动鼠标后重试');
	}
	return {
		selectedDevices,
		selectedPartCount,
		primitiveIds: [...ids],
		designators,
		frames,
		bbox,
		count: ids.length,
		projectId: context.projectId,
		boardName: context.boardName || '',
		schematicUuid: context.schematicUuid,
		schematicName: context.schematicName,
		pageUuid: context.pageUuid,
		pageName: context.pageName,
		capturedAt: new Date().toISOString(),
	};
}

function entryMatchesBoardScope(entry: ProjectSchematicEntry, scope?: CircuitBoardScope): boolean {
	if (!scope)
		return true;
	const boardName = String(scope.boardName || '').trim();
	if (boardName)
		return String(entry.boardName || '') === boardName;
	const schematicUuid = String(scope.schematicUuid || '').trim();
	if (schematicUuid)
		return entry.uuid === schematicUuid;
	return true;
}

/**
 * 在限定板子（或独立原理图）的范围内解析目标图页。
 * UUID 命中失败时不再回退到其他原理图的同名图页，避免删除后误跳到其他板子。
 */
async function resolveProjectPage(options: {
	pageUuid?: string;
	schematicUuid?: string;
	schematicName?: string;
	pageName?: string;
}, scope?: CircuitBoardScope): Promise<ResolvedProjectPage | undefined> {
	const info = await E().dmt_Project.getCurrentProjectInfo();
	if (!info)
		return undefined;
	if (scope?.projectId && String(scope.projectId) !== String(info.uuid || ''))
		return undefined;
	return resolveScopedPage(collectProjectSchematics(info).filter(entry => entryMatchesBoardScope(entry, scope)), options);
}

function resolveScopedPage(scopedEntries: ProjectSchematicEntry[], options: Partial<ResolvedProjectPage>): ResolvedProjectPage | undefined {
	if (!scopedEntries.length)
		return undefined;
	const result = (entry: ProjectSchematicEntry, page: { uuid: string; name: string }): ResolvedProjectPage => ({
		pageUuid: page.uuid,
		pageName: page.name,
		schematicUuid: entry.uuid,
		schematicName: entry.name,
		boardName: entry.boardName || '',
	});
	if (options.pageUuid) {
		for (const entry of scopedEntries) {
			const page = entry.pages.find(item => item.uuid === options.pageUuid);
			if (page)
				return result(entry, page);
		}
		// 同一原理图内图页 UUID 变更时，仅允许按图页名恢复
		if (options.schematicUuid) {
			const entry = scopedEntries.find(item => item.uuid === options.schematicUuid);
			const page = options.pageName ? entry?.pages.find(item => item.name === options.pageName) : undefined;
			if (entry && page)
				return result(entry, page);
		}
		return undefined;
	}
	if (options.schematicUuid) {
		const entry = scopedEntries.find(item => item.uuid === options.schematicUuid);
		if (!entry)
			return undefined;
		const page = options.pageName
			? entry.pages.find(item => item.name === options.pageName)
			: (entry.pages.length === 1 ? entry.pages[0] : undefined);
		if (entry && page)
			return result(entry, page);
		return undefined;
	}
	if (options.schematicName && options.pageName) {
		const matches: Array<{ entry: ProjectSchematicEntry; page: { uuid: string; name: string } }> = [];
		for (const entry of scopedEntries) {
			if (entry.name !== options.schematicName)
				continue;
			const page = entry.pages.find(item => item.name === options.pageName);
			if (page)
				matches.push({ entry, page });
		}
		// 旧数据没有 UUID 时，只在范围内只有一个同名图页候选中回退
		if (matches.length === 1)
			return result(matches[0].entry, matches[0].page);
	}
	return undefined;
}

/**
 * 在原理图中选中并缩放到已绑定的电路。
 * 有矩形框时按框的包围盒 zoomToRegion，否则适应选中图元。
 */
export async function focusCircuit(
	primitiveIds: string[],
	options: {
		bbox?: CircuitBBox;
		hideWindow?: boolean;
		schematicUuid?: string;
		schematicName?: string;
		pageUuid?: string;
		pageName?: string;
		/** 需求跳转的板子范围；由流程图绑定决定，阻止跨板子跳转 */
		scope?: CircuitBoardScope;
	} = {},
): Promise<boolean> {
	if (!Array.isArray(primitiveIds) || !primitiveIds.length)
		throw new Error('没有可定位的电路图元');
	const context = await getContext();
	const hasReference = Boolean(options.pageUuid || options.schematicUuid || options.schematicName || options.pageName);
	let pageUuid: string;
	if (hasReference) {
		const resolved = await resolveProjectPage(options, options.scope);
		if (!resolved)
			throw new Error('绑定的原理图或图页已不存在，或不属于当前流程图绑定的板子，无法跳转');
		pageUuid = resolved.pageUuid;
	}
	else {
		// 兼容不传绑定引用的外部 API：直接在当前页选中图元
		pageUuid = context.pageUuid;
	}
	const tabId = await E().dmt_EditorControl.openDocument(pageUuid);
	if (tabId)
		await E().dmt_EditorControl.waitForDocumentReady(tabId);
	await E().sch_SelectControl.clearSelected();
	const selected = Boolean(await E().sch_SelectControl.doSelectPrimitives(primitiveIds));

	try {
		if (options.bbox)
			await E().dmt_EditorControl.zoomToRegion(options.bbox.minX, options.bbox.maxX, options.bbox.minY, options.bbox.maxY, tabId);
		else if (selected)
			await E().dmt_EditorControl.zoomToSelectedPrimitives(tabId);
	}
	catch {
		// 缩放是增强行为，失败不影响选中结果
	}

	if (options.hideWindow) {
		try {
			await E().sys_IFrame.hideIFrame('power-budget-flow-editor');
		}
		catch {
			// 窗口不存在时忽略
		}
	}
	return selected;
}

export interface FlowchartBoardSchematicResult {
	/** 是否没有异常（已经位于目标页，或已成功打开目标页） */
	opened: boolean;
	/** 是否发生了实际切换 */
	switched: boolean;
	context?: SchematicContext;
	previous?: SchematicContext;
	target?: {
		pageUuid: string;
		pageName: string;
		schematicUuid: string;
		schematicName: string;
		boardName: string;
	};
	reason?: string;
}

interface BoardPageOptions {
	scope?: CircuitBoardScope;
	refs?: unknown;
	targetPageUuid?: string;
}

// getContext() 在 PCB/欢迎页会回退到工程首张图纸，不能用来判断是否已经定位。
async function focusedPage(info: any) {
	const control = E().dmt_SelectControl;
	if (!control?.getCurrentDocumentInfo)
		return currentSchematicContext(info);
	const doc = await control.getCurrentDocumentInfo();
	if (!doc?.uuid || Number(doc.documentType) !== 1 || (doc.parentProjectUuid && doc.parentProjectUuid !== info.uuid))
		return undefined;
	return findContextByPageUuid(info, String(doc.uuid));
}

/**
 * 只读解析流程图绑定的目标图页及其激活状态，不打开或切换任何文档。
 *
 * 目标页优先级：
 * 1. 传入 targetPageUuid（AI 回复记录的图页）时，优先打开该页（仍必须属于绑定范围）；
 * 2. 否则当前页已在绑定板子内，且当前页有节点电路绑定（或无任何电路绑定）时，保留当前页；
 * 3. 否则优先打开节点电路绑定最多的图页；
 * 4. 没有节点电路绑定信息时，打开绑定板子的第一张图页。
 *
 * 作用域由流程图文档的 boardBinding 转换而来；不会跨板子解析。
 */
export async function flowchartSchematicState(options: BoardPageOptions = {}): Promise<FlowchartBoardSchematicResult> {
	const scope = options.scope;
	if (!scope || (!String(scope.boardName || '').trim() && !String(scope.schematicUuid || '').trim()))
		return { opened: false, switched: false, reason: '当前流程图尚未绑定板子，保持当前原理图。' };
	const info = await E().dmt_Project.getCurrentProjectInfo();
	if (!info)
		throw new Error('请先在嘉立创 EDA 专业版中打开一个工程');
	const projectId = String(info.uuid || '');
	if (scope.projectId && String(scope.projectId) !== projectId)
		return { opened: false, switched: false, reason: '当前 EDA 工程与流程图绑定的工程不同，无法切换原理图。' };
	const entries = collectProjectSchematics(info).filter(entry => entryMatchesBoardScope(entry, scope));
	const candidates: Array<{ entry: ProjectSchematicEntry; page: { uuid: string; name: string }; context: SchematicContext }> = [];
	for (const entry of entries) {
		for (const page of entry.pages)
			candidates.push({ entry, page, context: contextFromPage(info, entry, page) });
	}
	if (!candidates.length)
		return { opened: false, switched: false, reason: '流程图绑定的板子或原理图在当前工程中不存在，无法切换。' };
	const explicitPageUuid = String(options.targetPageUuid || '').trim();
	const explicitTarget = explicitPageUuid
		? candidates.find(item => item.context.pageUuid === explicitPageUuid)
		: undefined;
	if (explicitPageUuid && !explicitTarget)
		return { opened: false, switched: false, reason: '回复时对应的原理图页已不存在，或不属于当前流程图绑定的板子，无法切换。' };
	const current = await focusedPage(info);
	const boundPageCounts = new Map<string, number>();
	if (!explicitTarget) {
		const candidateByPageUuid = new Map(candidates.map(candidate => [candidate.context.pageUuid, candidate]));
		for (const ref of Array.isArray(options.refs) ? options.refs : []) {
			const circuit = ref && typeof ref === 'object' ? ((ref as any).circuit ?? ref) : undefined;
			if (!circuit || typeof circuit !== 'object' || (circuit.projectId && circuit.projectId !== projectId))
				continue;
			const direct = circuit.pageUuid ? candidateByPageUuid.get(String(circuit.pageUuid)) : undefined;
			let resolvedPageUuid = direct?.context.pageUuid || '';
			if (!resolvedPageUuid) {
				const resolved = resolveScopedPage(entries, circuit);
				resolvedPageUuid = resolved?.pageUuid || '';
			}
			if (resolvedPageUuid)
				boundPageCounts.set(resolvedPageUuid, (boundPageCounts.get(resolvedPageUuid) || 0) + 1);
		}
	}
	let target = explicitTarget || candidates[0];
	if (!explicitTarget) {
		for (const candidate of candidates) {
			if ((boundPageCounts.get(candidate.context.pageUuid) || 0) > (boundPageCounts.get(target.context.pageUuid) || 0))
				target = candidate;
		}
		const boardName = String(scope.boardName || '').trim();
		const currentInScope = Boolean(current && current.projectId === projectId && (
			boardName ? current.boardName === boardName : Boolean(scope.schematicUuid) && current.schematicUuid === scope.schematicUuid
		));
		if (current && currentInScope) {
			const currentBoundCount = boundPageCounts.get(current.pageUuid) || 0;
			if (currentBoundCount > 0 || boundPageCounts.size === 0) {
				const currentCandidate = candidates.find(item => item.context.pageUuid === current?.pageUuid);
				if (currentCandidate)
					target = currentCandidate;
			}
		}
	}
	const targetInfo = {
		pageUuid: target.context.pageUuid,
		pageName: target.context.pageName,
		schematicUuid: target.context.schematicUuid,
		schematicName: target.context.schematicName,
		boardName: target.context.boardName || '',
	};
	return { opened: current?.pageUuid === targetInfo.pageUuid, switched: false, context: current, previous: current, target: targetInfo };
}

/** 显示定位按钮只查询上面的状态；用户点击时重新解析，打开后核实实际焦点。 */
export async function openFlowchartBoardSchematic(options: BoardPageOptions = {}): Promise<FlowchartBoardSchematicResult> {
	const state = await flowchartSchematicState(options);
	const target = state.target;
	if (!target || state.opened)
		return state;
	try {
		const editor = E().dmt_EditorControl;
		const tabId = await editor.openDocument(target.pageUuid);
		if (!tabId || await editor.waitForDocumentReady(tabId) === false)
			throw new Error('目标原理图未打开或尚未就绪');
		if (editor.activateDocument)
			await editor.activateDocument(tabId);
		const info = await E().dmt_Project.getCurrentProjectInfo();
		const actual = info && await focusedPage(info);
		if (!actual || actual.pageUuid !== target.pageUuid || actual.schematicUuid !== target.schematicUuid
			|| (options.scope?.projectId && actual.projectId !== options.scope.projectId)) {
			throw new Error('未能确认目标图页已激活，请检查当前工程与文档');
		}
		return { ...state, opened: true, switched: true, context: actual };
	}
	catch (error) {
		return {
			...state,
			reason: `切换流程图绑定板子的原理图失败：${String((error as any)?.message || error)}`,
		};
	}
}

/** 对绑定的矩形区域做只读截图，供流程图面板预览 */
export async function renderCircuitPreview(
	bbox: CircuitBBox,
	page: { schematicUuid?: string; schematicName?: string; pageUuid?: string; pageName?: string; scope?: CircuitBoardScope } = {},
): Promise<string | undefined> {
	const context = await getContext();
	const resolved = await resolveProjectPage({
		pageUuid: page.pageUuid,
		schematicUuid: page.schematicUuid,
		schematicName: page.schematicName,
		pageName: page.pageName,
	}, page.scope);
	if (!resolved)
		return undefined;
	const result = await E().sch_Document.renderRegion({
		projectId: context.projectId,
		schematicName: resolved.schematicName,
		pageName: resolved.pageName,
		region: { minX: bbox.minX, minY: bbox.minY, maxX: bbox.maxX, maxY: bbox.maxY },
		width: 520,
		format: 'png',
	});
	const file = unwrap<any>(result);
	if (!file || typeof file.arrayBuffer !== 'function')
		return undefined;
	const buffer = await file.arrayBuffer();
	return `data:image/png;base64,${bytesToBase64(new Uint8Array(buffer))}`;
}

/** 节点电路绑定校验结果 */
export type CircuitBindingStatus = 'ok' | 'changed' | 'missing' | 'foreign';

export interface CircuitBindingCheck {
	nodeId?: string;
	status: CircuitBindingStatus;
	/** 实际解析到的板子/图页信息（未解析到时不返回） */
	resolved?: boolean;
	boardName?: string;
	schematicUuid?: string;
	schematicName?: string;
	pageUuid?: string;
	pageName?: string;
	totalDesignators?: number;
	matchedDesignators?: number;
	missingDesignators?: string[];
}

export interface CircuitBindingCheckResponse {
	projectId: string;
	projectName: string;
	projectMismatch?: boolean;
	results: CircuitBindingCheck[];
}

interface CircuitCandidate {
	entry: ProjectSchematicEntry;
	page: { uuid: string; name: string };
}

/** 从工程树中收集某个绑定的候选图页；有 UUID 时绝不跨其他原理图按名称回退 */
function collectCircuitCandidates(entries: ProjectSchematicEntry[], circuit: any): CircuitCandidate[] {
	const pageUuid = String(circuit?.pageUuid || '').trim();
	const schematicUuid = String(circuit?.schematicUuid || '').trim();
	const schematicName = String(circuit?.schematicName || '').trim();
	const pageName = String(circuit?.pageName || '').trim();
	const byUuid: CircuitCandidate[] = [];
	if (pageUuid) {
		for (const entry of entries) {
			const page = entry.pages.find(item => item.uuid === pageUuid);
			if (page)
				byUuid.push({ entry, page });
		}
		if (byUuid.length)
			return byUuid;
	}
	if (schematicUuid) {
		const entry = entries.find(item => item.uuid === schematicUuid);
		if (!entry)
			return [];
		const page = pageName
			? entry.pages.find(item => item.name === pageName)
			: (entry.pages.length === 1 ? entry.pages[0] : undefined);
		return page ? [{ entry, page }] : [];
	}
	if (pageUuid)
		return [];
	if (!schematicName || !pageName)
		return [];
	const candidates: CircuitCandidate[] = [];
	for (const entry of entries) {
		if (entry.name !== schematicName)
			continue;
		const page = entry.pages.find(item => item.name === pageName);
		if (page)
			candidates.push({ entry, page });
	}
	return candidates;
}

interface CircuitCandidateMatch {
	total: number;
	matched: number;
	missingDesignators: string[];
	unresolved?: boolean;
}

async function matchCircuitCandidate(
	projectId: string,
	candidate: CircuitCandidate,
	circuit: any,
	cache: Map<string, any>,
): Promise<CircuitCandidateMatch> {
	const designators = Array.isArray(circuit?.designators)
		? circuit.designators.map((value: any) => String(value || '').trim()).filter(Boolean)
		: [];
	const primitiveIds = new Set<string>(
		Array.isArray(circuit?.primitiveIds) ? circuit.primitiveIds.map((value: any) => String(value || '')) : [],
	);
	if (!designators.length)
		return { total: 0, matched: 0, missingDesignators: [] };
	const source = E().sch_SourcePrimitiveComponent;
	if (!source || typeof source.get !== 'function') {
		// 旧 EDA 不提供源数据查询时，只确认图页存在，不误报元件缺失
		return { total: designators.length, matched: designators.length, missingDesignators: [] };
	}
	let matched = 0;
	let unresolved = false;
	const missingDesignators: string[] = [];
	const lookup = async (field: 'primitiveId' | 'designator', value: string) => {
		const key = JSON.stringify([candidate.entry.uuid, candidate.page.uuid, field, value]);
		if (!cache.has(key)) {
			cache.set(key, await source.get({
				projectId,
				schematicName: candidate.entry.name,
				pageName: candidate.page.name,
				[field]: value,
			}));
		}
		return cache.get(key);
	};
	const keyForRef = (v: unknown) => String(v || '').trim().toUpperCase();
	const records = new Map<string, Map<string, { subPartName?: string }>>();
	for (const part of [...(Array.isArray(circuit.moduleParts) ? circuit.moduleParts : []), ...(Array.isArray(circuit.selectedDevices) ? circuit.selectedDevices : [])]) {
		const ref = keyForRef(part?.designator);
		const id = String(part?.primitiveId || '');
		if (!ref || !primitiveIds.has(id))
			continue;
		const group = records.get(ref) || new Map();
		if (!group.has(id))
			group.set(id, { subPartName: part.subPartName });
		records.set(ref, group);
	}
	const counted = new Set<string>();
	for (const designator of designators) {
		const ref = keyForRef(designator);
		let exists = false;
		const saved = records.get(ref);
		const matchesId = (result: any, id: string, unit?: string) => result?.ok && result.value?.primitiveId === id
			&& keyForRef(result.value.designator) === ref && (!unit || result.value.subPartName === unit);
		if (saved?.size) {
			for (const [id, part] of saved) {
				if (!counted.has(id) && matchesId(await lookup('primitiveId', id), id, part.subPartName)) {
					counted.add(id);
					exists = true;
					break;
				}
			}
		}
		else {
			const result = await lookup('designator', designator);
			const id = String(result?.ok ? result.value?.primitiveId || '' : '');
			exists = Boolean(id) && (!primitiveIds.size || primitiveIds.has(id)) && !counted.has(id);
			if (exists)
				counted.add(id);
			if (result?.error?.code === 'DUPLICATE_DESIGNATOR') {
				// Legacy bindings may only have a flat list of primitive IDs (including wires).
				for (const candidateId of primitiveIds) {
					if (!counted.has(candidateId) && matchesId(await lookup('primitiveId', candidateId), candidateId)) {
						counted.add(candidateId);
						exists = true;
						break;
					}
				}
				unresolved ||= !primitiveIds.size;
			}
		}
		if (exists)
			matched++;
		else
			missingDesignators.push(designator);
	}
	return { total: designators.length, matched, missingDesignators, unresolved };
}

/**
 * 校验节点电路绑定（按当前工程与可选板子范围）。
 * - changed: 仅部分绑定元件仍存在
 * - missing: 原图页不存在，或所有绑定元件都已消失
 * - foreign: 匹配到其他板子（或不在流程图的板子范围）
 */
export async function validateCircuitBindings(
	refs: unknown,
	scope?: CircuitBoardScope,
): Promise<CircuitBindingCheckResponse> {
	const info = await E().dmt_Project.getCurrentProjectInfo();
	if (!info)
		throw new Error('请先在嘉立创 EDA 专业版中打开一个工程');
	const projectId = String(info.uuid || '');
	const projectName = projectDisplayName(info);
	if (scope?.projectId && String(scope.projectId) !== projectId)
		return { projectId, projectName, projectMismatch: true, results: [] };
	const entries = collectProjectSchematics(info);
	const cache = new Map<string, any>();
	const results: CircuitBindingCheck[] = [];
	for (const ref of Array.isArray(refs) ? refs : []) {
		const circuit = ref && typeof ref === 'object' ? (ref as any).circuit : undefined;
		if (!circuit || typeof circuit !== 'object')
			continue;
		const nodeId = String((ref as any).nodeId ?? '');
		const candidates = collectCircuitCandidates(entries, circuit);
		if (!candidates.length) {
			results.push({
				nodeId,
				status: 'missing',
				resolved: false,
				schematicUuid: String(circuit.schematicUuid || ''),
				schematicName: String(circuit.schematicName || ''),
				pageUuid: String(circuit.pageUuid || ''),
				pageName: String(circuit.pageName || ''),
				totalDesignators: Array.isArray(circuit.designators) ? circuit.designators.length : 0,
				matchedDesignators: 0,
				missingDesignators: Array.isArray(circuit.designators) ? circuit.designators.slice() : [],
			});
			continue;
		}
		let best: (CircuitCandidate & CircuitCandidateMatch & { inScope: boolean }) | undefined;
		for (const candidate of candidates) {
			const match = await matchCircuitCandidate(projectId, candidate, circuit, cache);
			const inScope = scope ? entryMatchesBoardScope(candidate.entry, scope) : true;
			const better = !best
				|| match.matched > best.matched
				|| (match.matched === best.matched && inScope && !best.inScope);
			if (better)
				best = { ...candidate, ...match, inScope };
		}
		if (!best) {
			results.push({ nodeId, status: 'missing', resolved: false });
			continue;
		}
		let status: CircuitBindingStatus;
		if (scope && !best.inScope)
			status = best.matched > 0 || best.total === 0 ? 'foreign' : 'missing';
		else if (!best.total || best.matched === best.total)
			status = 'ok';
		else if (best.matched > 0 || best.unresolved)
			status = 'changed';
		else
			status = 'missing';
		results.push({
			nodeId,
			status,
			resolved: true,
			boardName: best.entry.boardName || '',
			schematicUuid: best.entry.uuid,
			schematicName: best.entry.name,
			pageUuid: best.page.uuid,
			pageName: best.page.name,
			totalDesignators: best.total,
			matchedDesignators: best.matched,
			missingDesignators: best.missingDesignators,
		});
	}
	return { projectId, projectName, results };
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 纯 JS base64，避免依赖宿主 btoa/Buffer */
function bytesToBase64(bytes: Uint8Array): string {
	let output = '';
	for (let index = 0; index < bytes.length; index += 3) {
		const first = bytes[index];
		const second = bytes[index + 1];
		const third = bytes[index + 2];
		const triple = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
		output += BASE64_CHARS[(triple >> 18) & 63];
		output += BASE64_CHARS[(triple >> 12) & 63];
		output += second === undefined ? '=' : BASE64_CHARS[(triple >> 6) & 63];
		output += third === undefined ? '=' : BASE64_CHARS[triple & 63];
	}
	return output;
}

let pendingCircuitBinding: CircuitSelection | null = null;

/** 旧菜单/兼容入口捕获的选区，等待编辑器取走 */
export function setPendingCircuitBinding(selection: CircuitSelection): void {
	pendingCircuitBinding = selection;
}

/** 编辑器取走待绑定选区（取走后清空） */
export function takePendingCircuitBinding(): CircuitSelection | null {
	const current = pendingCircuitBinding;
	pendingCircuitBinding = null;
	return current;
}

/**
 * 读取当前原理图页的只读快照，供「完全权限」上下文阅读。
 * 组件列表通过文档层 API 枚举，引脚/网络/属性统一整理为纯 JSON，避免把 EDA 对象传入模型上下文。
 */
export async function readSchematicSnapshot(): Promise<SchematicSnapshot> {
	const context = await getContext();
	await ensurePageOpen(context);
	try {
		unwrap(await E().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 }));
	}
	catch {
		// 画布未就绪时仍尽量读取源数据
	}
	const pageGeometry = await readSchematicPageGeometry();
	let pinNets = new Map<string, Record<string, string>>();
	try {
		pinNets = parsePinNets(await E().sch_Netlist.getNetlist('EasyEDA'));
	}
	catch {
		pinNets = new Map();
	}
	let rawComponents: any[] = [];
	try {
		rawComponents = await E().sch_PrimitiveComponent.getAll('part') ?? [];
	}
	catch {
		rawComponents = [];
	}
	const components: SchematicSnapshotComponent[] = [];
	for (const component of rawComponents) {
		const primitiveId = String(component.getState_PrimitiveId?.() ?? '');
		const designator = String(component.getState_Designator?.() ?? '');
		const info = component.getState_Component?.() || {};
		const libraryUuid = String(info.libraryUuid ?? '');
		const symbolUuid = info.uuid !== undefined ? String(info.uuid) : '';
		const nets = designator ? (pinNets.get(designator) || {}) : {};
		const pins: SchematicSnapshotPin[] = [];
		try {
			const rawPins: any[] = await component.getAllPins?.() ?? [];
			for (const pin of rawPins) {
				const pinNumber = String(pin.getState_PinNumber?.() ?? '');
				const entry: SchematicSnapshotPin = {
					pinId: String(pin.getState_PrimitiveId?.() ?? ''),
					pinNumber,
					pinName: String(pin.getState_PinName?.() ?? ''),
					x: Number(pin.getState_X?.() ?? 0),
					y: Number(pin.getState_Y?.() ?? 0),
					net: String(nets[pinNumber] || ''),
				};
				if (pin.getState_NoConnected?.())
					entry.noConnected = true;
				pins.push(entry);
			}
		}
		catch {
			// 引脚读取失败不影响其它器件
		}
		const entry: SchematicSnapshotComponent = {
			primitiveId,
			designator,
			name: String(component.getState_Name?.() || info.name || ''),
			libraryUuid,
			x: Number(component.getState_X?.() ?? 0),
			y: Number(component.getState_Y?.() ?? 0),
			rotation: Number(component.getState_Rotation?.() ?? 0),
			mirror: Boolean(component.getState_Mirror?.()),
			properties: JSON.parse(JSON.stringify(otherProps(component))),
			pins,
		};
		if (symbolUuid)
			entry.symbolUuid = symbolUuid;
		const subPartName = component.getState_SubPartName?.();
		if (subPartName)
			entry.subPartName = String(subPartName);
		components.push(entry);
	}
	let rawWires: any[] = [];
	try {
		rawWires = await E().sch_PrimitiveWire.getAll() ?? [];
	}
	catch {
		rawWires = [];
	}
	const wires: SchematicSnapshotWire[] = rawWires.map((wire: any) => {
		const line = wire.getState_Line?.();
		return {
			primitiveId: String(wire.getState_PrimitiveId?.() ?? ''),
			line: Array.isArray(line) ? JSON.parse(JSON.stringify(line)) : [],
			net: String(wire.getState_Net?.() ?? ''),
		};
	});
	let rawFlags: any[] = [];
	try {
		rawFlags = await E().sch_PrimitiveComponent.getAll('netflag') ?? [];
	}
	catch {
		rawFlags = [];
	}
	const netFlags: SchematicSnapshotNetFlag[] = rawFlags.map((flag: any) => {
		const entry: SchematicSnapshotNetFlag = {
			primitiveId: String(flag.getState_PrimitiveId?.() ?? ''),
			name: String(flag.getState_Name?.() ?? ''),
			net: String(flag.getState_Net?.() || flag.getState_Name?.() || ''),
			x: Number(flag.getState_X?.() ?? 0),
			y: Number(flag.getState_Y?.() ?? 0),
			rotation: Number(flag.getState_Rotation?.() ?? 0),
		};
		const designator = flag.getState_Designator?.();
		if (designator)
			entry.designator = String(designator);
		const componentType = flag.getState_ComponentType?.();
		if (componentType !== undefined)
			entry.componentType = String(componentType);
		return entry;
	});
	let rawNetPorts: any[] = [];
	try {
		rawNetPorts = await E().sch_PrimitiveComponent.getAll('netport') ?? [];
	}
	catch {
		rawNetPorts = [];
	}
	const netPorts: SchematicSnapshotNetPort[] = rawNetPorts.map((port: any) => ({
		primitiveId: String(port.getState_PrimitiveId?.() ?? ''),
		name: String(port.getState_Name?.() ?? ''),
		net: String(port.getState_Net?.() || port.getState_Name?.() || ''),
		x: Number(port.getState_X?.() ?? 0),
		y: Number(port.getState_Y?.() ?? 0),
		rotation: Number(port.getState_Rotation?.() ?? 0),
	}));
	return {
		projectId: context.projectId,
		projectName: context.projectName,
		...(context.boardName ? { boardName: context.boardName } : {}),
		schematicUuid: context.schematicUuid,
		schematicName: context.schematicName,
		pageUuid: context.pageUuid,
		pageName: context.pageName,
		capturedAt: new Date().toISOString(),
		componentCount: components.length,
		wireCount: wires.length,
		netFlagCount: netFlags.length,
		netPortCount: netPorts.length,
		page: pageGeometry,
		components,
		wires,
		netFlags,
		netPorts,
	};
}

type RestorePrimitiveKind = keyof SchematicRestorePoint['primitiveIds'];
type RestorePrimitiveIds = SchematicRestorePoint['primitiveIds'];

const RESTORE_PRIMITIVE_KINDS: RestorePrimitiveKind[] = ['components', 'wires', 'netFlags', 'netPorts', 'rectangles', 'texts'];

function sameSchematicTarget(left: Partial<SchematicContext> | undefined, right: Partial<SchematicContext> | undefined): boolean {
	return Boolean(left?.projectId && right?.projectId
		&& left.projectId === right.projectId
		&& left.schematicUuid === right.schematicUuid
		&& left.pageUuid === right.pageUuid);
}

function emptyRestoreCounts(): Record<RestorePrimitiveKind, number> {
	return { components: 0, wires: 0, netFlags: 0, netPorts: 0, rectangles: 0, texts: 0 };
}

function primitiveIdsOf(list: any[], kind: string): string[] {
	const ids: string[] = [];
	for (const item of list || []) {
		const id = String(item?.getState_PrimitiveId?.() ?? '').trim();
		if (!id)
			throw new Error(`${kind} 中有图元缺少 ID，无法可靠记录恢复点`);
		ids.push(id);
	}
	return [...new Set(ids)].sort();
}

async function readRestorePrimitiveIds(): Promise<RestorePrimitiveIds> {
	const api = E();
	const read = async (kind: string, getter: () => Promise<any[]>): Promise<string[]> => {
		try {
			return primitiveIdsOf(await getter() ?? [], kind);
		}
		catch (error) {
			throw new Error(`读取${kind}失败：${String((error as any)?.message || error)}`);
		}
	};
	const optional = async (kind: string, getter: () => Promise<any[]>): Promise<string[]> => {
		try {
			return primitiveIdsOf(await getter() ?? [], kind);
		}
		catch {
			// 旧版 EDA 可能不认识 netport 类型；缺省按空清单继续，避免阻断旧模块的捕获/恢复。
			return [];
		}
	};
	return {
		components: await read('器件', () => api.sch_PrimitiveComponent.getAll('part')),
		wires: await read('导线', () => api.sch_PrimitiveWire.getAll()),
		netFlags: await read('网络符号', () => api.sch_PrimitiveComponent.getAll('netflag')),
		netPorts: await optional('网络端口', () => api.sch_PrimitiveComponent.getAll('netport')),
		rectangles: await read('矩形/模块框', () => api.sch_PrimitiveRectangle.getAll()),
		texts: await read('文本标注', () => api.sch_PrimitiveText.getAll()),
	};
}

function diffPrimitiveIds(current: RestorePrimitiveIds, baseline: RestorePrimitiveIds): RestorePrimitiveIds {
	const diff = emptyRestoreIds();
	for (const kind of RESTORE_PRIMITIVE_KINDS) {
		const base = new Set(baseline[kind]);
		diff[kind] = current[kind].filter(id => !base.has(id)).sort();
	}
	return diff;
}

function emptyRestoreIds(): RestorePrimitiveIds {
	return { components: [], wires: [], netFlags: [], netPorts: [], rectangles: [], texts: [] };
}

function countRestoreIds(ids: RestorePrimitiveIds): Record<RestorePrimitiveKind, number> {
	const counts = emptyRestoreCounts();
	for (const kind of RESTORE_PRIMITIVE_KINDS)
		counts[kind] = ids[kind].length;
	return counts;
}

function countRestoreTotal(counts: Record<RestorePrimitiveKind, number>): number {
	return RESTORE_PRIMITIVE_KINDS.reduce((total, kind) => total + counts[kind], 0);
}

function normalizeRestoreTarget(value: Partial<SchematicContext> | undefined): SchematicContext {
	const target: SchematicContext = {
		projectId: String(value?.projectId || '').trim(),
		projectName: String(value?.projectName || ''),
		...(value?.boardName ? { boardName: String(value.boardName) } : {}),
		schematicUuid: String(value?.schematicUuid || '').trim(),
		schematicName: String(value?.schematicName || '').trim(),
		pageUuid: String(value?.pageUuid || '').trim(),
		pageName: String(value?.pageName || '').trim(),
	};
	if (!target.projectId || !target.schematicUuid || !target.pageUuid || !target.schematicName || !target.pageName)
		throw new Error('目标原理图页信息不完整，无法定位恢复目标');
	return target;
}

async function activateRestoreTarget(target: SchematicContext): Promise<SchematicContext> {
	const info = await E().dmt_Project.getCurrentProjectInfo();
	if (!info)
		throw new Error('请先在嘉立创 EDA 专业版中打开原工程');
	if (String(info.uuid || '') !== target.projectId)
		throw new Error('当前 EDA 已切换到其他工程，无法自动切回；请切回原工程后重试');
	const boardName = String(target.boardName || '').trim();
	const state = await openFlowchartBoardSchematic({
		scope: {
			projectId: target.projectId,
			boardName,
			...(boardName ? {} : { schematicUuid: target.schematicUuid }),
		},
		targetPageUuid: target.pageUuid,
		refs: [],
	});
	if (!state.opened || !state.context || !sameSchematicTarget(state.context, target))
		throw new Error(state.reason || '未能切回写入前的原理图页，请检查目标图页是否仍存在');
	return state.context;
}

async function waitForRestoreSettled(projectId: string, warnings: string[]): Promise<void> {
	try {
		const persisted = await E().sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 120000 });
		if (persisted?.ok !== true && persisted?.notApplicable !== true)
			warnings.push(`等待写入落盘未确认：${persisted?.error?.message || persisted?.error?.code || '未知状态'}`);
	}
	catch (error) {
		warnings.push(`等待写入落盘失败：${String((error as any)?.message || error)}`);
	}
	try {
		const state = await E().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
		if (state?.ok !== true || state?.timeout)
			warnings.push(state?.timeout ? '等待画布刷新超时' : '画布尚未确认同步');
	}
	catch (error) {
		warnings.push(`等待画布刷新失败：${String((error as any)?.message || error)}`);
	}
}

/**
 * 在写入前记录原理图恢复点。
 * 记录完整只读快照与当前各类图元 ID；恢复时只删除快照之后新增的图元，保留用户既有内容。
 */
export async function captureSchematicRestorePoint(contextOverride?: SchematicContext): Promise<SchematicRestorePoint> {
	const requested = contextOverride ? normalizeRestoreTarget(contextOverride) : null;
	const context = requested
		? await activateRestoreTarget(requested)
		: normalizeRestoreTarget(await getContext());
	try {
		await E().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
	}
	catch {
		// 画布未就绪时仍尝试读取；若无法读取完整图元会明确失败，不会在无快照时写入
	}
	const primitiveIds = await readRestorePrimitiveIds();
	const snapshot = await readSchematicSnapshot();
	if (!sameSchematicTarget(snapshot, context))
		throw new Error('读取恢复快照期间图页已切换，未开始写入');
	const actual = await getContext();
	if (!sameSchematicTarget(actual, context))
		throw new Error('记录恢复快照期间活动图页已变化，未开始写入');
	return {
		version: 1,
		context,
		capturedAt: new Date().toISOString(),
		snapshot,
		primitiveIds,
	};
}

function validateRestorePoint(value: unknown): SchematicRestorePoint {
	const point = value as SchematicRestorePoint;
	if (!point || typeof point !== 'object' || point.version !== 1 || !point.context || typeof point.context !== 'object'
		|| !point.primitiveIds || typeof point.primitiveIds !== 'object' || !point.snapshot || typeof point.snapshot !== 'object') {
		throw new Error('缺少有效的原理图恢复点，无法恢复写入前快照');
	}
	for (const kind of RESTORE_PRIMITIVE_KINDS) {
		if (kind === 'netPorts' && point.primitiveIds[kind] === undefined) {
			// 1.3.2 及更早版本的恢复点没有 netPorts 类别，按空清单兼容。
			(point.primitiveIds as any)[kind] = [];
			continue;
		}
		const ids = point.primitiveIds[kind];
		if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id))
			throw new Error(`原理图恢复点的 ${kind} 图元清单无效`);
	}
	normalizeRestoreTarget(point.context);
	return point;
}

/**
 * 恢复写入前快照：删除恢复点之后新增的器件、导线、网络符号、模块框与标注。
 * 不重写或删除恢复点中已有的图元；若既有图元缺失或仍残留新增图元，会返回 restored=false 与告警。
 */
export async function restoreSchematicRestorePoint(restorePointInput: unknown): Promise<SchematicRestoreResult> {
	// 旧版恢复点没有 netPorts 基线；无法判断哪些端口是新增的，恢复时以当前端口清单为基线，保留既有端口。
	const legacyNetPorts = !(restorePointInput as any)?.primitiveIds?.netPorts;
	const restorePoint = validateRestorePoint(restorePointInput);
	const target = normalizeRestoreTarget(restorePoint.context);
	const context = await activateRestoreTarget(target);
	const identity = {
		projectId: context.projectId,
		schematicName: context.schematicName,
		pageName: context.pageName,
	};
	const baseline = restorePoint.primitiveIds;
	const warnings: string[] = [];
	const removed = emptyRestoreCounts();
	let remainingAdded = emptyRestoreIds();
	let missingBaseline = emptyRestoreIds();
	try {
		await E().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
	}
	catch {
		// 后续读取与回读会给出明确结果
	}

	const scan = async (): Promise<RestorePrimitiveIds> => {
		const current = await readRestorePrimitiveIds();
		return current;
	};

	const removePrimitives = async (ids: RestorePrimitiveIds): Promise<void> => {
		const api = E();
		const failures: string[] = [];
		const remove = async (kind: RestorePrimitiveKind, id: string, run: () => Promise<any>) => {
			try {
				unwrap(await run());
			}
			catch (error) {
				failures.push(`${kind}:${id}（${String((error as any)?.message || error)}）`);
			}
		};
		for (const id of ids.netFlags)
			await remove('netFlags', id, () => api.sch_SourcePrimitiveComponent.removeNetFlag({ ...identity, primitiveId: id }));
		for (const id of ids.wires)
			await remove('wires', id, () => api.sch_SourcePrimitiveWire.remove({ ...identity, primitiveId: id }));
		for (const id of ids.texts)
			await remove('texts', id, () => api.sch_SourcePrimitiveText.remove({ ...identity, primitiveId: id }));
		for (const id of ids.rectangles)
			await remove('rectangles', id, () => api.sch_SourcePrimitiveRectangle.remove({ ...identity, primitiveId: id }));
		for (const id of ids.netPorts) {
			let removedByEditor = false;
			if (typeof api.sch_PrimitiveComponent?.delete === 'function') {
				try {
					removedByEditor = Boolean(await api.sch_PrimitiveComponent.delete(id));
				}
				catch {
					removedByEditor = false;
				}
			}
			if (!removedByEditor)
				await remove('netPorts', id, () => api.sch_SourcePrimitiveComponent.remove({ ...identity, primitiveId: id, withWires: false }));
		}
		for (const id of ids.components)
			await remove('components', id, () => api.sch_SourcePrimitiveComponent.remove({ ...identity, primitiveId: id, withWires: false }));
		if (failures.length)
			warnings.push(`删除新增图元时有 ${failures.length} 项未成功：${failures.slice(0, 6).join('；')}${failures.length > 6 ? ' 等' : ''}`);
	};

	const requiredApi = E();
	let canRemove = true;
	const first = await scan();
	if (legacyNetPorts)
		baseline.netPorts = [...first.netPorts];
	const initialAdded = diffPrimitiveIds(first, baseline);
	const initialAddedTotal = countRestoreTotal(countRestoreIds(initialAdded));
	if (initialAddedTotal > 0) {
		canRemove = Boolean(requiredApi.sch_SourcePrimitiveComponent?.remove && requiredApi.sch_SourcePrimitiveComponent?.removeNetFlag
			&& requiredApi.sch_SourcePrimitiveWire?.remove && requiredApi.sch_SourcePrimitiveRectangle?.remove
			&& requiredApi.sch_SourcePrimitiveText?.remove);
		if (!canRemove)
			warnings.push('当前 EDA 版本缺少删除新增图元的接口，未能恢复写入前快照');
	}
	if (canRemove) {
		let pending = initialAdded;
		for (let pass = 0; pass < 2; pass++) {
			if (countRestoreTotal(countRestoreIds(pending)) === 0)
				break;
			await removePrimitives(pending);
			await waitForRestoreSettled(context.projectId, warnings);
			const afterPass = await scan();
			pending = diffPrimitiveIds(afterPass, baseline);
			if (countRestoreTotal(countRestoreIds(pending)) === 0)
				break;
			if (pass === 1)
				warnings.push('回读后仍有新增图元残留，请手动核对图页');
		}
	}
	await waitForRestoreSettled(context.projectId, warnings);
	const finalIds = await scan();
	remainingAdded = diffPrimitiveIds(finalIds, baseline);
	missingBaseline = diffPrimitiveIds(baseline, finalIds);
	for (const kind of RESTORE_PRIMITIVE_KINDS) {
		if (missingBaseline[kind].length)
			warnings.push(`写入前已有的 ${missingBaseline[kind].length} 个 ${kind} 图元已不在图页，无法由恢复点重建`);
	}
	const remainingCounts = countRestoreIds(remainingAdded);
	const missingCounts = countRestoreIds(missingBaseline);
	for (const kind of RESTORE_PRIMITIVE_KINDS)
		removed[kind] = Math.max(0, initialAdded[kind].length - remainingCounts[kind]);
	const restored = countRestoreTotal(remainingCounts) === 0 && countRestoreTotal(missingCounts) === 0;
	if (!restored && countRestoreTotal(remainingCounts) > 0 && canRemove)
		warnings.push(`恢复后仍残留 ${countRestoreTotal(remainingCounts)} 个新增图元`);
	return {
		restored,
		context: { ...context, projectId: target.projectId },
		removed,
		remainingAdded: remainingCounts,
		warnings: [...new Set(warnings)],
	};
}

/**
 * 完全权限模式下执行受控的原理图修改操作。
 * 使用 SCH_SourcePrimitiveComponent / SCH_SourcePrimitiveWire 的 Source API，并在写入后等待持久化。
 */
export async function applySchematicOperations(operationsInput: unknown, contextOverride?: SchematicContext): Promise<SchematicOperationsResult> {
	const operations = Array.isArray(operationsInput) ? operationsInput : [];
	if (!operations.length)
		throw new Error('没有要执行的原理图修改操作');
	if (operations.length > 80)
		throw new Error('一次最多执行 80 项原理图修改操作');
	const context = contextOverride ?? await getContext();
	const identity = {
		projectId: context.projectId,
		schematicName: context.schematicName,
		pageName: context.pageName,
	};
	const results: SchematicOperationResult[] = [];
	const warnings: string[] = [];
	let applied = 0;
	let failed = 0;
	const numberValue = (value: any): number | undefined => {
		if (value === undefined || value === null || value === '')
			return undefined;
		const number = Number(value);
		return Number.isFinite(number) ? number : undefined;
	};
	const propertiesValue = (value: any): Record<string, string> | undefined => {
		if (!value || typeof value !== 'object' || Array.isArray(value))
			return undefined;
		const result: Record<string, string> = {};
		for (const [key, raw] of Object.entries(value)) {
			if (raw === undefined || raw === null)
				continue;
			result[key] = String(raw);
		}
		return result;
	};
	const lineValue = (value: any): number[] | number[][] | undefined => {
		if (!Array.isArray(value) || value.length < 2)
			return undefined;
		if (Array.isArray(value[0])) {
			const points: number[][] = [];
			for (const point of value) {
				if (!Array.isArray(point) || point.length !== 2)
					return undefined;
				const x = Number(point[0]);
				const y = Number(point[1]);
				if (!Number.isFinite(x) || !Number.isFinite(y))
					return undefined;
				points.push([x, y]);
			}
			return points.length >= 2 ? points : undefined;
		}
		if (value.length % 2 !== 0)
			return undefined;
		const numbers = value.map((item: any) => Number(item));
		return numbers.every((item: number) => Number.isFinite(item)) ? numbers : undefined;
	};
	// Legacy cards may contain removeWire + addWire. Check every replacement segment
	// before any destructive call; the native API otherwise rejects it only after removal.
	if (operations.some(item => String(item?.op || '').trim() === 'removeWire')) {
		for (const [index, operation] of operations.entries()) {
			if (String(operation?.op || '').trim() !== 'addWire')
				continue;
			const line = lineValue(operation.line)?.flat();
			if (!line || line.length < 4 || line.length % 2)
				throw new Error(`第 ${index + 1} 项导线格式无效，未删除任何导线`);
			for (let i = 2; i < line.length; i += 2) {
				if (line[i] !== line[i - 2] && line[i + 1] !== line[i - 1])
					throw new Error(`第 ${index + 1} 项导线第 ${i / 2} 段不是水平或垂直，未删除任何导线；仅改名请使用原位改名`);
			}
		}
	}
	const resolveComponentId = async (operation: any): Promise<string> => {
		const direct = String(operation?.primitiveId ?? '').trim();
		if (direct)
			return direct;
		const designator = String(operation?.designator ?? '').trim();
		if (!designator)
			throw new Error('需要 designator 或 primitiveId');
		const lookup = unwrap<any>(await E().sch_SourcePrimitiveComponent.get({ ...identity, designator }));
		const id = String(lookup?.primitiveId ?? '');
		if (!id)
			throw new Error(`找不到位号 ${designator} 的器件`);
		return id;
	};
	for (let index = 0; index < operations.length; index++) {
		const raw = operations[index];
		const operation = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as any : null;
		const kind = String(operation?.op ?? '').trim();
		let createdComponent: NonNullable<SchematicOperationResult['component']> | undefined;
		try {
			if (!operation || !kind)
				throw new Error('操作缺少 op');
			if (kind === 'updateComponent') {
				const primitiveId = await resolveComponentId(operation);
				const patch: any = { ...identity, primitiveId };
				let changed = false;
				if (operation.newDesignator !== undefined) {
					const designator = String(operation.newDesignator).trim();
					if (!designator)
						throw new Error('newDesignator 不能为空');
					patch.designator = designator;
					changed = true;
				}
				for (const key of ['x', 'y', 'rotation']) {
					if (operation[key] !== undefined) {
						const value = numberValue(operation[key]);
						if (value === undefined)
							throw new Error(`${key} 不是有效数值`);
						patch[key] = value;
						changed = true;
					}
				}
				if (operation.mirror !== undefined) {
					patch.mirror = Boolean(operation.mirror);
					changed = true;
				}
				if (operation.properties !== undefined) {
					const properties = propertiesValue(operation.properties);
					if (!properties)
						throw new Error('properties 必须是对象');
					patch.properties = properties;
					changed = true;
				}
				if (!changed)
					throw new Error('updateComponent 没有可更新的字段');
				unwrap(await E().sch_SourcePrimitiveComponent.update(patch));
				if (patch.designator)
					warnings.push(`第 ${index + 1} 项修改了位号，请同步检查流程图绑定`);
			}
			else if (kind === 'replaceComponent') {
				const primitiveId = await resolveComponentId(operation);
				const libraryUuid = String(operation.libraryUuid ?? '').trim();
				const name = String(operation.name ?? '').trim();
				if (!libraryUuid || !name)
					throw new Error('replaceComponent 需要 libraryUuid 和 name');
				unwrap(await E().sch_SourcePrimitiveComponent.replace({ ...identity, primitiveId, libraryUuid, name }));
			}
			else if (kind === 'removeComponent') {
				const primitiveId = await resolveComponentId(operation);
				const removed = unwrap<any>(await E().sch_SourcePrimitiveComponent.remove({
					...identity,
					primitiveId,
					...(operation.withWires === true ? { withWires: true } : {}),
				}));
				if (Number(removed?.removedWires) > 0)
					warnings.push(`第 ${index + 1} 项同时删除了 ${removed.removedWires} 条关联走线`);
			}
			else if (kind === 'addComponent') {
				const libraryUuid = String(operation.libraryUuid ?? '').trim();
				const name = String(operation.name ?? '').trim();
				const x = numberValue(operation.x);
				const y = numberValue(operation.y);
				if (!libraryUuid || !name || x === undefined || y === undefined)
					throw new Error('addComponent 需要 libraryUuid、name、x、y');
				const nodeId = String(operation.nodeId ?? operation.properties?.PowerBudgetNodeId ?? '').trim();
				const options: any = { ...identity, libraryUuid, name, x, y };
				if (operation.designator !== undefined && String(operation.designator).trim())
					options.designator = String(operation.designator).trim();
				if (operation.rotation !== undefined) {
					const rotation = numberValue(operation.rotation);
					if (rotation === undefined)
						throw new Error('rotation 不是有效数值');
					options.rotation = rotation;
				}
				if (operation.mirror !== undefined)
					options.mirror = Boolean(operation.mirror);
				if (operation.subPartName !== undefined && String(operation.subPartName).trim())
					options.subPartName = String(operation.subPartName).trim();
				let properties: Record<string, string> = {};
				if (operation.properties !== undefined) {
					const parsedProperties = propertiesValue(operation.properties);
					if (!parsedProperties)
						throw new Error('properties 必须是对象');
					properties = parsedProperties;
				}
				if (nodeId)
					properties[PROP.nodeId] = nodeId;
				if (Object.keys(properties).length)
					options.properties = properties;
				const added = unwrap<any>(await E().sch_SourcePrimitiveComponent.add(options));
				const addedPrimitiveId = String(added?.primitiveId || '').trim();
				const addedDesignator = String(added?.designator || options.designator || '').trim();
				createdComponent = {
					...(nodeId ? { nodeId } : {}),
					name,
					libraryUuid,
					...(addedDesignator ? { designator: addedDesignator } : {}),
					primitiveId: addedPrimitiveId,
				};
			}
			else if (kind === 'addWire') {
				const line = lineValue(operation.line);
				if (!line)
					throw new Error('addWire 的 line 必须是至少 2 个端点的坐标数组');
				const options: any = { ...identity, line };
				if (operation.net !== undefined && String(operation.net).trim())
					options.net = String(operation.net).trim();
				unwrap(await E().sch_SourcePrimitiveWire.add(options));
			}
			else if (kind === 'removeWire') {
				const primitiveId = String(operation.primitiveId ?? '').trim();
				if (!primitiveId)
					throw new Error('removeWire 需要 primitiveId');
				unwrap(await E().sch_SourcePrimitiveWire.remove({ ...identity, primitiveId }));
				warnings.push(`第 ${index + 1} 项删除了导线组 ${primitiveId}；同一连通网络的走线可能一并删除`);
			}
			else if (kind === 'addNetFlag') {
				const type = String(operation.type ?? '').trim();
				const net = String(operation.net ?? '').trim();
				const x = numberValue(operation.x);
				const y = numberValue(operation.y);
				if (!['Power', 'Ground', 'AnalogGround', 'ProtectGround'].includes(type))
					throw new Error('addNetFlag 的 type 必须是 Power / Ground / AnalogGround / ProtectGround');
				if (!net || x === undefined || y === undefined)
					throw new Error('addNetFlag 需要 net、x、y');
				const options: any = { ...identity, type, net, x, y };
				if (operation.rotation !== undefined) {
					const rotation = numberValue(operation.rotation);
					if (rotation === undefined)
						throw new Error('rotation 不是有效数值');
					options.rotation = rotation;
				}
				if (operation.mirror !== undefined)
					options.mirror = Boolean(operation.mirror);
				unwrap(await E().sch_SourcePrimitiveComponent.addNetFlag(options));
			}
			else if (kind === 'removeNetFlag') {
				const primitiveId = String(operation.primitiveId ?? '').trim();
				if (!primitiveId)
					throw new Error('removeNetFlag 需要 primitiveId');
				unwrap(await E().sch_SourcePrimitiveComponent.removeNetFlag({ ...identity, primitiveId }));
			}
			else {
				throw new Error(`不支持的原理图操作：${kind}`);
			}
			results.push({ index, op: kind, ok: true, ...(createdComponent ? { component: createdComponent } : {}) });
			applied++;
		}
		catch (error) {
			failed++;
			results.push({ index, op: kind || '(未命名)', ok: false, error: String((error as Error)?.message || error) });
			warnings.push(`第 ${index + 1} 项失败后已停止执行后续操作`);
			break;
		}
	}
	if (applied) {
		try {
			await E().sch_SourceDocument.waitForPersistReady({ projectId: context.projectId, timeoutMs: 120000 });
		}
		catch {
			// 云端工程可能 notApplicable；写入已完成
		}
		try {
			await E().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
		}
		catch {
			// 画布刷新较慢时错误会在后续操作中体现
		}
	}
	return { ok: failed === 0, applied, failed, results, warnings };
}

/**
 * 流程图 → 原理图
 *
 * 每个有器件的节点放置一个器件，并把输入/输出/地引脚分别用
 * 「引脚 → 短导线 → 网络符号」的方式接成网络。
 */
export async function generateFromFlow(graph: FlowGraph, ctx?: SchematicContext): Promise<GenerateResult> {
	const context = ctx ?? await getContext();
	const result: GenerateResult = { created: [], skipped: [], warnings: [] };

	if (!Array.isArray(graph.nodes) || !graph.nodes.length)
		throw new Error('流程图里没有节点，先添加节点再生成');

	const page = await readSchematicPageGeometry();
	const placement = buildFlowSchematicPlacement(graph.nodes, page);
	if (page.source === 'default')
		result.warnings.push('未能读取当前原理图图框尺寸，已按 A4 默认图框安全区放置。');
	const guard = legacyPlacementGuard(graph);
	for (const node of graph.nodes) {
		const binding = node.binding ?? {};
		const reason = guard(node) || (binding.returnNet && binding.returnNet !== binding.gndNet
			? '独立输入回流不能按本地地线自动连接，请使用节点电路流程'
			: '');
		if (reason) {
			result.skipped.push({ nodeId: node.id, reason });
			continue;
		}
		const size = flowNodeSize(node);
		const target = flowCenterToSchematic(
			placement,
			(Number(node.x) || 0) + size.width / 2,
			(Number(node.y) || 0) + size.height / 2,
		);
		const bodyCenter = node.role === 'convert' || node.role === 'process'
			? await readSymbolBodyCenter(binding)
			: undefined;
		const position = {
			x: target.x - (bodyCenter?.x || 0),
			y: target.y - (bodyCenter?.y || 0),
		};

		if (node.role === 'positive') {
			await placeNetFlag(context, binding.vin || 'VIN', position, 'Power');
			continue;
		}
		if (node.role === 'negative') {
			await placeNetFlag(context, binding.gndNet || 'GND', position, 'Ground');
			continue;
		}
		if (node.role === 'ground') {
			await placeNetFlag(context, binding.gndNet || binding.vout || 'GND', position, 'Ground');
			continue;
		}

		if (!binding.name || !binding.libraryUuid) {
			result.skipped.push({ nodeId: node.id, reason: '未绑定器件' });
			continue;
		}

		try {
			const placed = unwrap<{ primitiveId: string; designator: string }>(await E().sch_SourcePrimitiveComponent.add({
				projectId: context.projectId,
				schematicName: context.schematicName,
				pageName: context.pageName,
				libraryUuid: binding.libraryUuid,
				name: binding.name,
				x: position.x,
				y: position.y,
				designator: binding.designator || 'U?',
				properties: {
					[PROP.nodeId]: node.id,
					[PROP.role]: node.role,
					[PROP.title]: node.title,
					[PROP.vin]: binding.vin || '',
					[PROP.vout]: binding.vout || '',
					[PROP.gnd]: binding.gndNet || '',
				},
			}));

			const pins = unwrap<any[]>(await E().sch_SourcePin.getGeometry({
				projectId: context.projectId,
				schematicName: context.schematicName,
				pageName: context.pageName,
				primitiveId: placed.primitiveId,
			})) || [];

			const inputPin = pickPin(pins, binding.pinIn, [/^(VIN|V_IN|IN|VI|VCC|VDD|DCIN|PWRIN)$/i], 'left');
			const outputPin = pickPin(pins, binding.pinOut, [/^(VOUT|V_OUT|OUT|VO|VCC_OUT)$/i], 'right');
			const groundPin = pickPin(pins, binding.pinGnd, [/(^|_)GND($|_|\))|(^|_)VSS($|_)|(^|_)0V($|_)/i], 'bottom');

			if (inputPin)
				await wirePinToFlag(context, inputPin, binding.vin || `VIN_${node.id}`, 'Power');
			else
				result.warnings.push(`${node.title}：未找到输入引脚`);

			if (outputPin)
				await wirePinToFlag(context, outputPin, binding.vout || `VOUT_${node.id}`, 'Power');
			else
				result.warnings.push(`${node.title}：未找到输出引脚`);

			if (groundPin)
				await wirePinToFlag(context, groundPin, binding.gndNet || 'GND', 'Ground');

			result.created.push({
				nodeId: node.id,
				designator: placed.designator,
				role: node.role,
				primitiveId: placed.primitiveId,
			});
		}
		catch (error) {
			result.skipped.push({ nodeId: node.id, reason: String((error as Error).message || error) });
		}
	}

	try {
		unwrap(await E().sch_SourceDocument.waitForPersistReady({ projectId: context.projectId }));
	}
	catch {
		// 云端工程返回 notApplicable 或等待超时都不阻断生成结果
	}
	const stored = await readStoredGraph(context.projectId);
	const storedPower = new Map((stored?.nodes ?? []).map(node => [node.id, node.power]));
	for (const node of graph.nodes) {
		if (node.power === undefined) {
			const savedPower = storedPower.get(node.id);
			if (savedPower !== undefined)
				node.power = savedPower;
		}
	}
	const storedSignals = new Map<string, FlowEdgeSignal>();
	for (const edge of stored?.edges ?? []) {
		if (edge.layer === 'signal' && edge.signal && Object.keys(edge.signal).length)
			storedSignals.set(edgeStorageKey(edge), edge.signal);
	}
	for (const edge of graph.edges ?? []) {
		if (edge.layer === 'signal') {
			edge.direction = edge.direction === 'two-way' ? 'two-way' : 'one-way';
			if (edge.signal === undefined) {
				const savedSignal = storedSignals.get(edgeStorageKey(edge));
				if (savedSignal !== undefined)
					edge.signal = savedSignal;
			}
			else {
				const signal = normalizeEdgeSignal(edge.signal);
				if (signal && Object.keys(signal).length)
					edge.signal = signal;
				else
					delete edge.signal;
			}
		}
		else {
			edge.layer = 'power';
			edge.direction = 'one-way';
			delete edge.signal;
		}
	}
	await saveGraph(context.projectId, graph);
	return result;
}

/**
 * 将节点选用的核心器件导入当前原理图（按供应商编号/型号解析真实库器件，仅放置器件，不自动走线）。
 * 幂等：仅当 coreImports 已记录该器件的 primitiveId 时跳过。旧 binding.primitiveId 可能是
 * 换器件前遗留的生成标记，不能据此跳过新选用的核心器件。
 */
export async function importCoreComponentsToSchematic(
	graph: FlowGraph,
	ctx?: SchematicContext,
): Promise<ImportCoreComponentsResult> {
	const context = ctx ?? await getContext();
	const result: ImportCoreComponentsResult = { created: [], existing: [], skipped: [], warnings: [] };
	if (!Array.isArray(graph?.nodes) || !graph.nodes.length)
		throw new Error('流程图里没有节点，先添加节点再导入核心器件');
	const page = await readSchematicPageGeometry();
	const placement = buildFlowSchematicPlacement(graph.nodes, page);
	if (page.source === 'default')
		result.warnings.push('未能读取当前原理图图框尺寸，已按 A4 默认图框安全区放置。');

	// 核对实际原理图器件：旧 binding.primitiveId 可能是换器件前遗留的失效标记；
	// 只有器件仍真实存在，或能找到之前导入留下的 PowerBudgetCoreImport 属性时，才算已导入。
	const actualComponentIds = new Set<string>();
	const actualDesignators = new Map<string, string>();
	const actualCoreImports: Array<{ nodeId: string; name: string; supplierId: string; primitiveId: string; designator: string }> = [];
	try {
		// 只将当前激活图页中实际存在的器件当作已导入实例。已加载的其他图页可能
		// 有相同节点 id / 位号，不能据此跳过当前空页的放置。
		const allParts: any[] = await E().sch_PrimitiveComponent?.getAll?.('part', false) || [];
		for (const component of allParts) {
			const primitiveId = String(component?.getState_PrimitiveId?.() || '').trim();
			if (!primitiveId || actualComponentIds.has(primitiveId))
				continue;
			actualComponentIds.add(primitiveId);
			const designator = String(component?.getState_Designator?.() || '').trim();
			actualDesignators.set(primitiveId, designator);
			const props = otherProps(component);
			const nodeId = String(props.PowerBudgetCoreImportNodeId || '').trim();
			if (!nodeId)
				continue;
			actualCoreImports.push({
				nodeId,
				name: String(props.PowerBudgetCoreImportName || '').trim(),
				supplierId: normalizeCoreSupplierId(props.PowerBudgetCoreImportSupplier),
				primitiveId,
				designator,
			});
		}
	}
	catch {
		// 无法枚举当前工程器件时退回只按 coreImports 判断，不阻断导入。
	}
	const claimedExistingPrimitives = new Set<string>();

	interface PendingCore {
		node: FlowNode;
		seed: { name: string; supplierId: string };
		name: string;
		supplierId?: string;
		libraryUuid: string;
		symbolUuid?: string;
		symbolLibraryUuid?: string;
	}
	const pendingByNode = new Map<string, PendingCore[]>();

	const guard = legacyPlacementGuard(graph);
	for (const node of graph.nodes) {
		const reason = guard(node);
		if (reason) {
			result.skipped.push({ nodeId: node.id, reason });
			continue;
		}
		const seeds = coreSeedsFromNode(node);
		if (!seeds.length)
			continue;
		const imports = normalizeCoreImports(node.coreImports) || [];
		const binding = node.binding;
		for (const seed of seeds) {
			const existing = imports.find(entry => coreImportMatches(entry, seed) && (
				// 只有当前页的导入记录能阻止再次放件；旧页记录仍可用于库元数据。
				entry.pageUuid
					? entry.pageUuid === context.pageUuid && (!entry.schematicUuid || entry.schematicUuid === context.schematicUuid)
					: true));
			if (existing?.primitiveId)
				continue;
			const actualCore = actualCoreImports.find(part => part.nodeId === node.id
				&& !claimedExistingPrimitives.has(part.primitiveId)
				&& (coreNameKey(part.name) === coreNameKey(seed.name)
					|| (part.supplierId && part.supplierId === normalizeCoreSupplierId(seed.supplierId))));
			if (actualCore) {
				claimedExistingPrimitives.add(actualCore.primitiveId);
				const bindingMatch = bindingMatchesCoreSeed(binding, seed);
				result.existing.push({
					nodeId: node.id,
					name: actualCore.name || seed.name || binding?.name || '',
					supplierId: actualCore.supplierId || normalizeCoreSupplierId(seed.supplierId) || undefined,
					...(existing?.libraryUuid || (bindingMatch && binding?.libraryUuid) ? { libraryUuid: existing?.libraryUuid || binding?.libraryUuid } : {}),
					...(existing?.symbolUuid || (bindingMatch && binding?.symbolUuid) ? { symbolUuid: existing?.symbolUuid || binding?.symbolUuid } : {}),
					...(existing?.symbolLibraryUuid || (bindingMatch && binding?.symbolLibraryUuid) ? { symbolLibraryUuid: existing?.symbolLibraryUuid || binding?.symbolLibraryUuid } : {}),
					designator: actualCore.designator || existing?.designator || undefined,
					primitiveId: actualCore.primitiveId,
					...(context.schematicUuid ? { schematicUuid: context.schematicUuid } : {}),
					...(context.schematicName ? { schematicName: context.schematicName } : {}),
					...(context.pageUuid ? { pageUuid: context.pageUuid } : {}),
					...(context.pageName ? { pageName: context.pageName } : {}),
					importedAt: new Date().toISOString(),
				});
				continue;
			}
			if (!existing && bindingMatchesCoreSeed(binding, seed) && binding?.primitiveId && actualComponentIds.has(binding.primitiveId)) {
				claimedExistingPrimitives.add(binding.primitiveId);
				result.existing.push({
					nodeId: node.id,
					name: binding.name || seed.name || '',
					supplierId: normalizeCoreSupplierId(binding.supplierId || seed.supplierId) || undefined,
					...(binding.libraryUuid ? { libraryUuid: binding.libraryUuid } : {}),
					...(binding.symbolUuid ? { symbolUuid: binding.symbolUuid } : {}),
					...(binding.symbolLibraryUuid ? { symbolLibraryUuid: binding.symbolLibraryUuid } : {}),
					designator: actualDesignators.get(binding.primitiveId) || binding.designator || undefined,
					primitiveId: binding.primitiveId,
					...(context.schematicUuid ? { schematicUuid: context.schematicUuid } : {}),
					...(context.schematicName ? { schematicName: context.schematicName } : {}),
					...(context.pageUuid ? { pageUuid: context.pageUuid } : {}),
					...(context.pageName ? { pageName: context.pageName } : {}),
					importedAt: new Date().toISOString(),
				});
				continue;
			}
			let resolved: {
				name: string;
				supplierId?: string;
				libraryUuid: string;
				symbolUuid?: string;
				symbolLibraryUuid?: string;
			} | null = null;
			if (existing?.libraryUuid && existing.name) {
				resolved = {
					name: existing.name,
					supplierId: normalizeCoreSupplierId(existing.supplierId || seed.supplierId) || undefined,
					libraryUuid: existing.libraryUuid,
					symbolUuid: existing.symbolUuid,
					symbolLibraryUuid: existing.symbolLibraryUuid,
				};
			}
			else if (bindingMatchesCoreSeed(binding, seed) && binding?.libraryUuid && binding.name) {
				resolved = {
					name: binding.name,
					supplierId: normalizeCoreSupplierId(binding.supplierId || seed.supplierId) || undefined,
					libraryUuid: binding.libraryUuid,
					symbolUuid: binding.symbolUuid,
					symbolLibraryUuid: binding.symbolLibraryUuid,
				};
			}
			if (!resolved) {
				let supplierId = normalizeCoreSupplierId(seed.supplierId);
				let name = seed.name.trim();
				if (!supplierId && /^C\d+$/i.test(name)) {
					supplierId = normalizeCoreSupplierId(name);
					name = '';
				}
				if (supplierId) {
					const matches = await searchDevices(supplierId, 10);
					const exact = matches.find(item => normalizeCoreSupplierId(item.supplierId) === supplierId);
					if (exact) {
						resolved = {
							name: exact.name,
							supplierId,
							libraryUuid: exact.libraryUuid,
							symbolUuid: exact.symbolUuid,
							symbolLibraryUuid: exact.symbolLibraryUuid,
						};
					}
				}
				if (!resolved && name) {
					const matches = await searchDevices(name, 8);
					const exact = matches.find(item => coreNameKey(item.name) === coreNameKey(name));
					const pick = exact || (matches.length === 1 ? matches[0] : undefined);
					if (pick) {
						resolved = {
							name: pick.name,
							supplierId: normalizeCoreSupplierId(pick.supplierId || supplierId) || undefined,
							libraryUuid: pick.libraryUuid,
							symbolUuid: pick.symbolUuid,
							symbolLibraryUuid: pick.symbolLibraryUuid,
						};
					}
				}
			}
			if (!resolved?.libraryUuid || !resolved.name) {
				result.skipped.push({
					nodeId: node.id,
					...(seed.name ? { name: seed.name } : {}),
					...(seed.supplierId ? { supplierId: seed.supplierId } : {}),
					reason: '未在嘉立创元件库找到匹配的真实器件（请确认供应商编号或型号）',
				});
				continue;
			}
			const list = pendingByNode.get(node.id) || [];
			list.push({ node, seed, ...resolved });
			pendingByNode.set(node.id, list);
		}
	}

	if (!pendingByNode.size)
		return result;

	const usable = page.usable;
	const margin = 50;
	for (const list of pendingByNode.values()) {
		const node = list[0].node;
		const size = flowNodeSize(node);
		const target = flowCenterToSchematic(
			placement,
			(Number(node.x) || 0) + size.width / 2,
			(Number(node.y) || 0) + size.height / 2,
		);
		const cols = Math.min(3, list.length);
		const rows = Math.ceil(list.length / cols);
		for (let index = 0; index < list.length; index++) {
			const candidate = list[index];
			const col = index % cols;
			const row = Math.floor(index / cols);
			const centerX = clamp(target.x + (col - (cols - 1) / 2) * 150, usable.minX + margin, usable.maxX - margin);
			const centerY = clamp(target.y - (row - (rows - 1) / 2) * 120, usable.minY + margin, usable.maxY - margin);
			let bodyCenter: { x: number; y: number } | undefined;
			try {
				bodyCenter = await readSymbolBodyCenter({
					libraryUuid: candidate.libraryUuid,
					symbolUuid: candidate.symbolUuid,
					symbolLibraryUuid: candidate.symbolLibraryUuid,
				} as FlowBinding);
			}
			catch {
				bodyCenter = undefined;
			}
			const position = {
				x: centerX - (bodyCenter?.x || 0),
				y: centerY - (bodyCenter?.y || 0),
			};
			try {
				const placed = unwrap<{ primitiveId: string; designator: string }>(await E().sch_SourcePrimitiveComponent.add({
					projectId: context.projectId,
					schematicName: context.schematicName,
					pageName: context.pageName,
					libraryUuid: candidate.libraryUuid,
					name: candidate.name,
					x: position.x,
					y: position.y,
					designator: 'U?',
					properties: {
						PowerBudgetCoreImportNodeId: node.id,
						PowerBudgetCoreImportName: candidate.name,
						...(candidate.supplierId ? { PowerBudgetCoreImportSupplier: candidate.supplierId } : {}),
					},
				}));
				result.created.push({
					nodeId: node.id,
					name: candidate.name,
					...(candidate.supplierId ? { supplierId: candidate.supplierId } : {}),
					libraryUuid: candidate.libraryUuid,
					...(candidate.symbolUuid ? { symbolUuid: candidate.symbolUuid } : {}),
					...(candidate.symbolLibraryUuid ? { symbolLibraryUuid: candidate.symbolLibraryUuid } : {}),
					designator: placed.designator || '',
					primitiveId: placed.primitiveId || '',
					...(context.schematicUuid ? { schematicUuid: context.schematicUuid } : {}),
					...(context.schematicName ? { schematicName: context.schematicName } : {}),
					...(context.pageUuid ? { pageUuid: context.pageUuid } : {}),
					...(context.pageName ? { pageName: context.pageName } : {}),
					importedAt: new Date().toISOString(),
				});
			}
			catch (error) {
				result.skipped.push({
					nodeId: node.id,
					name: candidate.name,
					...(candidate.supplierId ? { supplierId: candidate.supplierId } : {}),
					reason: String((error as Error)?.message || error),
				});
			}
		}
	}

	try {
		unwrap(await E().sch_SourceDocument.waitForPersistReady({ projectId: context.projectId }));
	}
	catch {
		// 云端工程返回 notApplicable 或等待超时都不阻断结果
	}
	if (result.created.length)
		result.warnings.push('核心器件已按节点位置放置到当前原理图页；本次未自动连接引脚，请按需移动器件并连线。');
	return result;
}

/** 引脚 → 短导线 → 网络符号 */
async function wirePinToFlag(ctx: SchematicContext, pin: any, net: string, type: 'Power' | 'Ground'): Promise<void> {
	const end = outwardPoint(pin);
	if (pin.x === end.x && pin.y === end.y)
		return;
	unwrap(await E().sch_SourcePrimitiveWire.add({
		projectId: ctx.projectId,
		schematicName: ctx.schematicName,
		pageName: ctx.pageName,
		line: [[pin.x, pin.y], [end.x, end.y]],
	}));
	unwrap(await E().sch_SourcePrimitiveComponent.addNetFlag({
		projectId: ctx.projectId,
		schematicName: ctx.schematicName,
		pageName: ctx.pageName,
		type,
		net,
		x: end.x,
		y: end.y,
		rotation: 0,
	}));
}

/** 独立网络符号（正极/负极/地网络节点） */
async function placeNetFlag(ctx: SchematicContext, net: string, position: { x: number; y: number }, type: 'Power' | 'Ground'): Promise<void> {
	unwrap(await E().sch_SourcePrimitiveComponent.addNetFlag({
		projectId: ctx.projectId,
		schematicName: ctx.schematicName,
		pageName: ctx.pageName,
		type,
		net,
		x: position.x,
		y: position.y,
		rotation: 0,
	}));
}

/** 供电状态摘要，供 UI 与 Agent 查询 */
export async function status(): Promise<{
	context: SchematicContext;
	nodeCount: number;
	bindingCount: number;
	revision: number;
}> {
	const context = await getContext();
	const stored = await readStoredGraph(context.projectId);
	const nodes = stored?.nodes ?? [];
	return {
		context,
		nodeCount: nodes.length,
		bindingCount: nodes.filter(node => node.binding?.name).length,
		revision: await getRevision(context.projectId),
	};
}

export type { FlowBinding };

// 电源走线载流 / 线宽估算 API 统一从 engine 暴露，编辑器通过 host 的 traceWidth 调用。
export {
	calculateIpc2152WidthMil,
	calculateIpc2221WidthMil,
	calculateTraceWidthMil,
	calculateTraceWidths,
	COPPER_MIL_PER_OZ,
	defaultPcbInfo,
	defaultTempRiseForCurrent,
	normalizeEdgePower,
	normalizePcbInfo,
	PCB_COPPER_OPTIONS,
	PCB_LAYER_OPTIONS,
	PCB_MATERIALS,
	TEMP_RISE_BANDS,
	TEMP_RISE_HINT,
	TRACE_WIDTH_STANDARDS,
} from './trace-width';
