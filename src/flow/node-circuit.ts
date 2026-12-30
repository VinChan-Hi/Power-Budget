import type { DesignReference, DeviceSummary, FlowCircuitBinding, FlowGraph, FlowModuleNet, FlowModulePart, FlowNode, SchematicContext } from './types';
import { circuitLayout, circuitPadding as pad } from './circuit-layout';
import { routeCircuit } from './circuit-router';
import { reviewDrawing, unknownDrawingReview } from './drawing-review';
import { getContext, readLibraryDatasheetLinks, readSchematicPageGeometry, searchDevices } from './engine';
import { verifyNativePackage } from './multipart';
import { shortNodeNames } from './net-names';

export interface NodeCircuitPlan {
	nodeId: string;
	template?: 'auto' | 'ldo' | 'buck' | 'buckboost' | 'protection' | 'mcu' | 'generic';
	parts: Array<{ id: string; name: string; supplierId: string; role: 'primary' | 'support'; prefix?: string; function?: string; subPartName?: string }>;
	nets?: Array<{ name: string; pins: string[]; kind?: 'power' | 'ground' | 'return' | 'signal' | 'local' }>;
	/** 数据手册出处：只接受形状合法的条目，docId 仅允许 [a-z0-9-]，quote 截断到 400 字符。 */
	references?: DesignReference[];
}

type Box = NonNullable<FlowCircuitBinding['bbox']>;
interface Point { x: number; y: number }
type Pin = Point & { pinNumber: string; side: string; bodyBBox?: Box };
type Part = FlowModulePart & { anchor: Point; pins: Pin[]; box: Box };
interface Wire { id: string; net: string; box: Box }
interface PageNetPort { id: string; name: string; net: string; x: number; y: number; rotation: number }
interface PageNetFlag { id: string; name: string; net: string; x: number; y: number; rotation: number }
interface Result { nodeId: string; parts: FlowModulePart[]; circuit: FlowCircuitBinding; complete: boolean }
interface Job { node: FlowNode; parts: Part[]; nets: FlowModuleNet[]; frame: Box; result: Result; legacyWiring?: boolean; reuseComplete?: boolean }
const api = () => eda as any;
const upper = (v: unknown) => String(v ?? '').trim().toUpperCase();
const text = (err: unknown) => err instanceof Error ? err.message : String(err);

function sanitizeReferences(value: unknown): DesignReference[] {
	if (!Array.isArray(value))
		return [];
	const seen = new Set();
	const result: DesignReference[] = [];
	for (const item of value.slice(0, 12)) {
		if (!item || typeof item !== 'object')
			continue;
		const entry = item as Record<string, unknown>;
		const docId = String(entry.docId || '').trim();
		const page = Number(entry.page);
		const source = entry.source === 'figure' ? 'figure' : 'text';
		const quote = String(entry.quote || '').replace(/\s+/g, ' ').trim().slice(0, 400);
		const title = String(entry.title || '').slice(0, 256);
		if (!/^[a-z0-9-]+$/.test(docId) || !Number.isInteger(page) || page < 1 || page > 1500 || !quote)
			continue;
		const key = `${docId}\u0000${page}`;
		if (seen.has(key))
			continue;
		seen.add(key);
		result.push({ docId, page, source, quote, title, model: String(entry.model || '').slice(0, 256), supplierId: String(entry.supplierId || '').slice(0, 256), updatedAt: String(entry.updatedAt || '').slice(0, 40) });
	}
	return result;
}

function check(test: unknown, message: string): asserts test {
	if (!test)
		throw new Error(message);
}

function source(response: any, what: string) {
	check(response?.ok === true && response.value != null, `${what}：${response?.error?.message || response?.error?.code || 'Source API 未返回成功结果'}`);
	return response.value;
}

function idOf(value: any): string {
	const id = typeof value === 'string' ? value : value?.primitiveId;
	check(typeof id === 'string' && id.trim(), 'EDA 未返回图元 ID，请先检查图页，不要直接重复执行');
	return id;
}

function identity(ctx: SchematicContext) {
	return { projectId: ctx.projectId, schematicName: ctx.schematicName, pageName: ctx.pageName };
}

async function assertTarget(ctx: SchematicContext) {
	const current = await getContext();
	const page = await api().dmt_Schematic.getCurrentSchematicPageInfo();
	check(current.projectId === ctx.projectId && current.schematicUuid === ctx.schematicUuid && current.pageUuid === ctx.pageUuid
		&& current.schematicName === ctx.schematicName && current.pageName === ctx.pageName && page?.uuid === ctx.pageUuid, '请重新打开方案对应的工程和原理图图页');
}

async function consistent() {
	const state = await api().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
	check(state?.ok === true && !state.timeout, state?.timeout ? '等待画布刷新超时' : '画布不可用，请激活原理图图页');
}

function bounds(b: Box): Box {
	check(b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.minX <= b.maxX && b.minY <= b.maxY, '缺少可靠图元几何边界，已停止');
	return b;
}

function rect(x: number, y: number, w: number, h: number): Box {
	return bounds({ minX: x, minY: y, maxX: x + w, maxY: y + h });
}

function expand(b: Box, pad: number): Box {
	return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

function overlap(a: Box, b: Box): boolean {
	return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

function inside(a: Box, b: Box): boolean {
	return a.minX >= b.minX && a.maxX <= b.maxX && a.minY >= b.minY && a.maxY <= b.maxY;
}

function union(list: Box[]): Box {
	return bounds({ minX: Math.min(...list.map(b => b.minX)), minY: Math.min(...list.map(b => b.minY)), maxX: Math.max(...list.map(b => b.maxX)), maxY: Math.max(...list.map(b => b.maxY)) });
}

function point(p: Point): Box {
	return rect(p.x, p.y, 0, 0);
}

function readWires(raw: any[]): Wire[] {
	const result: Wire[] = [];
	for (const wire of raw) {
		const id = idOf(wire.getState_PrimitiveId());
		const net = upper(wire.getState_Net());
		const line = wire.getState_Line();
		check(Array.isArray(line) && line.length, `无法读取导线 ${id}`);
		// 文档层既可返回折线坐标，也可能返回独立线段数组；不能把断开的段首尾相连。
		const paths = !Array.isArray(line[0]) ? [line] : line.every(p => p.length === 2) ? [line.flat()] : line;
		for (const path of paths) {
			check(Array.isArray(path) && path.length >= 4 && path.length % 2 === 0 && path.every(Number.isFinite), `导线 ${id} 坐标不可用`);
			for (let i = 2; i < path.length; i += 2) {
				const [x, y, x2, y2] = path.slice(i - 2, i + 2);
				result.push({ id, net, box: rect(Math.min(x, x2), Math.min(y, y2), Math.abs(x2 - x), Math.abs(y2 - y)) });
			}
		}
	}
	return result;
}

async function inspectPage() {
	const page = await readSchematicPageGeometry();
	// 即使只能使用 A4 默认回退图框，也先按该区域尝试绘制；实际越界/冲突由 drawingReview 报告。
	const current: any[] = await api().sch_PrimitiveComponent.getAll();
	const rectangles: any[] = await api().sch_PrimitiveRectangle.getAll();
	const wires = readWires(await api().sch_PrimitiveWire.getAll());
	const obstacles = new Map<string, Box>();
	const primitives = [...current.filter(c => c.getState_ComponentType() !== 'sheet'), ...rectangles];
	for (const key of ['sch_PrimitiveText', 'sch_PrimitivePolygon', 'sch_PrimitiveCircle', 'sch_PrimitiveArc']) {
		if (api()[key]?.getAll)
			primitives.push(...await api()[key].getAll());
	}
	for (const item of primitives) {
		const id = idOf(item.getState_PrimitiveId());
		obstacles.set(id, bounds(await api().sch_Primitive.getPrimitivesBBox([id])));
	}
	const parts = current.filter(c => c.getState_ComponentType() === 'part');
	const byId = new Map(parts.map(c => [String(c.getState_PrimitiveId()), c]));
	// 当前页的空闲位号与自动归属只认实际画布。getAll('part', true) 可能返回其他图页
	// 已加载的图元；同名节点 id 和位号并不跨页唯一，不能拿别页器件来认领或占号。
	const known = new Map(parts.map(c => [String(c.getState_PrimitiveId()), c]));
	const used = new Set([...known.values()].map(c => upper(c.getState_Designator())));
	const frames = new Set(rectangles.map(r => String(r.getState_PrimitiveId())));
	const netPorts: PageNetPort[] = current.filter(c => c.getState_ComponentType?.() === 'netport').map((port) => {
		const name = upper(port.getState_Name?.() ?? port.getState_Net?.());
		return {
			id: String(port.getState_PrimitiveId?.() ?? ''),
			name,
			net: name,
			x: Number(port.getState_X?.() ?? 0),
			y: Number(port.getState_Y?.() ?? 0),
			rotation: Number(port.getState_Rotation?.() ?? 0),
		};
	});
	const netFlags: PageNetFlag[] = current.filter(c => c.getState_ComponentType?.() === 'netflag').map((flag) => {
		const name = String(flag.getState_Name?.() ?? '');
		return {
			id: String(flag.getState_PrimitiveId?.() ?? ''),
			name,
			net: upper(flag.getState_Net?.() ?? name),
			x: Number(flag.getState_X?.() ?? 0),
			y: Number(flag.getState_Y?.() ?? 0),
			rotation: Number(flag.getState_Rotation?.() ?? 0),
		};
	});
	const allPrimitiveIds = new Set<string>([...obstacles.keys(), ...wires.map(wire => wire.id)]);
	return {
		sheet: bounds(page),
		usable: bounds(page.usable),
		safe: bounds(page.safe ?? page.usable),
		titleBlock: page.titleBlock ? bounds(page.titleBlock) : null,
		obstacles,
		wires,
		byId,
		known,
		used,
		frames,
		netPorts,
		netFlags,
		allPrimitiveIds,
	};
}

type Page = Awaited<ReturnType<typeof inspectPage>>;

async function readPins(ctx: SchematicContext, id: string): Promise<Pin[]> {
	const pins = source(await api().sch_SourcePin.getGeometry({ ...identity(ctx), primitiveId: id }), `查询 ${id} 引脚`);
	check(Array.isArray(pins) && pins.length, `图元 ${id} 没有可用的引脚几何`);
	for (const pin of pins)
		point(pin);
	return pins;
}

function unitName(value: unknown) {
	return String(value ?? '').trim();
}

function pinSignature(pins: Pin[]): string {
	return JSON.stringify(pins.map(pin => String(pin.pinNumber).trim()).sort());
}

/**
 * Some Source versions return all package pads for a single visible unit. Only select
 * unique numbers that the exact library unit actually exposes; never wire the other pads.
 */
function selectUnitPins(actual: Pin[], expected: Pin[]): Pin[] | undefined {
	const wanted = new Set(expected.map(p => String(p.pinNumber).trim()));
	if (!wanted.size || wanted.has('') || wanted.size !== expected.length)
		return undefined;
	const selected = actual.filter(p => wanted.has(String(p.pinNumber).trim()));
	return pinSignature(selected) === pinSignature(expected) ? selected : undefined;
}

/** Source can omit the unit name even when pins are present. Require positive identity from a real readback. */
async function verifyPlacedUnit(ctx: SchematicContext, part: Part): Promise<Pin[]> {
	let mismatch = '';
	for (let attempt = 0; attempt < 2; attempt++) {
		if (attempt) {
			await assertTarget(ctx);
			await consistent();
		}
		const target = { ...identity(ctx), primitiveId: part.primitiveId };
		const detail = source(await api().sch_SourcePrimitiveComponent.get(target), `核对子部件 ${part.id}`);
		const actual = await readPins(ctx, part.primitiveId);
		let names = [unitName(detail.subPartName)].filter(Boolean);
		if (!names.length || attempt) {
			const visible = await api().sch_PrimitiveComponent.getAll('part', false);
			const instance = visible.find((p: any) => String(p.getState_PrimitiveId?.()) === part.primitiveId);
			names = [...names, unitName(instance?.getState_SubPartName?.())].filter(Boolean);
		}
		const actualNumbers = pinSignature(actual);
		const expectedNumbers = pinSignature(part.pins);
		const selected = selectUnitPins(actual, part.pins);
		if (names.length && names.every(name => name === part.subPartName) && selected
			&& selected.every(pin => inside(point(pin), expand(part.box, 1)))) {
			return selected;
		}
		mismatch = `预期子部件 ${part.subPartName}、脚号 ${expectedNumbers}；读回子部件 ${names.join('/') || '未返回'}、脚号 ${actualNumbers}`;
	}
	throw new Error(`${part.designator} ${mismatch}，未继续布线。请保留现有图元并核对绑定`);
}

function normalizeNets(plan: NodeCircuitPlan, shortNames: Map<string, string>): FlowModuleNet[] {
	const names = new Set<string>();
	const pins = new Set<string>();
	return (plan.nets || []).map((raw) => {
		const kind = raw.kind || 'local';
		let name = upper(raw.name);
		check(['power', 'ground', 'return', 'local', 'signal'].includes(kind) && /^[A-Z0-9_+./-]{1,64}$/.test(name), `网络 ${name} 类型或名称非法`);
		if (kind === 'local') {
			check(!name.startsWith('PB_SIG_'), `局部网络 ${name} 不能使用信号接口前缀`);
			// 新局部网用节点短名前缀（MCU_NRST、DAC_VREFIO），既比 PBLOCAL_<hash>_ 短又能跨模块区分；
			// 旧模块里已经写下的 PBLOCAL_ 名称原样保留，避免重绘时断网。
			if (!name.startsWith('PBLOCAL_')) {
				const prefix = shortNames.get(plan.nodeId) || '';
				if (prefix && !name.startsWith(`${prefix}_`) && !name.endsWith(`_${prefix}`))
					name = `${prefix}_${name}`;
				check(name.length <= 64, `局部网络 ${name} 名称过长`);
			}
		}
		else {
			check(!name.startsWith('PBLOCAL_'), `共享网络 ${name} 不能用局部网络前缀`);
		}
		check(!names.has(name) && Array.isArray(raw.pins) && raw.pins.length >= (kind === 'local' ? 2 : 1), `网络 ${name} 重复或端点不足`);
		names.add(name);
		for (const ref of raw.pins) {
			check(typeof ref === 'string' && /^[^.]+\.[A-Z0-9]+$/i.test(ref) && !pins.has(ref), `引脚 ${ref} 格式错误或重复分配`);
			pins.add(ref);
		}
		return { name, kind, pins: [...raw.pins] };
	});
}

// 接口语义由 design-plan 校验；这里只认实际符号中的编号，不用引脚名称、顺序或猜测的脚号。
function checkConnector(node: FlowNode, part: Part, nets: FlowModuleNet[]) {
	const binding = node.binding;
	if (!binding?.pairedNegativeId || part.role !== 'primary')
		return;
	const plus = binding.pinOut?.trim();
	const minus = binding.pinGnd?.trim();
	check(plus && minus && upper(plus) !== upper(minus), `${node.title} 共享连接器需要两个不同的正负引脚编号`);
	const pair = [plus, minus].map((number) => {
		const pins = part.pins.filter(p => String(p.pinNumber ?? '') === number);
		check(pins.length === 1, `${node.title} 共享连接器 ${part.id}.${number} 未对应唯一实际引脚`);
		return pins[0];
	});
	check(pair[0].x !== pair[1].x || pair[0].y !== pair[1].y, `${node.title} 共享连接器正负引脚连接点重合`);
	if (nets.length) {
		const powered = nets.some(n => n.kind === 'power' && n.pins.includes(`${part.id}.${plus}`));
		const grounded = nets.some(n => n.kind === 'ground' && n.name === upper(binding.gndNet) && n.pins.includes(`${part.id}.${minus}`));
		check(powered && grounded, `${node.title} 共享连接器正负脚与电源、回流网络不符`);
	}
}

function checkReturn(node: FlowNode, nets: FlowModuleNet[]) {
	const name = upper(node.binding?.returnNet);
	const returns = nets.filter(n => n.kind === 'return');
	if (!name && !returns.length)
		return;
	check(name && returns.length === 1 && returns[0].name === name && name !== upper(node.binding?.gndNet)
		&& nets.some(n => n.kind === 'ground' && n.name !== name), `${node.title} 独立回流必须使用已声明的 returnNet 且与本地参考地分离`);
}

async function resolve(part: NodeCircuitPlan['parts'][number]): Promise<DeviceSummary> {
	check(/^C\d+$/.test(upper(part.supplierId)), `${part.id} 需要真实供应商 C 编号`);
	const list = await searchDevices(upper(part.supplierId), 30);
	const exact = list.filter(d => upper(d.supplierId) === upper(part.supplierId) && d.name?.trim() && d.libraryUuid);
	check(exact.length <= 1, `${part.supplierId} 对应多个可放置库器件，未写入`);
	const match = exact[0];
	check(match?.libraryUuid, `${part.supplierId} 未找到精确匹配的可放置库器件，未写入`);
	if (match.symbolUuid && match.symbolLibraryUuid)
		return match;
	const { symbol } = await readLibraryDatasheetLinks(match);
	check(symbol?.uuid && symbol.libraryUuid, `${part.name} / ${part.supplierId} 已匹配库器件，但没有可核对的符号关联，未放置`);
	return { ...match, symbolUuid: symbol.uuid, symbolLibraryUuid: symbol.libraryUuid };
}

async function preparePart(node: FlowNode, spec: NodeCircuitPlan['parts'][number], ctx: SchematicContext, page: Page, devices: Map<string, DeviceSummary>, requiredPins: string[], claimedPrimitiveIds: Set<string> = new Set()): Promise<Part> {
	check(spec.subPartName === undefined || (typeof spec.subPartName === 'string' && spec.subPartName.trim() === spec.subPartName && spec.subPartName.length > 0 && spec.subPartName.length <= 64), `${spec.id} 子部件名称无效`);
	check(/^C\d+$/.test(upper(spec.supplierId)), `${spec.id} 需要真实供应商 C 编号`);
	const old = node.binding?.circuit?.moduleParts?.find(p => p.id === spec.id);
	const main = spec.role === 'primary';
	const sameSupplier = (supplier: unknown) => upper(supplier) === upper(spec.supplierId);
	const targetPage = (entry: any) => !entry?.pageUuid || (entry.pageUuid === ctx.pageUuid
		&& (!entry.schematicUuid || entry.schematicUuid === ctx.schematicUuid));
	const explicitBinding = !!(main && node.binding?.circuit);
	// 跨板切换后已清除 circuit，但 binding.primitiveId / coreImports 可能遗留旧 U 位号。
	// 只有仍实际存在于当前页且型号相符的来源才是复用依据；已被用户删除的旧 primitiveId / coreImport 视为历史记录。
	const bindingPrimitiveId = main && node.binding?.primitiveId && page.byId.has(node.binding.primitiveId) ? node.binding.primitiveId : '';
	const bindingRef = Boolean(bindingPrimitiveId && sameSupplier(node.binding?.supplierId)
		&& (explicitBinding || !(node.coreImports || []).some(entry => entry.primitiveId === bindingPrimitiveId && !targetPage(entry))));
	const refs = new Set([
		old?.primitiveId && page.byId.has(old.primitiveId) ? old.primitiveId : '',
		bindingRef ? bindingPrimitiveId : '',
	].filter(Boolean));
	if (!refs.size && !node.binding?.circuit?.moduleParts?.length) {
		const circuit = node.binding?.circuit;
		for (const p of circuit?.selectedDevices || []) {
			const currentUnit = page.byId.get(p.primitiveId)?.getState_SubPartName?.();
			if (page.byId.has(p.primitiveId) && circuit?.primitiveIds.includes(p.primitiveId) && upper(p.supplierId) === upper(spec.supplierId)
				&& (!spec.subPartName || unitName(currentUnit) === spec.subPartName)) {
				refs.add(p.primitiveId);
			}
		}
	}
	if (main && !old && !bindingRef) {
		for (const entry of node.coreImports || []) {
			if (entry.primitiveId && page.byId.has(entry.primitiveId) && targetPage(entry) && upper(entry.supplierId) === upper(spec.supplierId))
				refs.add(entry.primitiveId);
		}
	}
	for (const [id, item] of page.known) {
		const props = item.getState_OtherProperty() || {};
		if ((props.PowerBudgetModuleId === node.id && props.PowerBudgetPartId === spec.id)
			|| (main && (props.PowerBudgetNodeId === node.id || (props.PowerBudgetCoreImportNodeId === node.id && upper(props.PowerBudgetCoreImportSupplier) === upper(spec.supplierId))))) {
			refs.add(id);
		}
	}
	// 兼容旧版/Agent 用通用 modify 放下、尚未带 PowerBudget 归属标记的外围器件：
	// 同供应商、同前缀、当前页且无任何节点归属的唯一候选，可直接认领，避免补绘时重复放置。
	if (!refs.size) {
		const prefix = upper(spec.prefix || '');
		const orphanCandidates = [...page.byId.entries()].filter(([id, item]) => {
			if (claimedPrimitiveIds.has(id))
				return false;
			const props = item.getState_OtherProperty?.() || {};
			if (props.PowerBudgetModuleId || props.PowerBudgetPartId || props.PowerBudgetNodeId || props.PowerBudgetCoreImportNodeId)
				return false;
			const supplier = upper(item.getState_SupplierId?.() || props['Supplier Part'] || props.PowerBudgetSupplierId);
			if (!supplier || supplier !== upper(spec.supplierId))
				return false;
			return !prefix || upper(item.getState_Designator?.()).startsWith(prefix);
		});
		if (orphanCandidates.length === 1)
			refs.add(orphanCandidates[0][0]);
	}
	// Adopt an already placed sibling only when EDA reports the same package
	// designator and explicit multi-part group. Never manufacture that group.
	if (!refs.size && !main && spec.subPartName) {
		const anchorId = node.binding?.primitiveId || node.binding?.circuit?.moduleParts?.find(p => p.role === 'primary')?.primitiveId;
		const anchor = anchorId ? page.byId.get(anchorId) : undefined;
		const anchorUnit = unitName(anchor?.getState_SubPartName?.());
		const props = anchor?.getState_OtherProperty?.() || {};
		const group = unitName(props['Multi-Part Group']);
		const ref = unitName(anchor?.getState_Designator?.());
		const supplier = upper(anchor?.getState_SupplierId?.() || props['Supplier Part'] || props.PowerBudgetSupplierId);
		if (anchorUnit && anchorUnit !== spec.subPartName && supplier === upper(spec.supplierId)) {
			const packageParts = [...page.known.values()].filter(p => unitName(p.getState_Designator?.()) === ref);
			const confirmed = ref && await verifyNativePackage(api(), packageParts);
			for (const [id, item] of page.known) {
				if ((confirmed || group) && ref && id !== anchorId && unitName(item.getState_Designator?.()) === ref
					&& unitName(item.getState_SubPartName?.()) === spec.subPartName
					&& unitName(item.getState_OtherProperty?.()?.['Multi-Part Group']) === group) {
					refs.add(id);
				}
			}
			check(refs.size > 0, `${ref || anchorId} 尚无可验证同封装的 ${spec.subPartName}；请用嘉立创原生放置并核对多部件分组，不会另放一颗`);
		}
	}
	check(refs.size <= 1, `${node.title} / ${spec.id} 对应多个图元，请先核对绑定`);
	const existing = String([...refs][0] || '');
	if (existing) {
		check(page.byId.has(existing), `${node.title} 的 ${spec.id} 不在目标图页，不能重复创建`);
		const detail = source(await api().sch_SourcePrimitiveComponent.get({ ...identity(ctx), primitiveId: existing }), `核对 ${existing}`);
		const primitive = page.byId.get(existing);
		const props = { ...primitive.getState_OtherProperty(), ...detail.properties };
		const instance = primitive.getState_Component?.();
		const symbol = primitive.getState_Symbol?.();
		const model = String(instance?.name || props.DeviceName || props['Manufacturer Part'] || props.PowerBudgetPartName || props.PowerBudgetCoreImportName || spec.name || spec.supplierId).trim();
		const numbers = [primitive.getState_SupplierId?.(), props.PowerBudgetSupplierId, props.PowerBudgetCoreImportSupplier, props['Supplier Part']].map(upper).filter(Boolean);
		const part = { id: spec.id, role: spec.role, name: model, supplierId: upper(spec.supplierId), primitiveId: existing, libraryUuid: instance?.libraryUuid || props.PowerBudgetLibraryUuid || old?.libraryUuid || (main && node.binding?.libraryUuid) || '', symbolUuid: symbol?.uuid || old?.symbolUuid || (main && node.binding?.symbolUuid) || undefined, symbolLibraryUuid: symbol?.libraryUuid || old?.symbolLibraryUuid || (main && node.binding?.symbolLibraryUuid) || undefined };
		check(detail.primitiveId === existing && detail.designator && numbers.length && numbers.every(id => id === part.supplierId)
			&& (!props.PowerBudgetModuleId || props.PowerBudgetModuleId === node.id)
			&& (!props.PowerBudgetNodeId || (main && props.PowerBudgetNodeId === node.id))
			&& (!props.PowerBudgetPartId || props.PowerBudgetPartId === part.id)
			&& (!props.PowerBudgetPartRole || props.PowerBudgetPartRole === part.role), `${node.title} / ${spec.id} 已有器件身份不符，不能覆盖`);
		let pins = await readPins(ctx, existing);
		const reportedSubPartName = unitName(detail.subPartName) || unitName(primitive.getState_SubPartName?.()) || undefined;
		// 嘉立创的单部件符号也会把 SubPartName 报成 "<型号>.1"，但 getGeometry() 无子部件参数时
		// 不会返回 subPartName。只有库几何确实带 subPartName 时才算多单元，不能把单部件的 .1 当多单元严格校验。
		let multiUnit = false;
		let geometryChecked = false;
		if (part.symbolUuid && part.symbolLibraryUuid) {
			try {
				const libraryGeometry = await api().lib_Symbol.getGeometry(part.symbolUuid, part.symbolLibraryUuid);
				multiUnit = Boolean(libraryGeometry?.subPartName);
				geometryChecked = true;
			}
			catch { /* 无法确认单元类型时沿用旧行为。 */ }
		}
		if (!geometryChecked)
			multiUnit = Boolean(spec.subPartName || old?.subPartName);
		const subPartName = multiUnit ? reportedSubPartName : undefined;
		check(!spec.subPartName || spec.subPartName === reportedSubPartName, `${detail.designator} 已有子部件与方案不符，不会替换`);
		check(!old?.subPartName || old.subPartName === reportedSubPartName, `${detail.designator} 原绑定子部件为 ${old?.subPartName}，实际为 ${reportedSubPartName || '未核实'}；请核对后再续绘，不会重放`);
		if (subPartName) {
			const key = upper(spec.supplierId);
			if (!devices.has(key) && !(part.symbolUuid && part.symbolLibraryUuid))
				devices.set(key, await resolve(spec));
			const device = devices.get(key);
			const g = await api().lib_Symbol.getGeometry(part.symbolUuid || device?.symbolUuid, part.symbolLibraryUuid || device?.symbolLibraryUuid, subPartName);
			const filtered = g?.subPartName === subPartName && Array.isArray(g.pins) ? selectUnitPins(pins, g.pins) : undefined;
			check(filtered, `${detail.designator} 无法核实 ${subPartName} 的可见引脚，请保留图元并核对符号`);
			const visiblePins = await primitive.getAllPins?.();
			if (Array.isArray(visiblePins) && visiblePins.length) {
				check(filtered.every(pin => visiblePins.filter(v => String(v.getState_PinNumber?.()).trim() === String(pin.pinNumber).trim()
					&& Math.abs(Number(v.getState_X?.()) - pin.x) < 0.01 && Math.abs(Number(v.getState_Y?.()) - pin.y) < 0.01).length === 1), `${detail.designator} ${subPartName} 的源数据脚位与画布端点不符，未继续布线`);
			}
			check(requiredPins.every(number => filtered.some(p => String(p.pinNumber).trim() === number)), `${detail.designator} ${subPartName} 不含方案的全部引脚；请先用嘉立创原生功能补齐同封装的其他子部件，再分别绑定和补绘`);
			pins = filtered;
		}
		else {
			const missingPins = requiredPins.filter(number => !pins.some(p => String(p.pinNumber).trim() === number));
			check(!missingPins.length, `${detail.designator} 不含方案的全部引脚（缺少 ${missingPins.map(number => `${spec.id}.${number}`).join('、') || '未知'}）；请核对符号实际引脚后再补绘`);
		}
		return { ...part, ...(subPartName ? { subPartName } : {}), designator: detail.designator, anchor: { x: detail.x, y: detail.y }, pins, box: union([page.obstacles.get(existing)!, ...pins.map(point)]) };
	}
	const key = upper(spec.supplierId);
	if (!devices.has(key))
		devices.set(key, await resolve(spec));
	const device = devices.get(key)!;
	const part = { id: spec.id, role: spec.role, name: device.name, supplierId: upper(spec.supplierId), libraryUuid: device.libraryUuid, symbolUuid: device.symbolUuid, symbolLibraryUuid: device.symbolLibraryUuid, primitiveId: '' };
	const getGeometry = (unit?: string) => unit === undefined
		? api().lib_Symbol.getGeometry(device.symbolUuid, device.symbolLibraryUuid)
		: api().lib_Symbol.getGeometry(device.symbolUuid, device.symbolLibraryUuid, unit);
	let g = await getGeometry();
	const hasPins = (geometry: any) => Array.isArray(geometry?.pins) && geometry.pins.length > 0
		&& requiredPins.every(pin => geometry.pins.filter((p: Pin) => String(p.pinNumber) === pin).length === 1);
	let effectiveSubPartName = spec.subPartName;
	if (effectiveSubPartName && !g?.subPartName) {
		// 单部件符号的 "<型号>.1" 只是显示名，getGeometry 不带 subPartName；按单部件处理。
		const { subPartNames } = await readLibraryDatasheetLinks(device);
		if (subPartNames?.length === 1 && subPartNames[0] === effectiveSubPartName)
			effectiveSubPartName = undefined;
	}
	if (effectiveSubPartName || (g?.subPartName && requiredPins.length) || !g) {
		const { subPartNames } = await readLibraryDatasheetLinks(device);
		if (effectiveSubPartName) {
			check(subPartNames?.includes(effectiveSubPartName) || (!subPartNames && g?.subPartName === effectiveSubPartName), `${part.name} 未核实子部件 ${effectiveSubPartName}，未放置`);
			g = await getGeometry(effectiveSubPartName);
			check(g?.subPartName === effectiveSubPartName && hasPins(g), `${part.name} 的子部件 ${effectiveSubPartName} 不包含方案全部引脚`);
		}
		else if (subPartNames?.length) {
			const matches = [];
			for (const unit of subPartNames) {
				if (!requiredPins.length && unit !== subPartNames[0])
					break;
				const candidate = g?.subPartName === unit ? g : await getGeometry(unit);
				const singleUnitAlias = subPartNames.length === 1 && candidate?.pins?.length && !candidate.subPartName;
				check(singleUnitAlias || (candidate?.subPartName === unit && Array.isArray(candidate.pins) && candidate.pins.length), `${part.name} 子部件 ${unit} 的符号几何不可用`);
				if (hasPins(candidate))
					matches.push(candidate);
			}
			check(matches.length === 1, `${part.name} 的引脚无法唯一确定一个子部件（可能跨部件），请按引脚表拆分或指定子部件`);
			g = matches[0];
		}
		else if (g?.subPartName && requiredPins.length) {
			throw new Error(`${part.name} 缺少完整子部件列表，无法自动判定归属；请核对并指定子部件 ${g.subPartName}`);
		}
	}
	check(g && Array.isArray(g.pins) && g.pins.length, `${part.name} 缺少可用的符号几何，未放置`);
	const box = union([bounds(g.fullBBox), ...g.pins.map(point), ...(g.textAnchors || []).map(point)]);
	const prefix = upper(spec.prefix || 'U');
	check(/^[A-Z]{1,6}$/.test(prefix), `${part.id} 位号前缀非法`);
	let i = 1;
	while (page.used.has(`${prefix}${i}`))
		i++;
	const designator = `${prefix}${i}`;
	page.used.add(designator);
	return { ...part, subPartName: g.subPartName || undefined, designator, box, anchor: { x: 0, y: 0 }, pins: g.pins };
}

type Layout = ReturnType<typeof circuitLayout>;

/** 图内找不到独立区域才启用。新模块在纸张右侧逐行扩展；已有主件只能原地扩展。 */
function overflowFrame(page: Page, parts: Part[], blocks: Box[], required: Box | null, previous: Box | undefined, w: number, h: number, locate: Layout['locate']) {
	const { sheet } = page;
	const clear = (box: Box) => !blocks.some(b => overlap(expand(box, 5), b));
	for (const scale of [1, 1.3, 1.7, 2.2, 3, 5, 8, 12]) {
		const width = Math.ceil(w * scale / 10) * 10;
		const height = Math.ceil(h * scale / 10) * 10;
		if (required) {
			const base = previous && inside(required, previous) ? previous : expand(required, pad);
			const lefts = [(required.minX + required.maxX - width) / 2, base.minX, required.minX - pad, required.maxX + pad - width];
			const tops = [(required.minY + required.maxY + height) / 2, base.maxY, required.maxY + pad, required.minY - pad + height];
			for (const x of lefts) {
				for (const top of tops) {
					const box = rect(x, top - height, width, height);
					if (overlap(box, sheet) && !insideSafe(box, page))
						continue;
					if (inside(expand(required, 6), box) && clear(box) && locate(box, [], parts))
						return box;
				}
			}
			continue;
		}
		// 只在障碍物右边界试下一个位置，避免图框外逐格无界搜索。
		let best: Box | undefined;
		const rows = Math.max(1, Math.floor((sheet.maxY - sheet.minY + 40) / (height + 40)));
		for (let row = 0; row < rows; row++) {
			const y = sheet.maxY - height - row * (height + 40);
			let x = Math.ceil((sheet.maxX + 80) / 10) * 10;
			const nearby = blocks.filter(b => b.maxY >= y - 5 && b.minY <= y + height + 5).sort((a, b) => a.minX - b.minX);
			for (const b of nearby) {
				if (b.minX > x + width + 5)
					break;
				if (b.maxX >= x - 5)
					x = Math.ceil((b.maxX + 40) / 10) * 10;
			}
			if (!best || x < best.minX)
				best = rect(x, y, width, height);
		}
		if (best && clear(best) && locate(best, [], parts))
			return best;
	}
}

const FRAME_ROLE_LABELS: Record<string, string> = { positive: '正极', convert: '变换', process: '处理', negative: '负极', ground: '地网络' };
const FRAME_MIN_WIDTH = 220;
const FRAME_MIN_HEIGHT = 140;

/** 以实际器件/固定器件包络为基准定框，不再使用 520×340 固定大框；放不下时再逐级扩大。 */
function compactFrameBase(parts: Part[], required: Box | null): { w: number; h: number } {
	const reqW = required ? required.maxX - required.minX : 0;
	const reqH = required ? required.maxY - required.minY : 0;
	const partW = Math.max(0, ...parts.map(p => p.box.maxX - p.box.minX));
	const partH = Math.max(0, ...parts.map(p => p.box.maxY - p.box.minY));
	const w = Math.max(FRAME_MIN_WIDTH, Math.ceil((Math.max(partW, reqW) + 2 * pad + 40) / 10) * 10);
	const h = Math.max(FRAME_MIN_HEIGHT, Math.ceil((Math.max(partH, reqH) + 2 * pad + 40) / 10) * 10);
	return { w, h };
}

function frameSizeCandidates(baseW: number, baseH: number): Array<{ w: number; h: number }> {
	const out: Array<{ w: number; h: number }> = [];
	const seen = new Set<string>();
	const add = (w: number, h: number) => {
		const size = { w: Math.ceil(w / 10) * 10, h: Math.ceil(h / 10) * 10 };
		const key = `${size.w}x${size.h}`;
		if (w <= 0 || h <= 0 || seen.has(key))
			return;
		seen.add(key);
		out.push(size);
	};
	// 从小框开始；只有 locate 放不下才增大，优先贴近器件包络。
	add(baseW, baseH);
	for (const factor of [1.25, 1.6, 2.1, 2.8, 3.8, 5])
		add(baseW * factor, baseH * factor);
	return out;
}

function frameLabelText(node: FlowNode) {
	const title = String(node.title || node.id || '').trim();
	return `${title} · ${FRAME_ROLE_LABELS[node.role] || '节点'}`;
}

async function ensureFrameLabel(node: FlowNode, target: ReturnType<typeof identity>, frame: Box, previous: FlowCircuitBinding['frameLabels'], page: Page) {
	const text = frameLabelText(node);
	const existing = previous?.find(label => label?.primitiveId && page.obstacles.has(label.primitiveId));
	if (existing) {
		if (existing.text !== text) {
			try {
				await api().sch_PrimitiveText?.modify?.(existing.primitiveId, { content: text });
				return { primitiveId: existing.primitiveId, text };
			}
			catch {
				return { primitiveId: existing.primitiveId, text: existing.text || text };
			}
		}
		return { primitiveId: existing.primitiveId, text: existing.text || text };
	}
	check(api().sch_SourcePrimitiveText?.add, '当前 EDA 版本缺少文本写入接口，未添加节点框标注');
	const placed = source(await api().sch_SourcePrimitiveText.add({ ...target, text, x: frame.minX + 8, y: frame.minY + 26 }), `添加 ${node.title} 框标注`);
	const primitiveId = idOf(placed);
	try {
		await api().sch_PrimitiveText?.modify?.(primitiveId, { textColor: '#000000', fontSize: 16, bold: true });
	}
	catch {
		// 文本已写入；样式修改失败不影响区块标注与节点名。
	}
	return { primitiveId, text };
}

function insideSafe(box: Box, page: Page): boolean {
	const keepout = page.titleBlock;
	// 框底/框边恰好贴在标题栏安全线（如 A4 的 Y=230）是允许的，只有真正压入禁布区才拒绝。
	const hitsTitleBlock = Boolean(keepout && box.minX < keepout.maxX && box.maxX > keepout.minX
		&& box.minY < keepout.maxY - 0.01 && box.maxY > keepout.minY + 0.01);
	return inside(box, page.safe) && !hitsTitleBlock;
}

function layout(node: FlowNode, parts: Part[], page: Page, { locate, preferredSize }: Layout, preview = false, reserve = false): Box {
	const old = node.binding?.circuit;
	const ids = new Set(parts.map(p => p.primitiveId).filter(Boolean));
	for (const label of old?.frameLabels || []) {
		if (label?.primitiveId)
			ids.add(label.primitiveId);
	}
	let saved = old?.frames?.[0];
	if (saved && !page.frames.has(saved.primitiveId))
		saved = undefined; // 框被删除时自动重新定框，不再阻止补绘。
	if (saved)
		ids.add(saved.primitiveId);
	page.obstacles.delete(`reserved:${node.id}`);
	let blocked = [...page.obstacles].filter(([id]) => !ids.has(id)).map(([, b]) => b);
	const wires = page.wires.map(w => w.box);
	const fixed = parts.filter(p => p.primitiveId);
	let frame: Box | undefined;
	if (saved) {
		const box = page.obstacles.get(saved.primitiveId)!;
		if (preview) {
			const fitsFixed = fixed.every(p => inside(p.box, box));
			check(fitsFixed && locate(box, [], parts), `${node.title} 的黑线框内放不下当前核心器件或已放器件；请把黑线框连同核心器件移动到更空旷的空白区域后再继续`);
			frame = box;
		}
		else {
			if (locate(box, [...blocked, ...wires], parts)) {
				frame = box;
			}
			else {
				// 原模块框已经放不下当前器件：把旧框当作障碍物，自动重新寻找或扩展新框。
				blocked = [...blocked, box];
				saved = undefined;
			}
		}
	}
	if (!frame && preview && fixed.length) {
		// 预画框：围绕已放/已认领器件画框，即使是后者的只读器件或附近旧件；冲突会在画框后明确列出，由用户移走。
		const required = union(fixed.map(p => p.box));
		const { w, h } = compactFrameBase(parts, required);
		const preferred = preferredSize(parts);
		const area = page.safe;
		for (const size of frameSizeCandidates(Math.max(w, preferred.w), Math.max(h, preferred.h))) {
			const width = Math.min(area.maxX - area.minX, Math.ceil(size.w / 10) * 10);
			const height = Math.min(area.maxY - area.minY, Math.ceil(size.h / 10) * 10);
			const x = Math.max(area.minX, Math.min(area.maxX - width, (required.minX + required.maxX - width) / 2));
			const y = Math.max(area.minY, Math.min(area.maxY - height, (required.minY + required.maxY - height) / 2));
			const centered = rect(x, y, width, height);
			if (insideSafe(centered, page) && inside(expand(required, 6), centered) && locate(centered, [], parts)) {
				frame = centered;
				break;
			}
		}
		if (!frame)
			frame = overflowFrame(page, parts, [], required, old?.bbox, w, h, locate);
	}
	else if (!frame) {
		const required = fixed.length ? union(fixed.map(p => p.box)) : null;
		const { w, h } = compactFrameBase(parts, required);
		const preferred = preferredSize(parts);
		// cores 阶段只预留虚拟空间、不画框；保留较大的可扩展区域，后续补绘外围时主件不会被贴到边缘。
		const legacyW = Math.max(520, ...parts.map(p => p.box.maxX - p.box.minX + 120), required ? required.maxX - required.minX + 110 : 0);
		const legacyH = Math.max(340, ...parts.map(p => p.box.maxY - p.box.minY + 120), required ? required.maxY - required.minY + 110 : 0);
		const startW = reserve ? Math.max(legacyW, preferred.w) : Math.max(w, preferred.w);
		const startH = reserve ? Math.max(legacyH, preferred.h) : Math.max(h, preferred.h);
		const area = page.safe;
		const clear = (box: Box) => !blocked.some(b => overlap(expand(box, 5), b)) && !wires.some(b => overlap(box, b));
		// 已实际画出的模块框（含用户手动画框/预览框）必须沿用；仅存在于绑定里的虚拟预留框
		// 只在 cores 阶段复用。补绘阶段会按当前器件重排并重算紧凑框，否则沿用 cores 留下的
		// 520×340 虚拟框会让最终模块框仍然偏大。旧虚拟框还须足够容纳本次槽位偏好。
		const savedFrame = Boolean(saved);
		const virtualFrameUsable = reserve && old?.bbox
			&& old.bbox.maxX - old.bbox.minX >= startW - 0.5 && old.bbox.maxY - old.bbox.minY >= startH - 0.5;
		if (required && old?.bbox && (savedFrame || virtualFrameUsable)
			&& inside(expand(required, 6), old.bbox)
			&& (insideSafe(old.bbox, page) || !overlap(old.bbox, page.sheet)) && clear(old.bbox) && locate(old.bbox, [], parts)) {
			frame = old.bbox;
		}
		for (const size of frameSizeCandidates(startW, startH)) {
			if (frame)
				break;
			const width = Math.min(area.maxX - area.minX, Math.ceil(size.w / 10) * 10);
			const height = Math.min(area.maxY - area.minY, Math.ceil(size.h / 10) * 10);
			if (required) {
				const x = Math.max(area.minX, Math.min(area.maxX - width, (required.minX + required.maxX - width) / 2));
				const y = Math.max(area.minY, Math.min(area.maxY - height, (required.minY + required.maxY - height) / 2));
				const centered = rect(x, y, width, height);
				if (insideSafe(centered, page) && inside(expand(required, 6), centered) && clear(centered) && locate(centered, [], parts)) {
					frame = centered;
					break;
				}
			}
			// 无固定器件时，同尺寸的空框只需试排一次；否则换位置可改变可用间隙。
			let noFit = false;
			for (let y = area.maxY - height; y >= area.minY && !frame && !noFit; y -= 20) {
				for (let x = area.minX; x + width <= area.maxX; x += 20) {
					const box = rect(x, y, width, height);
					if (!insideSafe(box, page))
						continue;
					if (required && !inside(expand(required, 6), box))
						continue;
					if (!clear(box))
						continue;
					if (!locate(box, [], parts)) {
						if (required)
							continue;
						noFit = true;
						break;
					}
					frame = box;
					break;
				}
			}
			if (frame)
				break;
		}
		if (!frame)
			frame = overflowFrame(page, parts, [...blocked, ...wires], required, old?.bbox, w, h, locate);
		if (!frame && !preview) {
			// 极拥挤或全部越界时仍先给一个包住现有器件并留内边距的模块框，交给 drawingReview 与人工调整。
			const width = Math.ceil((required ? Math.max(startW, required.maxX - required.minX + 2 * pad) : startW) / 10) * 10;
			const height = Math.ceil((required ? Math.max(startH, required.maxY - required.minY + 2 * pad) : startH) / 10) * 10;
			const x = required ? required.minX - pad : area.minX;
			const y = required ? required.minY - pad : area.maxY - height;
			frame = rect(x, y, width, height);
		}
	}
	check(frame, `${node.title} 无法在保留现有器件位置的情况下安全扩展，请移开附近的器件或走线后重试，未写入`);
	page.obstacles.set(`reserved:${node.id}`, frame);
	for (const p of parts.filter(p => !p.primitiveId)) {
		const { x, y } = p.anchor;
		p.box = rect(p.box.minX + x, p.box.minY + y, p.box.maxX - p.box.minX, p.box.maxY - p.box.minY);
		p.pins = p.pins.map(pin => ({ ...pin, x: pin.x + x, y: pin.y + y }));
	}
	return frame;
}

interface Trace { ref: string; name: string; kind?: string; line: number[][]; existing?: string }

function otherObstacles(job: Job, page: Page): Box[] {
	const own = new Set([
		...job.parts.map(p => p.primitiveId),
		...(job.node.binding?.circuit?.frameLabels || []).map(label => label.primitiveId),
	]);
	const frameId = job.node.binding?.circuit?.frames?.[0]?.primitiveId;
	return [...page.obstacles].filter(([id, box]) => !own.has(id) && id !== frameId && id !== `reserved:${job.node.id}` && overlap(box, job.frame)).map(([, box]) => box);
}

// 每个端点用独立的具名正交引线，局部网也使用独立命名空间。禁止在手工线中段创建 T 接。
function traces(job: Job, page: Page): Trace[] {
	const result: Trace[] = [];
	const used: Box[] = [];
	const blocked = otherObstacles(job, page);
	for (const net of job.nets) {
		for (const ref of net.pins) {
			const [id, num] = ref.split('.');
			const part = job.parts.find(p => p.id === id);
			const matches = part?.pins.filter(p => String(p.pinNumber) === num);
			check(part && matches?.length === 1, `${job.node.title}：${ref} 未对应唯一实际引脚`);
			const pin = matches[0];
			const touch = page.wires.filter(w => overlap(w.box, expand(point(pin), 0.25)));
			const trace: Trace = { ref, name: net.name, kind: net.kind, line: [] };
			if (touch.length) {
				const box = touch[0].box;
				const endpoint = (pin.x === box.minX && pin.y === box.minY) || (pin.x === box.maxX && pin.y === box.maxY);
				check(touch.length === 1 && endpoint && touch[0].net === net.name && job.node.binding?.circuit?.primitiveIds.includes(touch[0].id), `${ref} 已有手工或不同网络接线，未覆盖`);
				trace.existing = touch[0].id;
			}
			else {
				let dx = pin.side === 'left' ? -1 : pin.side === 'right' ? 1 : 0;
				let dy = pin.side === 'top' ? 1 : pin.side === 'bottom' ? -1 : 0;
				if (!dx && !dy) {
					// side 缺失时按引脚相对器件本体的外侧方向推断，不再因方向未知中止绘制。
					const refBox = pin.bodyBBox ? bounds(pin.bodyBBox) : part.box;
					const cx = (refBox.minX + refBox.maxX) / 2;
					const cy = (refBox.minY + refBox.maxY) / 2;
					if (Math.abs(pin.x - cx) >= Math.abs(pin.y - cy))
						dx = pin.x >= cx ? 1 : -1;
					else
						dy = pin.y >= cy ? 1 : -1;
				}
				// 优先选既在模块框内又不碰邻件/引脚/旧线的较长引出线；框内放不下就选最短的无碰撞线，
				// 即使越出模块框/图页也先绘制；若所有长度都被挡住，仍保留最短线，交给 drawingReview 与后续人工处理。
				const candidates = [35, 20, 10, 5].map((length) => {
					const end = { x: pin.x + dx * length, y: pin.y + dy * length };
					const path = expand(union([point(pin), point(end)]), 0.3);
					const clear = !blocked.some(b => overlap(b, path))
						&& !job.parts.some(p => p !== part && overlap(p.box, path))
						&& !part.pins.some(p => p !== pin && overlap(point(p), path))
						&& !page.wires.some(w => overlap(w.box, path))
						&& !used.some(b => overlap(b, path))
						&& !(pin.bodyBBox && overlap(expand(bounds(pin.bodyBBox), -0.5), path));
					const insideFrame = inside(expand(point(end), 0.3), job.frame) && inside(path, job.frame);
					return { end, path, clear, insideFrame };
				});
				const chosen = candidates.find(item => item.clear && item.insideFrame)
					?? [...candidates].reverse().find(item => item.clear)
					?? candidates[candidates.length - 1];
				used.push(chosen.path);
				trace.line = [[pin.x, pin.y], [chosen.end.x, chosen.end.y]];
			}
			result.push(trace);
		}
	}
	return result;
}

async function prepare(graph: FlowGraph, plans: NodeCircuitPlan[], ctx: SchematicContext, phase: 'cores' | 'circuit', page: Page, preview = false, allowIncomplete = false) {
	const jobs: Job[] = [];
	const devices = new Map<string, DeviceSummary>();
	const localNames = new Set<string>();
	const claimedPrimitiveIds = new Set<string>();
	// 当前图页一个器件都没有时，旧绑定指向的器件已被用户删除，按当前空页重建；
	// 但明确绑定到其他工程/图页的 circuit 仍保留，交给下方守卫拒绝，避免误跨页重复放置。
	const workingGraph: FlowGraph = page.byId.size === 0
		? {
				...graph,
				nodes: graph.nodes.map((node) => {
					const oldCircuit = node.binding?.circuit;
					return oldCircuit && !circuitMatchesContext(oldCircuit, ctx) ? node : clearEmptyPageBinding(node);
				}),
			}
		: graph;
	const shortNames = shortNodeNames(workingGraph.nodes);
	for (const node of workingGraph.nodes) {
		const c = node.binding?.circuit;
		if (c?.moduleParts?.length && c.pageUuid === ctx.pageUuid && c.bbox && !c.frames?.length) {
			// 旧 bbox 可能是早期布局留下的坐标，若它已经不能包住当前实际模块器件，
			// 就不能再作为其他模块的禁区，否则会把整页堵死；以当前实际图元位置为准重新布局。
			const ownedIds = c.moduleParts.map(p => p.primitiveId).filter(Boolean) as string[];
			const currentBoxes = ownedIds.map(id => page.obstacles.get(id)).filter(Boolean);
			if (ownedIds.length && currentBoxes.length === ownedIds.length && currentBoxes.every(box => inside(box!, c.bbox!)))
				page.obstacles.set(`reserved:${node.id}`, bounds(c.bbox));
		}
		if (node.binding?.primitiveId)
			claimedPrimitiveIds.add(node.binding.primitiveId);
		for (const id of c?.primitiveIds || [])
			claimedPrimitiveIds.add(id);
		for (const frame of c?.frames || [])
			claimedPrimitiveIds.add(frame.primitiveId);
		for (const label of c?.frameLabels || [])
			claimedPrimitiveIds.add(label.primitiveId);
		for (const entry of node.coreImports || []) {
			if (entry.primitiveId)
				claimedPrimitiveIds.add(entry.primitiveId);
		}
	}
	for (const plan of plans) {
		const node = workingGraph.nodes.find(n => n.id === plan.nodeId);
		check(node && !jobs.some(j => j.node.id === node.id), `节点 ${plan.nodeId} 不存在或重复`);
		check(node.role !== 'negative' && node.role !== 'ground' && !node.binding?.portOnly, `${node.title} 是网络端口，不单独放件`);
		const negative = node.binding?.pairedNegativeId?.trim();
		if (negative) {
			check(node.role === 'positive' && workingGraph.nodes.some(n => n.id === negative && n.role === 'negative')
				&& !workingGraph.nodes.some(n => n !== node && n.binding?.pairedNegativeId?.trim() === negative), `${node.title} 需要唯一配对的负极`);
		}
		const old = node.binding?.circuit;
		check(!old || ((!old.projectId || old.projectId === ctx.projectId) && (!old.schematicUuid || old.schematicUuid === ctx.schematicUuid)
			&& (!old.pageUuid || old.pageUuid === ctx.pageUuid) && (!old.pageName || old.pageName === ctx.pageName)), `${node.title} 绑定在别的工程或图页`);
		if (old?.primitiveIds?.length && !old.moduleParts?.length) {
			const knownParts = new Set(old.selectedDevices?.map(p => p.primitiveId));
			check(!old.frames?.length && ((old.primitiveIds.length === 1 && old.primitiveIds[0] === node.binding?.primitiveId)
				|| old.primitiveIds.every(id => knownParts.has(id) && page.byId.has(id))), `${node.title} 已关联手工电路或存在未识别图元，未覆盖`);
		}
		check(plan.template === undefined || ['auto', 'ldo', 'buck', 'buckboost', 'protection', 'mcu', 'generic'].includes(plan.template), `${node.title} 布局模板无效`);
		check(Array.isArray(plan.parts) && plan.parts.filter(p => p.role === 'primary').length === 1, `${node.title} 要求唯一主件`);
		check(!old?.moduleParts?.some(p => !plan.parts.some(s => s.id === p.id && s.role === p.role && upper(s.supplierId) === upper(p.supplierId))), `${node.title} 不能移除或替换已有模块器件`);
		const parts: Part[] = [];
		for (const spec of plan.parts) {
			check(spec.id && !spec.id.includes('.') && !parts.some(p => p.id === spec.id) && ['primary', 'support'].includes(spec.role), `错误或重复器件 ID ${spec.id}`);
			check(spec.function === undefined || typeof spec.function === 'string', `${spec.id} 功能标注应为字符串`);
			const requiredPins = [...new Set((plan.nets || []).flatMap(net => (net.pins || []).filter(ref => typeof ref === 'string' && ref.startsWith(`${spec.id}.`)).map(ref => ref.slice(spec.id.length + 1))))];
			const p = await preparePart(node, spec, ctx, page, devices, requiredPins, claimedPrimitiveIds);
			check(!p.primitiveId || !workingGraph.nodes.some(other => other.id !== node.id && (other.binding?.primitiveId === p.primitiveId
				|| other.binding?.circuit?.primitiveIds?.includes(p.primitiveId) || other.coreImports?.some(i => i.primitiveId === p.primitiveId))), `图元 ${p.primitiveId} 已属于其他节点`);
			check(!p.primitiveId || ![...jobs.flatMap(j => j.parts), ...parts].some(prev => prev.primitiveId === p.primitiveId), `图元 ${p.primitiveId} 重复绑定`);
			if (p.primitiveId)
				claimedPrimitiveIds.add(p.primitiveId);
			parts.push(p);
		}
		for (const p of parts.filter(p => p.subPartName && !p.primitiveId)) {
			check(!parts.some(other => other !== p && other.subPartName && other.subPartName !== p.subPartName && other.supplierId === p.supplierId), `${p.name} 的不同子部件需要先由嘉立创原生功能放在同一物理封装内；不会为各子部件分别创建独立器件`);
		}
		if (old?.primitiveIds?.length && !old.moduleParts?.length)
			check(old.primitiveIds.every(id => parts.some(p => p.primitiveId === id)), `${node.title} 方案未复用手动绑定的全部器件，未写入`);
		const nets = normalizeNets(plan, shortNames);
		check(preview || phase === 'circuit' ? nets.length > 0 : nets.length === 0, `${node.title} 网络与请求阶段不符`);
		if (!allowIncomplete)
			checkConnector(node, parts.find(p => p.role === 'primary')!, nets);
		if (!allowIncomplete && (preview || phase === 'circuit'))
			checkReturn(node, nets);
		for (const net of nets.filter(n => n.kind === 'local')) {
			check(!localNames.has(net.name) && !page.wires.some(w => w.net === net.name && !old?.primitiveIds.includes(w.id)), `${net.name} 与已有局部网冲突`);
			localNames.add(net.name);
		}
		for (const prev of old?.moduleNets || []) {
			check(prev.pins.every(pin => nets.some(n => n.name === upper(prev.name) && n.pins.includes(pin))), `${node.title} 不能删除或改接已有网络 ${prev.name}`);
		}
		const legacyWiring = Boolean(old?.moduleComplete && old.wiringStyle !== 'netports');
		const usesNetPorts = !legacyWiring && nets.some(net => net.pins.length === 1 && !netFlagTypeFor(net, node));
		if (usesNetPorts)
			check(api().sch_PrimitiveComponent?.createNetPort, '当前 EDA 版本缺少网络端口绘制接口，未写入；请升级嘉立创 EDA 到支持网络端口的版本');
		const sameParts = parts.every(part => old?.moduleParts?.some(saved => saved.id === part.id && saved.role === part.role
			&& upper(saved.supplierId) === upper(part.supplierId) && saved.primitiveId === part.primitiveId && saved.designator === part.designator));
		const reusableComplete = !preview && phase === 'circuit' && old?.moduleComplete === true && old.wiringStyle === 'netports'
			&& sameParts && old.moduleParts?.length === parts.length
			&& JSON.stringify(nets) === JSON.stringify(old.expectedNets)
			&& Boolean(old.primitiveIds?.length) && old.primitiveIds.every(id => page.allPrimitiveIds.has(id));
		if (reusableComplete) {
			const circuit = JSON.parse(JSON.stringify(old)) as FlowCircuitBinding;
			const result: Result = { nodeId: node.id, parts: circuit.moduleParts!, circuit, complete: true };
			jobs.push({ node, parts, nets, frame: bounds(circuit.bbox!), result, legacyWiring, reuseComplete: true });
			continue;
		}
		const placement = circuitLayout(node, plan, { netports: usesNetPorts });
		const frame = layout(node, parts, page, placement, preview, phase === 'cores');
		const savedFrame = old?.frames?.[0];
		const savedBox = savedFrame ? page.obstacles.get(savedFrame.primitiveId) : undefined;
		const reusedSavedFrame = Boolean(savedFrame && savedBox && page.frames.has(savedFrame.primitiveId)
			&& Math.abs(savedBox.minX - frame.minX) < 0.5 && Math.abs(savedBox.maxX - frame.maxX) < 0.5
			&& Math.abs(savedBox.minY - frame.minY) < 0.5 && Math.abs(savedBox.maxY - frame.maxY) < 0.5);
		const priorFrame = reusedSavedFrame ? savedFrame : undefined;
		const references = sanitizeReferences(plan.references);
		const circuit: FlowCircuitBinding = {
			...identity(ctx),
			boardName: ctx.boardName,
			schematicUuid: ctx.schematicUuid,
			pageUuid: ctx.pageUuid,
			primitiveIds: [],
			designators: [],
			count: 0,
			frames: priorFrame ? [{ primitiveId: priorFrame.primitiveId, x: frame.minX, y: frame.maxY, width: frame.maxX - frame.minX, height: frame.maxY - frame.minY }] : [],
			frameLabels: priorFrame && old?.frameLabels ? [...old.frameLabels] : [],
			bbox: { ...frame },
			moduleComplete: false,
			expectedParts: parts.map(({ id, name, supplierId }) => ({ id, name, supplierId })),
			expectedNets: nets,
			layoutTemplate: placement.template,
			...(old?.wiringStyle === 'netports' ? { wiringStyle: 'netports' as const } : {}),
			routing: { direct: 0, stubs: 0, reused: 0 },
			moduleNets: [],
			moduleParts: [],
			capturedAt: new Date().toISOString(),
			...(references.length ? { designReferences: references } : {}),
		};
		const result: Result = { nodeId: node.id, parts: circuit.moduleParts!, circuit, complete: false };
		const job: Job = { node, parts, nets, frame, result, legacyWiring };
		if (!preview)
			traces(job, page);
		jobs.push(job);
	}
	return jobs;
}

function record(result: Result, id: string) {
	const c = result.circuit;
	if (!c.primitiveIds.includes(id))
		c.primitiveIds.push(id);
	c.count = c.primitiveIds.length;
}

function recordNet(circuit: FlowCircuitBinding, trace: Trace) {
	let net = circuit.moduleNets!.find(n => n.name === trace.name);
	if (!net) {
		net = { name: trace.name, kind: trace.kind, pins: [] };
		circuit.moduleNets!.push(net);
	}
	if (!net.pins.includes(trace.ref))
		net.pins.push(trace.ref);
}

function recordPart(result: Result, p: Part) {
	const { id, name, role, primitiveId, designator, supplierId, libraryUuid, symbolUuid, symbolLibraryUuid } = p;
	result.parts.push({ id, name, role, primitiveId, designator, supplierId, libraryUuid, symbolUuid, symbolLibraryUuid, ...(p.subPartName ? { subPartName: p.subPartName } : {}) });
	result.circuit.designators!.push(designator);
	record(result, primitiveId);
}

type NetFlagType = 'Power' | 'Ground' | 'AnalogGround' | 'ProtectGround';

/** 电源/地/回流网络统一用标准符号（T 电源、⏚ 地）而不是只靠导线上的文字网名。 */
function netFlagTypeFor(trace: { name: string; kind?: string }, node: FlowNode): NetFlagType | null {
	const name = upper(trace.name);
	const kind = String(trace.kind || '').toLowerCase();
	// 旧方案常把 VIN_PROT/PGND/AGND/BAT_NEG 这类实际电源/地写成 kind:"signal"；保留名称识别兼容。
	// 但带 DETECT/SENSE/DEBUG/PWM 等信号限定词的名称不应被 GND/VDD 包含关系误判成电源/地符号。
	if (kind === 'signal' && /(?:^|_)(?:DETECT|SENSE|MON|DEBUG|FAULT|OK|PWM|TX|RX|SCL|SDA|MOSI|MISO|SCK|CS)(?:_|$)/.test(name))
		return null;
	const boundPower = [node.binding?.vin, node.binding?.vout].map(upper).filter(Boolean);
	const boundGround = [node.binding?.gndNet, node.binding?.returnNet].map(upper).filter(Boolean);
	const groundLike = kind === 'ground' || kind === 'return' || boundGround.includes(name)
		|| /(?:^|_)(?:GND|AGND|PGND|DGND|CHASSIS|EARTH|PE|VSS|0V)(?:_|$)/.test(name)
		|| /(?:^|_)(?:NEG|RETURN)(?:_|$)/.test(name)
		|| /(?:GND|GROUND)$/.test(name);
	if (groundLike) {
		if (/AGND|ANALOG/.test(name))
			return 'AnalogGround';
		if (/PGND|POWER[_ -]?GND|PROTECT[_ -]?GND/.test(name))
			return 'ProtectGround';
		return 'Ground';
	}
	const powerLike = kind === 'power' || boundPower.includes(name)
		|| /^(?:VIN|VOUT|VBAT|VBUS|VCC|VDD|AVDD|DVDD|VREF|PWR|POWER)(?:_PROT|_IN|_OUT)?$/.test(name)
		|| /^\d+V\d*$/.test(name)
		|| /(?:_VCC|_VDD|_VIN|_VOUT|_VBAT|_PWR)$/.test(name);
	return powerLike ? 'Power' : null;
}

function netFlagRotation(type: NetFlagType, line: number[][]): number {
	const dy = (line[1]?.[1] ?? 0) - (line[0]?.[1] ?? 0);
	if (type === 'Power')
		return dy < 0 ? 180 : 0;
	return dy > 0 ? 180 : 0;
}

type TraceSide = 'left' | 'right' | 'top' | 'bottom';
interface FlagCluster { type: NetFlagType; side: TraceSide; partId: string; primary: boolean; traces: Trace[] }

function traceSide(trace: Trace, part?: Part): TraceSide {
	const [x, y] = trace.line[0] || [];
	const [ex, ey] = trace.line[1] || [];
	const dx = (ex ?? x ?? 0) - (x ?? 0);
	const dy = (ey ?? y ?? 0) - (y ?? 0);
	if (Math.abs(dx) >= Math.abs(dy) && dx !== 0)
		return dx < 0 ? 'left' : 'right';
	if (dy !== 0)
		return dy > 0 ? 'top' : 'bottom';
	if (part) {
		const cx = (part.box.minX + part.box.maxX) / 2;
		const cy = (part.box.minY + part.box.maxY) / 2;
		if (Math.abs((x ?? 0) - cx) >= Math.abs((y ?? 0) - cy))
			return (x ?? 0) >= cx ? 'right' : 'left';
		return (y ?? 0) >= cy ? 'top' : 'bottom';
	}
	return 'left';
}

/**
 * 同网络同侧的电源/地引脚按器件分组：主芯片左右各共轨；外围件按邻近关系成组（如一排去耦电容）。
 * 单个引脚保持独立引线，避免把工具或未连接器件强行串成长轨。
 */
function groupFlagTraces(job: Job, items: Array<{ trace: Trace; type: NetFlagType }>): FlagCluster[] {
	const parts = new Map(job.parts.map(part => [part.id, part]));
	const clusters: FlagCluster[] = [];
	for (const item of items) {
		const ref = String(item.trace.ref || '');
		const partId = ref.split('.')[0];
		const part = parts.get(partId);
		if (!part)
			continue;
		const side = traceSide(item.trace, part);
		const primary = part.role === 'primary';
		const [x, y] = item.trace.line[0] || [];
		const target = clusters.find(cluster => cluster.primary === primary && cluster.partId === (primary ? partId : cluster.partId)
			&& cluster.type === item.type && cluster.side === side
			&& (primary
				? cluster.traces[0]?.name === item.trace.name
				: cluster.traces[0]?.name === item.trace.name && cluster.traces.some((trace) => {
					const [px, py] = trace.line[0] || [];
					return Math.hypot((px ?? 0) - (x ?? 0), (py ?? 0) - (y ?? 0)) <= 150;
				})));
		if (!target) {
			clusters.push({ type: item.type, side, partId, primary, traces: [item.trace] });
			continue;
		}
		target.traces.push(item.trace);
	}
	return clusters;
}

function groundLabelPoint(x: number, y: number, rotation: number) {
	return { x: x + 12, y: rotation === 180 ? y + 12 : y - 10 };
}

function circuitMatchesContext(circuit: FlowCircuitBinding, ctx: SchematicContext): boolean {
	return (!circuit.projectId || circuit.projectId === ctx.projectId)
		&& (!circuit.schematicUuid || circuit.schematicUuid === ctx.schematicUuid)
		&& (!circuit.pageUuid || circuit.pageUuid === ctx.pageUuid)
		&& (!circuit.pageName || circuit.pageName === ctx.pageName);
}

/**
 * 当前空图页上看不到任何旧器件时，绑定里的 primitiveId/circuit/coreImports 都只是历史记录。
 * 清掉图元身份信息再重建，但保留 pairedNegativeId、gndNet、vin/vout、coreSelections 等流程与选型元数据。
 */
function clearEmptyPageBinding(node: FlowNode): FlowNode {
	if (!node.binding)
		return node.coreImports?.length ? { ...node, coreImports: [] } : node;
	const binding = { ...node.binding };
	delete binding.circuit;
	delete binding.primitiveId;
	delete binding.designator;
	delete binding.libraryUuid;
	delete binding.symbolUuid;
	delete binding.symbolLibraryUuid;
	return { ...node, binding, coreImports: [] };
}

interface PlannedWire {
	net: string;
	line: number[][];
}

/** 把已存在导线的包围盒还原为水平/竖直线段；斜线不参与本次轨道避让。 */
function plannedWireFromBox(box: Box, net: string): PlannedWire | null {
	const horizontal = Math.abs(box.maxY - box.minY) <= 0.05;
	const vertical = Math.abs(box.maxX - box.minX) <= 0.05;
	if (!horizontal && !vertical)
		return null;
	return { net: upper(net), line: [[box.minX, box.minY], [box.maxX, box.maxY]] };
}

function pointOnPlannedWire(x: number, y: number, wire: PlannedWire): boolean {
	const [[x1, y1], [x2, y2]] = wire.line;
	const eps = 0.05;
	if (Math.abs(y1 - y2) <= eps)
		return Math.abs(y - y1) <= eps && x >= Math.min(x1, x2) - eps && x <= Math.max(x1, x2) + eps;
	if (Math.abs(x1 - x2) <= eps)
		return Math.abs(x - x1) <= eps && y >= Math.min(y1, y2) - eps && y <= Math.max(y1, y2) + eps;
	return false;
}

/** 不同网络的导线若共线重叠或任一端点落在另一段上（T 接），Source API 会静默并网，必须避开。 */
function plannedWiresConflict(a: PlannedWire, b: PlannedWire): boolean {
	if (a.net && a.net === b.net)
		return false;
	const eps = 0.05;
	const [[ax1, ay1], [ax2, ay2]] = a.line;
	const [[bx1, by1], [bx2, by2]] = b.line;
	const aHorizontal = Math.abs(ay1 - ay2) <= eps;
	const bHorizontal = Math.abs(by1 - by2) <= eps;
	const aVertical = Math.abs(ax1 - ax2) <= eps;
	const bVertical = Math.abs(bx1 - bx2) <= eps;
	if (aHorizontal && bHorizontal) {
		if (Math.abs(ay1 - by1) > eps)
			return false;
		return Math.min(Math.max(ax1, ax2), Math.max(bx1, bx2)) - Math.max(Math.min(ax1, ax2), Math.min(bx1, bx2)) >= -eps;
	}
	if (aVertical && bVertical) {
		if (Math.abs(ax1 - bx1) > eps)
			return false;
		return Math.min(Math.max(ay1, ay2), Math.max(by1, by2)) - Math.max(Math.min(ay1, ay2), Math.min(by1, by2)) >= -eps;
	}
	// 垂直交叉只允许两段都在交点内部（中段十字交叉不并网）；端点落在另一段上会形成 T 接，必须拒绝。
	const horizontal = aHorizontal ? a : b;
	const vertical = aHorizontal ? b : a;
	if (!horizontal || Math.abs(horizontal.line[0][1] - horizontal.line[1][1]) > eps
		|| Math.abs(vertical.line[0][0] - vertical.line[1][0]) > eps) {
		return false;
	}
	const h = horizontal.line;
	const v = vertical.line;
	const x = v[0][0];
	const y = h[0][1];
	const hMin = Math.min(h[0][0], h[1][0]);
	const hMax = Math.max(h[0][0], h[1][0]);
	const vMin = Math.min(v[0][1], v[1][1]);
	const vMax = Math.max(v[0][1], v[1][1]);
	if (x < hMin - eps || x > hMax + eps || y < vMin - eps || y > vMax + eps)
		return false;
	return Math.abs(x - hMin) <= eps || Math.abs(x - hMax) <= eps || Math.abs(y - vMin) <= eps || Math.abs(y - vMax) <= eps;
}

async function draw(job: Job, ctx: SchematicContext, page: Page, phase: 'cores' | 'circuit', trackedWireIds: Set<string>) {
	const { node, result, parts, frame } = job;
	const { circuit } = result;
	const target = identity(ctx);
	if (job.reuseComplete && node.binding?.circuit) {
		const saved = JSON.parse(JSON.stringify(node.binding.circuit)) as FlowCircuitBinding;
		result.parts = saved.moduleParts || [];
		result.circuit = saved;
		result.complete = true;
		return;
	}
	const legacyWiring = job.legacyWiring === true;
	// 记录本模块涉及的旧导线与本轮新增导线，绘制后按真实存活 ID 清理；应对 Source API 把 T 接/分支合并成同一线组后旧 ID 消失。
	const initialWireIds = new Set(page.wires.map(wire => wire.id));
	for (const id of node.binding?.circuit?.primitiveIds || []) {
		if (initialWireIds.has(id))
			trackedWireIds.add(id);
	}
	const wireNetById = new Map<string, string>();
	for (const wire of page.wires)
		wireNetById.set(wire.id, upper(wire.net));
	const registerWire = (wire: any, net: string, what: string): string => {
		const id = idOf(wire);
		const targetNet = upper(net);
		const actualNet = upper(wire?.getState_Net?.() ?? wire?.net ?? '');
		const priorNet = wireNetById.get(id);
		if (priorNet && priorNet !== targetNet)
			throw new Error(`${what}：新增导线 ${targetNet} 被并入既有 ${priorNet} 网络，已停止后续写入；请核对图页`);
		if (actualNet && actualNet !== targetNet)
			throw new Error(`${what}：实际网络名 ${actualNet} 与方案 ${targetNet} 不一致`);
		wireNetById.set(id, targetNet);
		trackedWireIds.add(id);
		return id;
	};
	// 非短路重跑（如网络顺序变化、旧绑定缺少 expectedNets、方案新增引脚）时，旧样式下已存在的
	// 网络端口/电源地符号/地网文字/导线不会再触发新建；保留仍存在的旧图元引用，避免绑定丢失它们。
	for (const id of node.binding?.circuit?.primitiveIds || []) {
		if (page.allPrimitiveIds.has(id))
			record(result, id);
	}
	for (const p of parts.filter(p => p.primitiveId))
		recordPart(result, p);
	for (const frame of circuit.frames || [])
		record(result, frame.primitiveId);
	if (phase === 'circuit') {
		const label = await ensureFrameLabel(node, target, frame, circuit.frameLabels, page);
		circuit.frameLabels = [label];
		record(result, label.primitiveId);
	}
	for (const t of traces(job, page)) {
		if (t.existing) {
			record(result, t.existing);
			trackedWireIds.add(t.existing);
			recordNet(circuit, t);
			circuit.routing!.reused++;
		}
	}
	for (const p of parts.filter(p => !p.primitiveId).sort((a, b) => Number(b.role === 'primary') - Number(a.role === 'primary'))) {
		const properties = {
			PowerBudgetModuleId: node.id,
			PowerBudgetPartId: p.id,
			PowerBudgetPartRole: p.role,
			PowerBudgetSupplierId: p.supplierId,
			PowerBudgetPartName: p.name,
			PowerBudgetLibraryUuid: p.libraryUuid,
			...(p.role === 'primary' ? { PowerBudgetNodeId: node.id, PowerBudgetRole: node.role, PowerBudgetTitle: node.title } : {}),
		};
		const placed = source(await api().sch_SourcePrimitiveComponent.add({ ...target, ...p.anchor, name: p.name, libraryUuid: p.libraryUuid, designator: p.designator, properties, ...(p.subPartName ? { subPartName: p.subPartName } : {}) }), `放置 ${p.id}`);
		p.primitiveId = idOf(placed);
		p.designator = String(placed.designator || '');
		recordPart(result, p);
		check(p.designator && !p.designator.includes('?'), `${p.id} 未获得确定位号`);
		p.pins = p.subPartName ? await verifyPlacedUnit(ctx, p) : await readPins(ctx, p.primitiveId);
		checkConnector(node, p, job.nets);
		// 库/画布几何可能让个别实际引脚略超出预期符号外框；不再中止，后续按真实引脚坐标绘制并由 drawingReview 报告。
	}
	// 读回真实引脚几何后计算引出线；受阻/越界不再中止，优先避让、缩短并先绘制，由 drawingReview 报告。
	const stubs = traces(job, page);
	const flagItems: Array<{ trace: Trace; type: NetFlagType }> = [];
	const netPortTraces: Trace[] = [];
	const wireTraces: Trace[] = [];
	const netPinCount = new Map(job.nets.map(net => [net.name, net.pins.length]));
	for (const trace of stubs) {
		if (!trace.existing) {
			const type = netFlagTypeFor(trace, node);
			if (type) {
				flagItems.push({ trace, type });
				continue;
			}
			if (!legacyWiring && (netPinCount.get(trace.name) || 0) === 1) {
				netPortTraces.push(trace);
				continue;
			}
		}
		wireTraces.push(trace);
	}
	const lines = routeCircuit({
		traces: wireTraces,
		bounds: frame,
		bodies: [...otherObstacles(job, page), ...parts.map(p => p.box)],
		wires: page.wires.map(w => w.box).filter(b => overlap(b, frame)),
		pins: parts.flatMap(p => p.pins),
	});
	const pending = new Map(wireTraces.filter(t => !t.existing).map(t => [t.ref, t]));
	for (const line of lines) {
		for (const ref of line.refs) {
			const trace = pending.get(ref);
			check(trace?.name === line.name && pending.delete(ref), `布线端点重复或网络不符：${ref}`);
		}
	}
	check(!pending.size, '布线遗漏端点，已停止写入');
	const width = frame.maxX - frame.minX;
	const height = frame.maxY - frame.minY;
	if (phase === 'circuit' && !circuit.frames?.length) {
		const primitiveId = idOf(source(await api().sch_SourcePrimitiveRectangle.add({ ...target, x: frame.minX, y: frame.minY, width, height }), `划定 ${node.title} 区域`));
		circuit.frames = [{ primitiveId, x: frame.minX, y: frame.maxY, width, height }];
		record(result, primitiveId);
	}
	for (const line of lines) {
		// 按路由器给定的主干、分支顺序逐条提交，图元 ID 以每次实际返回为准。
		const label = line.refs.join(' / ');
		const wire = source(await api().sch_SourcePrimitiveWire.add({ ...target, line: line.line, net: line.name }), `连接 ${label}`);
		record(result, registerWire(wire, line.name, `连接 ${label}`));
		for (const ref of line.refs)
			recordNet(circuit, { ...line, ref });
		circuit.routing![line.direct ? 'direct' : 'stubs']++;
	}
	const addNetWire = async (line: number[][], net: string, what: string) => {
		const wire = source(await api().sch_SourcePrimitiveWire.add({ ...target, line, net }), `连接 ${what}`);
		record(result, registerWire(wire, net, `连接 ${what}`));
	};
	const placeFlag = async (type: NetFlagType, net: string, x: number, y: number, rotation: number) => {
		const flag = source(await api().sch_SourcePrimitiveComponent.addNetFlag({ ...target, type, net, x, y, rotation }), `放置 ${net} 网络符号`);
		record(result, idOf(flag));
		if (type !== 'Power') {
			const label = groundLabelPoint(x, y, rotation);
			const textResult = source(await api().sch_SourcePrimitiveText.add({ ...target, text: net, x: label.x, y: label.y }), `标注 ${net} 地网络`);
			record(result, idOf(textResult));
		}
	};
	const drawSingleFlag = async (item: { trace: Trace; type: NetFlagType }) => {
		const { trace, type } = item;
		const end = trace.line[1];
		await addNetWire(trace.line, trace.name, trace.ref);
		await placeFlag(type, trace.name, end[0], end[1], netFlagRotation(type, trace.line));
		recordNet(circuit, trace);
		circuit.routing!.stubs++;
	};
	const planFlagCluster = (cluster: FlagCluster, lane: number) => {
		const pins = cluster.traces.map(trace => trace.line[0]);
		const xs = pins.map(pin => pin[0]);
		const ys = pins.map(pin => pin[1]);
		const minX = Math.min(...xs);
		const maxX = Math.max(...xs);
		const minY = Math.min(...ys);
		const maxY = Math.max(...ys);
		const extension = 15;
		const isPower = cluster.type === 'Power';
		const name = cluster.traces[0].name;
		const segments: Array<{ line: number[][]; net: string; what: string }> = [];
		// 上/下边引脚：先竖直到各自车道，再横向共轨；避免同排不同网络的 stub 共线重叠。
		if (cluster.side === 'top' || cluster.side === 'bottom') {
			const outward = cluster.side === 'top' ? 1 : -1;
			const trunkY = outward > 0 ? maxY + lane : minY - lane;
			for (const trace of cluster.traces) {
				const [x, y] = trace.line[0];
				segments.push({ line: [[x, y], [x, trunkY]], net: name, what: trace.ref });
			}
			if (maxX - minX > 0.05)
				segments.push({ line: [[minX, trunkY], [maxX, trunkY]], net: name, what: name });
			const flagX = isPower ? maxX : minX;
			const rotation = netFlagRotation(cluster.type, [[flagX, outward > 0 ? maxY : minY], [flagX, trunkY]]);
			return { segments, flag: { x: flagX, y: trunkY, rotation } };
		}
		// 侧边横向铺开的电容排用上下横轨；芯片左右成列引脚用竖轨。
		const horizontal = (cluster.side === 'left' || cluster.side === 'right') && maxX - minX > Math.max(20, maxY - minY);
		if (horizontal) {
			const trunkY = isPower ? maxY + lane : minY - lane;
			for (const trace of cluster.traces)
				segments.push({ line: [[trace.line[0][0], trace.line[0][1]], [trace.line[0][0], trunkY]], net: name, what: trace.ref });
			if (maxX - minX > 0.05)
				segments.push({ line: [[minX, trunkY], [maxX, trunkY]], net: name, what: name });
			return { segments, flag: { x: isPower ? maxX : minX, y: trunkY, rotation: 0 } };
		}
		const trunkX = cluster.side === 'left' ? minX - lane : maxX + lane;
		for (const trace of cluster.traces)
			segments.push({ line: [[trace.line[0][0], trace.line[0][1]], [trunkX, trace.line[0][1]]], net: name, what: trace.ref });
		const yBottom = isPower ? minY : minY - extension;
		const yTop = isPower ? maxY + extension : maxY;
		segments.push({ line: [[trunkX, yBottom], [trunkX, yTop]], net: name, what: name });
		return { segments, flag: { x: trunkX, y: isPower ? yTop : yBottom, rotation: 0 } };
	};
	const drawFlagCluster = async (cluster: FlagCluster, lane: number) => {
		const plan = planFlagCluster(cluster, lane);
		for (const segment of plan.segments)
			await addNetWire(segment.line, segment.net, segment.what);
		await placeFlag(cluster.type, cluster.traces[0].name, plan.flag.x, plan.flag.y, plan.flag.rotation);
		for (const trace of cluster.traces) {
			recordNet(circuit, trace);
			circuit.routing!.stubs++;
		}
	};
	if (legacyWiring) {
		// 旧模块沿用逐引脚短引线，避免在旧图上重复堆叠网络端口或改变已验收布局。
		for (const item of flagItems) {
			const { trace, type } = item;
			const end = trace.line[1];
			const stub = source(await api().sch_SourcePrimitiveWire.add({ ...target, line: trace.line }), `连接 ${trace.ref}`);
			record(result, registerWire(stub, trace.name, `连接 ${trace.ref}`));
			const flag = source(await api().sch_SourcePrimitiveComponent.addNetFlag({
				...target,
				type,
				net: trace.name,
				x: end[0],
				y: end[1],
				rotation: netFlagRotation(type, trace.line),
			}), `放置 ${trace.name} 网络符号`);
			record(result, idOf(flag));
			recordNet(circuit, trace);
			circuit.routing!.stubs++;
		}
	}
	else {
		const flagClusters = groupFlagTraces(job, flagItems);
		const existingWires = page.wires.map(wire => plannedWireFromBox(wire.box, wire.net)).filter((wire): wire is PlannedWire => Boolean(wire));
		const existingFlagPoints = [
			...page.netFlags.map(flag => ({ net: upper(flag.net || flag.name), x: flag.x, y: flag.y })),
			...page.netPorts.map(port => ({ net: upper(port.net || port.name), x: port.x, y: port.y })),
		];
		const plannedWires: PlannedWire[] = [];
		const plannedFlagPoints: Array<{ net: string; x: number; y: number }> = [];
		// 每侧最多 4 条共轨车道（距引脚 15/20/25/30），保证轨道位于网络端口短线（35）以内。
		// 极端情况下同侧超过 4 组共轨网络时，多出的组退化为逐引脚短引线，避免车道重叠或压到端口。
		const lanesBySide = new Map<TraceSide, FlagCluster[]>();
		for (const cluster of flagClusters) {
			if (cluster.traces.length <= 1)
				continue;
			const list = lanesBySide.get(cluster.side) || [];
			list.push(cluster);
			lanesBySide.set(cluster.side, list);
		}
		const laneOf = new Map<FlagCluster, number>();
		for (const list of lanesBySide.values()) {
			list.sort((a, b) => {
				const typeOrder = Number(a.type === 'Power') - Number(b.type === 'Power');
				return typeOrder || String(a.traces[0]?.name || '').localeCompare(String(b.traces[0]?.name || '')) || a.traces[0].ref.localeCompare(b.traces[0].ref);
			});
			for (const cluster of list) {
				const name = upper(cluster.traces[0].name);
				for (const lane of [15, 20, 25, 30]) {
					const plan = planFlagCluster(cluster, lane);
					const candidateWires = plan.segments.map(segment => ({ net: upper(segment.net), line: segment.line }));
					const flagPoint = { net: name, x: plan.flag.x, y: plan.flag.y };
					// 新轨不得与既有/本轮其它网络的导线重叠或 T 接，也不得落在其它网络的网络符号/端口锚点上。
					const flagBlocked = existingWires.some(wire => wire.net !== name && pointOnPlannedWire(flagPoint.x, flagPoint.y, wire))
						|| plannedWires.some(wire => wire.net !== name && pointOnPlannedWire(flagPoint.x, flagPoint.y, wire))
						|| [...existingFlagPoints, ...plannedFlagPoints].some(point => point.net !== name
							&& Math.abs(point.x - flagPoint.x) <= 0.05 && Math.abs(point.y - flagPoint.y) <= 0.05);
					const wireBlocked = candidateWires.some(segment =>
						existingWires.some(wire => plannedWiresConflict(segment, wire))
						|| plannedWires.some(wire => plannedWiresConflict(segment, wire))
						|| [...existingFlagPoints, ...plannedFlagPoints].some(point => point.net !== name && pointOnPlannedWire(point.x, point.y, segment)));
					if (flagBlocked || wireBlocked)
						continue;
					laneOf.set(cluster, lane);
					plannedWires.push(...candidateWires);
					plannedFlagPoints.push(flagPoint);
					break;
				}
			}
		}
		for (const cluster of flagClusters) {
			const lane = laneOf.get(cluster);
			if (cluster.traces.length === 1) {
				await drawSingleFlag({ trace: cluster.traces[0], type: cluster.type });
			}
			else if (lane !== undefined) {
				await drawFlagCluster(cluster, lane);
			}
			else {
				for (const trace of cluster.traces)
					await drawSingleFlag({ trace, type: cluster.type });
			}
		}
		for (const trace of netPortTraces) {
			const end = trace.line[1];
			const [x, y] = trace.line[0];
			const dx = end[0] - x;
			const dy = end[1] - y;
			// 实测（EDA 4.1.140 getPrimitivesBBox）：rot0 本体在锚点左侧、180 在右侧，90 在上方、270 在下方。
			const rotation = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 180 : 0) : (dy > 0 ? 90 : 270);
			await addNetWire(trace.line, trace.name, trace.ref);
			const port = await api().sch_PrimitiveComponent.createNetPort('IN', trace.name, end[0], end[1], rotation, false);
			const portId = String(port?.getState_PrimitiveId?.() ?? port?.primitiveId ?? '');
			check(portId, `放置 ${trace.name} 网络端口未返回图元 ID，请核对图页`);
			const actual = String(port?.getState_Name?.() ?? trace.name);
			check(upper(actual) === trace.name, `${trace.name} 网络端口实际名称不符`);
			record(result, portId);
			recordNet(circuit, trace);
			circuit.routing!.stubs++;
		}
		if (flagItems.length || netPortTraces.length)
			circuit.wiringStyle = 'netports';
	}
	circuit.drawingReview = reviewDrawing({ frame, sheet: page.sheet, parts, nets: job.nets, lines, reused: circuit.routing!.reused });
	result.complete = true;
	circuit.moduleComplete = phase === 'circuit';
}

let running = false;

/** 所有模块共用一次预检。写入阶段绝不删除或移动已有图元；失败时返回精确到端点的成功清单。 */
export async function applyNodeCircuits(graph: FlowGraph, modules: NodeCircuitPlan[], context: SchematicContext, phase: 'cores' | 'circuit', options: { allowIncomplete?: boolean } = {}) {
	check(!running, '已有节点电路正在写入');
	check(modules?.length && (phase === 'cores' || phase === 'circuit'), '空方案或无效阶段');
	running = true;
	try {
		const E = api();
		check(E.sch_SourcePrimitiveComponent?.add && E.sch_SourcePin?.getGeometry && E.sch_SourceDocument?.waitForPersistReady
			&& E.sch_Document?.waitForAllDocsConsistent && (phase === 'cores' || (E.sch_SourcePrimitiveWire?.add
				&& E.sch_SourcePrimitiveRectangle?.add && E.sch_SourcePrimitiveText?.add
				&& E.sch_SourcePrimitiveComponent?.addNetFlag)), '当前 EDA 版本缺少节点绘图或同步接口，未写入');
		await assertTarget(context);
		await consistent();
		const page = await inspectPage();
		const jobs = await prepare(graph, modules, context, phase, page, false, options.allowIncomplete === true);
		await assertTarget(context);
		const warnings: string[] = [];
		const results: Result[] = [];
		const trackedWireIdsByNode = new Map<string, Set<string>>();
		for (const job of jobs) {
			const trackedWireIds = new Set<string>();
			trackedWireIdsByNode.set(job.node.id, trackedWireIds);
			try {
				await draw(job, context, page, phase, trackedWireIds);
				results.push(job.result);
			}
			catch (err) {
				if (job.result.parts.length) {
					job.result.circuit.drawingReview = unknownDrawingReview('写入未完成，请先核对图页后再补绘。');
					results.push(job.result);
				}
				warnings.push(`${job.node.title} 未完成，已停止后续模块：${text(err)}。已写入的图元保留，请核对。`);
				break;
			}
			finally {
				if (job.result.parts.length && !inside(job.frame, page.sheet)) {
					const center = `${Math.round((job.frame.minX + job.frame.maxX) / 2)}, ${Math.round((job.frame.minY + job.frame.maxY) / 2)}`;
					warnings.push(`${job.node.title}：使用图框外区域（中心 ${center}），双击流程图节点定位。打印或导出前请调整图框或移回图内。`);
				}
			}
		}
		const barriers = await Promise.allSettled([
			(async () => {
				const response = await E.sch_SourceDocument.waitForPersistReady({ projectId: context.projectId, timeoutMs: 120000 });
				check(response?.ok === true || response?.notApplicable === true, `落盘失败：${response?.error?.message || response?.error?.code || '未知状态'}`);
			})(),
			consistent().then(() => assertTarget(context)),
		]);
		let synced = true;
		for (const barrier of barriers) {
			if (barrier.status === 'fulfilled')
				continue;
			synced = false;
			warnings.push(`写入后未能确认同步：${text(barrier.reason)}，请核对图页后再继续`);
			for (const r of results) {
				r.complete = r.circuit.moduleComplete = false;
				r.circuit.drawingReview = unknownDrawingReview('写入后未确认同步，请核对实际图页。');
			}
		}
		// Source API 会把相邻/T 接导线合并成一个线组并删除旧组 ID。必须等画布与落盘同步后再回读存活导线，
		// 清理绑定中已消失的旧 stub/trunk ID；否则首次幂等重跑、PDF 定位与审计计数会引用不存在的图元。
		if (synced && results.length && typeof E.sch_PrimitiveWire?.getAll === 'function') {
			try {
				const liveWires = new Set((await E.sch_PrimitiveWire.getAll()).map((wire: any) => String(wire.getState_PrimitiveId?.() ?? wire.primitiveId ?? '')));
				if (liveWires.size) {
					for (const result of results) {
						const tracked = trackedWireIdsByNode.get(result.nodeId);
						if (!tracked?.size)
							continue;
						const stale = new Set([...tracked].filter(id => !liveWires.has(id)));
						if (!stale.size)
							continue;
						result.circuit.primitiveIds = result.circuit.primitiveIds.filter(id => !stale.has(id));
						result.circuit.count = result.circuit.primitiveIds.length;
					}
				}
			}
			catch (error) {
				warnings.push(`写入后未能回读存活导线，绑定暂保留 Source 返回的导线 ID：${text(error)}`);
			}
		}
		return { modules: results, warnings };
	}
	finally {
		running = false;
	}
}
export interface FramePreviewConflict {
	primitiveId: string;
	designator: string;
	name: string;
}

export interface FramePreviewModule {
	nodeId: string;
	title: string;
	frame: { primitiveId: string; x: number; y: number; width: number; height: number };
	bbox: Box;
	conflicts: FramePreviewConflict[];
	wireCount: number;
	createdFrame: boolean;
	createdLabel: boolean;
	frameLabel: { primitiveId: string; text: string };
}

/**
 * 生成前先画黑线框并写上节点名（标题 · 角色）：只写框和框角标注，不放置器件、不布导线。
 * 框围绕已放/已认领的核心件，允许暂时覆盖无关器件，并把这些器件列出来让用户先移走。
 */
export async function previewNodeCircuits(graph: FlowGraph, modules: NodeCircuitPlan[], context: SchematicContext) {
	check(!running, '已有节点电路正在操作');
	check(modules?.length, '空方案');
	running = true;
	try {
		const E = api();
		check(E.sch_SourcePrimitiveRectangle?.add && E.sch_SourcePrimitiveText?.add && E.sch_SourceDocument?.waitForPersistReady
			&& E.sch_Document?.waitForAllDocsConsistent, '当前 EDA 版本缺少预画框或同步接口，未写入');
		await assertTarget(context);
		await consistent();
		const page = await inspectPage();
		const jobs = await prepare(graph, modules, context, 'circuit', page, true);
		await assertTarget(context);
		const target = identity(context);
		const warnings: string[] = [];
		const previews: FramePreviewModule[] = [];
		for (const job of jobs) {
			const { node, parts, frame } = job;
			const old = node.binding?.circuit;
			const saved = old?.frames?.[0];
			let frameId = '';
			let createdFrame = false;
			if (saved && page.frames.has(saved.primitiveId)) {
				frameId = saved.primitiveId;
			}
			else {
				const added = source(await E.sch_SourcePrimitiveRectangle.add({
					...target,
					x: frame.minX,
					y: frame.minY,
					width: frame.maxX - frame.minX,
					height: frame.maxY - frame.minY,
				}), `划定 ${node.title} 区域`);
				frameId = idOf(added);
				createdFrame = true;
			}
			const oldLabel = old?.frameLabels?.find(label => label?.primitiveId && page.obstacles.has(label.primitiveId));
			const label = await ensureFrameLabel(node, target, frame, old?.frameLabels, page);
			const createdLabel = !oldLabel;
			const own = new Set([
				...parts.map(p => p.primitiveId),
				...(old?.frames || []).map(item => item.primitiveId),
				...(old?.frameLabels || []).map(item => item.primitiveId),
				frameId,
				label.primitiveId,
			].filter(Boolean));
			const conflicts: FramePreviewConflict[] = [];
			for (const [id, component] of page.byId) {
				if (own.has(id))
					continue;
				const box = page.obstacles.get(id);
				if (!box || !overlap(box, frame))
					continue;
				const designator = String(component.getState_Designator?.() || '').trim();
				const name = String(component.getState_Component?.()?.name || component.getState_ComponentName?.() || '').trim();
				conflicts.push({ primitiveId: id, designator: designator || '未定位号', name });
			}
			conflicts.sort((a, b) => a.designator.localeCompare(b.designator, 'zh-CN'));
			const oldOwn = new Set(old?.primitiveIds || []);
			const wireCount = page.wires.filter(wire => !oldOwn.has(wire.id) && overlap(wire.box, frame)).length;
			if (!inside(frame, page.sheet)) {
				const center = `${Math.round((frame.minX + frame.maxX) / 2)}, ${Math.round((frame.minY + frame.maxY) / 2)}`;
				warnings.push(`${node.title}：黑线框使用图框外区域（中心 ${center}），打印或导出前请调整图框或移回图内。`);
			}
			previews.push({
				nodeId: node.id,
				title: node.title,
				frame: { primitiveId: frameId, x: frame.minX, y: frame.maxY, width: frame.maxX - frame.minX, height: frame.maxY - frame.minY },
				bbox: { ...frame },
				conflicts,
				wireCount,
				createdFrame,
				createdLabel,
				frameLabel: label,
			});
		}
		try {
			const response = await E.sch_SourceDocument.waitForPersistReady({ projectId: context.projectId, timeoutMs: 120000 });
			check(response?.ok === true || response?.notApplicable === true, `落盘失败：${response?.error?.message || response?.error?.code || '未知状态'}`);
			await consistent();
			await assertTarget(context);
		}
		catch (error) {
			warnings.push(`预画框已写入，但未能确认同步：${text(error)}，请核对图页后再继续`);
		}
		return { modules: previews, warnings };
	}
	finally {
		running = false;
	}
}

/** 取消预画框：只删除本次预览新生成的框/框标注，不触碰已有器件或导线。 */
export async function discardNodeCircuitFrames(rectangleIds: string[], textIds: string[], context: SchematicContext) {
	check(!running, '已有节点电路正在操作');
	const rects = [...new Set((rectangleIds || []).filter(Boolean))].slice(0, 100);
	const texts = [...new Set((textIds || []).filter(Boolean))].slice(0, 100);
	check(rects.length || texts.length, '没有需要移除的预画框');
	running = true;
	try {
		const E = api();
		check((!rects.length || E.sch_SourcePrimitiveRectangle?.remove) && (!texts.length || E.sch_SourcePrimitiveText?.remove), '当前 EDA 版本缺少移除预画框接口，请手动删除');
		await assertTarget(context);
		await consistent();
		const target = identity(context);
		const removed: string[] = [];
		const warnings: string[] = [];
		for (const id of rects) {
			try {
				const response = await E.sch_SourcePrimitiveRectangle.remove({ ...target, primitiveId: id });
				check(response?.ok === true, `移除预画框 ${id}：${response?.error?.message || response?.error?.code || 'Source API 未返回成功结果'}`);
				removed.push(id);
			}
			catch (error) {
				warnings.push(`移除预画框 ${id} 未成功：${text(error)}`);
			}
		}
		for (const id of texts) {
			try {
				const response = await E.sch_SourcePrimitiveText.remove({ ...target, primitiveId: id });
				check(response?.ok === true, `移除框标注 ${id}：${response?.error?.message || response?.error?.code || 'Source API 未返回成功结果'}`);
				removed.push(id);
			}
			catch (error) {
				warnings.push(`移除框标注 ${id} 未成功：${text(error)}`);
			}
		}
		try {
			const response = await E.sch_SourceDocument?.waitForPersistReady?.({ projectId: context.projectId, timeoutMs: 120000 });
			check(!response || response?.ok === true || response?.notApplicable === true, `落盘失败：${response?.error?.message || response?.error?.code || '未知状态'}`);
			await consistent();
		}
		catch (error) {
			warnings.push(`移除后未能确认同步：${text(error)}`);
		}
		return { removed, warnings };
	}
	finally {
		running = false;
	}
}
