import type { CircuitCheckIssue, CircuitCheckReport, FlowCircuitBinding, FlowModulePart, FlowNode, SchematicContext } from './types';

type Drc = CircuitCheckReport['drc'];
type PartSpec = Pick<FlowModulePart, 'id' | 'name' | 'supplierId'>;
type Location = Pick<CircuitCheckIssue, 'primitiveId' | 'designator'>;
type Index<T> = Map<string, T | null>;
const api = () => eda as any;
const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
const upper = (v: unknown) => text(v).toUpperCase();
const brief = (value: string) => value.length > 180 ? `${value.slice(0, 179)}…` : value;
const reason = (e: unknown) => brief(e instanceof Error ? e.message : String(e));

// null 表示不唯一，不可让后写入的记录掩盖重复位号、引脚号或图元 ID。
function index<T>(items: T[], key: (item: T) => string): Index<T> {
	const result: Index<T> = new Map();
	for (const item of items) {
		const id = key(item);
		if (id)
			result.set(id, result.has(id) ? null : item);
	}
	return result;
}

function decode(raw: string, projectId?: string) {
	const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
	if (projectId && data?.projectId && data.projectId !== projectId)
		throw new Error('网表与当前工程不符');
	if (!data?.components || typeof data.components !== 'object')
		throw new Error('网表缺少器件列表');
	const parts = Object.values<any>(data.components).map((entry) => {
		const props = entry?.props ?? entry?.properties ?? {};
		const pins = entry?.pinInfoMap ?? entry?.pins;
		const rows = Object.entries<any>(pins && typeof pins === 'object' ? pins : {}).map(([key, pin]) => {
			// pinInfoMap 的键可能是内部 ID；数组下标更不能作为脚号。
			const number = text(pin?.number ?? pin?.pinNumber ?? pin?.num ?? pin?.props?.['Pin Number'] ?? (Array.isArray(pins) ? '' : key));
			const net = pin?.net ?? pin?.netName ?? (typeof pin === 'string' ? pin : undefined);
			return { number, net: pin?.noConnect || pin?.noConnected ? '' : typeof net === 'string' ? net.trim() : undefined };
		});
		return {
			designator: text(props.Designator ?? entry?.designator),
			uid: text(props['Unique ID'] ?? entry?.uid),
			supplier: upper(props['Supplier Part'] ?? entry?.supplierId),
			model: upper(props.DeviceName),
			pins: index(rows, row => row.number),
		};
	});
	return { byRef: index(parts, part => upper(part.designator)), byUid: index(parts, part => part.uid) };
}

/** 快照沿用原有接口；核验则保留同一解析器给出的未知值与歧义。 */
export function parsePinNets(netlistText: string): Map<string, Record<string, string>> {
	const result = new Map<string, Record<string, string>>();
	try {
		for (const part of decode(netlistText).byRef.values()) {
			if (!part)
				continue;
			const nets = new Map<string, string>();
			for (const [number, pin] of part.pins) {
				if (pin?.net !== undefined)
					nets.set(number, pin.net);
			}
			result.set(part.designator, Object.fromEntries(nets));
		}
	}
	catch { /* 快照可缺少网络；核验不可据此判通过。 */ }
	return result;
}

function samePage(c: FlowCircuitBinding, ctx: SchematicContext) {
	return !!ctx.projectId && !!ctx.schematicUuid && !!ctx.pageUuid && c.projectId === ctx.projectId
		&& (c.boardName || '') === (ctx.boardName || '') && c.schematicUuid === ctx.schematicUuid && c.pageUuid === ctx.pageUuid;
}

// 不调用会在非原理图焦点下回退到工程首张图页的 getContext，也不打开/切换文档。
export async function assertActive(ctx: SchematicContext) {
	const e = api();
	const doc = await e.dmt_SelectControl?.getCurrentDocumentInfo?.();
	const sch = await e.dmt_Schematic.getCurrentSchematicInfo();
	const page = await e.dmt_Schematic.getCurrentSchematicPageInfo();
	const project = sch?.parentProjectUuid || (await e.dmt_Project.getCurrentProjectInfo())?.uuid;
	if ((doc && (doc.uuid !== ctx.pageUuid || Number(doc.documentType) !== 1 || (doc.parentProjectUuid && doc.parentProjectUuid !== ctx.projectId)))
		|| project !== ctx.projectId || (sch?.parentBoardName || '') !== (ctx.boardName || '') || sch?.uuid !== ctx.schematicUuid
		|| page?.uuid !== ctx.pageUuid || (page.parentSchematicUuid && page.parentSchematicUuid !== ctx.schematicUuid)) {
		throw new Error('当前工程、板或原理图图页已变化，请激活目标图页后重试');
	}
}

export async function readNetlist(ctx: SchematicContext) {
	const e = api();
	let raw: string | undefined;
	if (e.sch_ManufactureData?.getNetlistFile) {
		try {
			const file = await e.sch_ManufactureData.getNetlistFile('PowerBudget', 'JLCEDA');
			raw = await file?.text();
		}
		catch { /* 部分宿主无法传回 File，退回相同消息总线的文本接口。 */ }
	}
	if (!raw?.trim() && e.sch_Netlist?.getNetlist) {
		await assertActive(ctx);
		raw = await e.sch_Netlist.getNetlist('EasyEDA');
	}
	if (!raw?.trim())
		throw new Error('没有可读取的网表');
	const parsed = decode(raw, ctx.projectId);
	if (![...parsed.byRef.values()].some(part => part?.pins.size))
		throw new Error('网表缺少可辨识的器件与引脚');
	return parsed;
}

function unavailable(message: string): Drc {
	return { available: false, errors: 0, warnings: 0, items: [], reason: message };
}

interface Violation {
	item: CircuitCheckIssue;
	refs: Array<Location & { sheet?: string }>;
}

export async function readDrc(): Promise<{ drc: Drc; violations: Violation[] }> {
	try {
		const raw = await api().sch_Drc.check(true, false, true);
		if (!Array.isArray(raw))
			throw new Error('当前版本未返回详细 DRC 条目');
		const violations: Violation[] = [];
		// 新版返回 ISCH_DrcError[]；分组版按叶子计数，一条违规涉及多个图元也只算一次。
		function visit(row: any, type = '', rule = '') {
			type = text(row?.type ?? row?.severity) || type;
			rule = text(row?.rule) || rule;
			const children = Array.isArray(row) ? row : row?.children ?? row?.items ?? row?.errors;
			if (Array.isArray(children)) {
				for (const child of children)
					visit(child, type, rule);
				return;
			}
			const refs = (Array.isArray(row?.primitives) ? row.primitives : [row]).map((p: any) => ({
				primitiveId: text(p?.primitiveId) || undefined,
				designator: text(p?.designator) || undefined,
				sheet: text(p?.sheet),
			}));
			const message = [rule, text(row?.message ?? row), text(row?.net)].filter(Boolean).join(' · ') || '未识别的 DRC 条目';
			const severity = ['error', 'fatalError'].includes(type) ? 'error' : ['warn', 'warning'].includes(type) ? 'warning' : 'unknown';
			violations.push({ item: { severity, message: brief(message), primitiveId: refs[0]?.primitiveId, designator: refs[0]?.designator }, refs });
		}
		for (const row of raw)
			visit(row);
		const items = violations.map(v => v.item);
		const errors = items.filter(i => i.severity === 'error').length;
		const warnings = items.filter(i => i.severity === 'warning').length;
		const incomplete = items.length > errors + warnings || (raw.length > 0 && !items.length);
		return { violations, drc: { available: !incomplete, items: items.slice(0, 20), errors, warnings, ...(incomplete ? { reason: '部分 DRC 条目无法识别，需在 EDA 中复核' } : {}) } };
	}
	catch (e) {
		return { drc: unavailable(reason(e)), violations: [] };
	}
}

async function readPage(ids: Set<string>) {
	const service = api().sch_PrimitiveComponent;
	const parts: any[] = await service.getAll('part', false);
	if (!Array.isArray(parts) || !parts.some(p => p?.getState_PrimitiveId?.()))
		throw new Error('当前图页未返回可核验的器件');
	const byRef = index(parts, p => upper(p.getState_Designator()));
	const byId = index(parts, p => text(p.getState_PrimitiveId()));
	const pins = new Map<string, Index<{ number: string; id: string; nc: boolean }>>();
	const pinOwners = new Map<string, string | null>();
	for (const id of ids) {
		const p = byId.get(id);
		if (!p)
			continue;
		try {
			const list: any[] = await (p.getAllPins ? p.getAllPins() : service.getAllPinsByPrimitiveId(id));
			const rows = list.map(pin => ({ number: text(pin.getState_PinNumber()), id: text(pin.getState_PrimitiveId?.()), nc: !!pin.getState_NoConnected?.() }));
			pins.set(id, index(rows, row => row.number));
			for (const row of rows) {
				if (row.id && !byId.has(row.id))
					pinOwners.set(row.id, pinOwners.has(row.id) ? null : id);
			}
		}
		catch { /* 单个符号的引脚不可读不应影响其它节点。 */ }
	}
	return { byRef, byId, pins, pinOwners };
}

type Snapshot = Awaited<ReturnType<typeof readDrc>> & {
	page: Awaited<ReturnType<typeof readPage>>;
	netlist: Awaited<ReturnType<typeof readNetlist>>;
	owners: Index<FlowModulePart>;
};

function verifyPart(spec: PartSpec, saved: FlowModulePart | null | undefined, report: CircuitCheckReport, snapshot: Snapshot) {
	const { page, netlist, owners } = snapshot;
	const id = saved?.primitiveId;
	const live = id && page.byId.get(id);
	const designator = text(live?.getState_Designator?.());
	const loc = { designator: designator || saved?.designator, primitiveId: live ? id : undefined };
	function issue(message: string, severity: CircuitCheckIssue['severity'] = 'unknown', expected?: string, actual?: string) {
		report.issues.push({ ...loc, severity, message: `${spec.id}：${message}`, expected, actual });
	}
	if (saved === null || live === null || (id && owners.get(id) === null))
		return issue('器件绑定不唯一');
	if (!saved || !id)
		return issue('预期器件未记录放置结果', !saved ? 'error' : 'unknown');
	if (!live)
		return issue('当前图页缺少已绑定器件', 'error', saved.designator);
	const row = netlist.byRef.get(upper(designator));
	const uid = text(live.getState_UniqueId?.());
	if (!designator || designator.includes('?') || !page.byRef.get(upper(designator)) || !row
		|| (uid && row.uid && (row.uid !== uid || netlist.byUid.get(uid) !== row))) {
		return issue('网表与图页的位号或唯一 ID 缺失、冲突或重复');
	}
	const props = live.getState_OtherProperty?.() || {};
	const symbol = live.getState_Symbol?.();
	const suppliers = [upper(live.getState_SupplierId?.()), upper(props['Supplier Part']), row.supplier].filter(Boolean);
	const models = [upper(live.getState_Component?.()?.name), upper(props.DeviceName), row.model].filter(Boolean);
	const wrongSupplier = suppliers.find(v => v !== upper(spec.supplierId));
	const wrongModel = models.find(v => v !== upper(spec.name));
	// 插件写入的 PowerBudget* 是绑定信息，不是当前器件身份的独立证据。
	if (!upper(spec.name) || !upper(spec.supplierId) || (!suppliers.length && !models.length)) {
		issue('缺少可核对的真实型号或供应商编号');
	}
	else if (wrongSupplier || wrongModel) {
		issue('器件型号或供应商编号不符', 'error', wrongSupplier ? spec.supplierId : spec.name, wrongSupplier || wrongModel);
	}
	else if (!saved.symbolUuid || !symbol?.uuid) {
		issue('缺少库符号标识');
	}
	else if (saved.symbolUuid !== symbol.uuid) {
		// Source 放置可能复用工程库副本；不同库的 UUID 不能直接证明换了符号。
		const sameLibrary = saved.symbolLibraryUuid && saved.symbolLibraryUuid === symbol.libraryUuid;
		issue(sameLibrary ? '同库符号不符' : '符号来源不同，请复核工程库副本', sameLibrary ? 'error' : 'unknown', saved.symbolUuid, symbol.uuid);
	}
	else if ((props.PowerBudgetModuleId && props.PowerBudgetModuleId !== report.nodeId) || (props.PowerBudgetPartId && props.PowerBudgetPartId !== spec.id)) {
		issue('实际图元的节点或器件绑定冲突');
	}
	else {
		report.parts.matched++;
	}
	return { loc, pins: page.pins.get(id), row };
}

function checkDrc(c: FlowCircuitBinding, report: CircuitCheckReport, snapshot: Snapshot) {
	const { page, netlist, owners, drc, violations } = snapshot;
	if (!drc.available)
		report.issues.push({ severity: 'unknown', message: `DRC 不可用：${drc.reason}` });
	const byId = new Map<string, Location>();
	const byRef = new Map<string, Location>();
	for (const part of c.moduleParts || []) {
		const id = part.primitiveId;
		const live = page.byId.get(id);
		if (!live || !owners.get(id))
			continue;
		const loc = { primitiveId: id, designator: text(live.getState_Designator()) };
		byId.set(id, loc);
		const ref = upper(loc.designator);
		if (page.byRef.get(ref) && netlist.byRef.get(ref))
			byRef.set(ref, loc);
	}
	const owned = new Set(c.primitiveIds);
	for (const { item, refs } of violations) {
		for (const ref of refs) {
			if (ref.sheet && ref.sheet !== c.pageUuid)
				continue;
			const id = ref.primitiveId;
			const loc = id ? byId.get(page.pinOwners.get(id) || id) : byRef.get(upper(ref.designator));
			if (!loc && id && owned.has(id) && !ref.designator && !page.byId.has(id)) {
				report.issues.push({ ...item, primitiveId: id, designator: undefined, message: `DRC：${item.message}` });
				break;
			}
			if (loc && (!ref.designator || upper(ref.designator) === upper(loc.designator))) {
				report.issues.push({ ...item, ...loc, message: `DRC：${item.message}` });
				break;
			}
		}
	}
}

function verify(c: FlowCircuitBinding, report: CircuitCheckReport, snapshot: Snapshot, connections: Connection[]) {
	const parts = c.expectedParts ?? c.moduleParts ?? [];
	const nets = c.expectedNets ?? c.moduleNets ?? [];
	const unknown = (message: string) => report.issues.push({ severity: 'unknown', message });
	if (!parts.length || !nets.length || !report.pins.total)
		unknown('缺少设计器件或预期网络端点，无法判定连通性');
	if ((!c.expectedParts || !c.expectedNets) && c.moduleComplete !== true)
		unknown('旧记录缺少完整设计基准，请补绘电路后复查');
	else if (c.moduleComplete === false && nets.length)
		report.issues.push({ severity: 'warning', message: '绘制记录未完成，请复核后补绘' });
	const saved = index(c.moduleParts || [], p => p.id);
	const targets = new Map<string, ReturnType<typeof verifyPart>>();
	for (const [id, spec] of index(parts, p => p.id)) {
		if (!spec)
			unknown(`预期器件 ${id} 重复`);
		else
			targets.set(id, verifyPart(spec, saved.get(id), report, snapshot));
	}
	const names = index(nets, n => n.name);
	const refs = index(nets.flatMap(n => n.pins), ref => ref);
	const used = new Set([...refs.keys()].map(ref => ref.split('.')[0]));
	for (const id of targets.keys()) {
		if (nets.length && !used.has(id))
			unknown(`${id} 缺少预期端点`);
	}
	for (const net of nets) {
		if (!names.get(net.name) || !net.pins?.length || (net.kind === 'local' && net.pins.length < 2)) {
			unknown(`预期网络 ${net.name} 缺失、重复或端点不足`);
			continue;
		}
		const start = connections.length;
		for (const ref of net.pins) {
			const [id, pin, extra] = ref.split('.');
			if (!pin || extra !== undefined || !targets.has(id) || !refs.get(ref)) {
				unknown(`预期端点 ${ref} 无效或重复分配`);
				continue;
			}
			const part = targets.get(id);
			if (!part)
				continue;
			const live = part.pins?.get(pin);
			const actualPin = part.row.pins.get(pin);
			const loc = { ...part.loc, pin, expected: net.name };
			if (!part.pins?.size || live === null || actualPin === null || !part.row.pins.size) {
				report.issues.push({ ...loc, severity: 'unknown', message: `${ref}：未读到引脚或脚号不唯一` });
				continue;
			}
			if (!live || !actualPin || live.nc || actualPin.net === '') {
				report.issues.push({ ...loc, severity: 'error', message: `${ref}：${!live ? '符号缺少引脚' : '漏连或标记为不连接'}`, actual: '' });
				continue;
			}
			const actual = actualPin.net;
			if (actual === undefined) {
				report.issues.push({ ...loc, severity: 'unknown', message: `${ref}：网表缺少网络字段` });
				continue;
			}
			connections.push({ report, ...loc, actual, complete: false });
			if (actual !== net.name)
				report.issues.push({ ...loc, severity: 'error', message: `${ref}：错连`, actual });
		}
		if (connections.length - start === net.pins.length && connections.slice(start).every(conn => conn.actual === net.name))
			connections[start].complete = true;
	}
	checkDrc(c, report, snapshot);
}

interface Connection extends Location { report: CircuitCheckReport; actual: string; expected: string; pin: string; complete: boolean }

// 多个节点可能共享电源或地。仅当同一实际网络承载不同的预期网名时才报合并。
function detectMerges(connections: Connection[]) {
	const groups = new Map<string, Connection[]>();
	for (const conn of connections) {
		const group = groups.get(conn.actual) ?? [];
		group.push(conn);
		groups.set(conn.actual, group);
	}
	for (const group of groups.values()) {
		const names = new Set(group.map(conn => conn.expected));
		const affected = new Set<CircuitCheckReport>();
		const message = brief(`多个预期网络合并：${[...names].join('、')}`);
		for (const { report, complete, ...loc } of group) {
			if (names.size > 1) {
				if (!affected.has(report))
					report.issues.push({ ...loc, severity: 'error', message });
				affected.add(report);
			}
			else if (loc.actual === loc.expected) {
				report.pins.matched++;
				if (complete)
					report.nets.matched++;
			}
		}
	}
}

/** 一次检查只读同一张活动图页。同步失败、切页、无数据均不推断为缺件或通过。 */
export async function checkNodeCircuits(nodes: FlowNode[], context: SchematicContext): Promise<CircuitCheckReport[]> {
	const checkedAt = new Date().toISOString();
	const pending: Array<{ c: FlowCircuitBinding; report: CircuitCheckReport }> = [];
	const reports = nodes.map((node) => {
		const c = node.binding?.circuit;
		const baseline = c?.expectedNets ?? c?.moduleNets;
		const nets = Array.isArray(baseline) ? baseline : [];
		const report: CircuitCheckReport = {
			nodeId: node.id,
			checkedAt,
			status: 'unknown',
			issues: [],
			drc: unavailable('未执行'),
			parts: { total: (c?.expectedParts ?? c?.moduleParts)?.length || 0, matched: 0 },
			pins: { total: nets.reduce((sum, n) => sum + (n?.pins?.length || 0), 0), matched: 0 },
			nets: { total: nets.length, matched: 0 },
		};
		if (c && samePage(c, context))
			pending.push({ c, report });
		else
			report.issues.push({ severity: 'unknown', message: c ? '绑定工程、板、原理图或图页不符或标识不全' : '未绑定电路' });
		return report;
	});
	if (!pending.length)
		return reports;
	let snapshot: Snapshot;
	try {
		await assertActive(context);
		const state = await api().sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
		if (state?.ok !== true || state.timeout)
			throw new Error(state?.timeout ? '等待画布同步超时' : '画布尚未就绪');
		await assertActive(context);
		const owners = index(pending.flatMap(({ c }) => c.moduleParts || []), p => p.primitiveId);
		const drc = await readDrc();
		await assertActive(context);
		for (const { report } of pending)
			report.drc = drc.drc;
		const netlist = await readNetlist(context);
		const page = await readPage(new Set(owners.keys()));
		await assertActive(context);
		snapshot = { ...drc, owners, page, netlist };
	}
	catch (e) {
		for (const { report } of pending) {
			if (report.drc.reason === '未执行')
				report.drc = unavailable(reason(e));
			report.issues.push({ severity: 'unknown', message: `无法核验当前图页：${reason(e)}` });
		}
		return reports;
	}
	const connections: Connection[] = [];
	for (const { c, report } of pending) {
		try {
			verify(c, report, snapshot, connections);
		}
		catch (e) {
			report.issues.push({ severity: 'unknown', message: `核验数据不完整：${reason(e)}` });
		}
	}
	detectMerges(connections);
	for (const { report } of pending) {
		const levels = new Set(report.issues.map(i => i.severity));
		const complete = [report.parts, report.pins, report.nets].every(n => n.total > 0 && n.total === n.matched);
		report.status = levels.has('error') ? 'error' : levels.has('unknown') || !complete ? 'unknown' : levels.has('warning') ? 'warning' : 'pass';
		for (const issue of report.issues) {
			issue.message = brief(issue.message);
			if (issue.actual)
				issue.actual = brief(issue.actual);
			if (issue.expected)
				issue.expected = brief(issue.expected);
		}
	}
	return reports;
}
