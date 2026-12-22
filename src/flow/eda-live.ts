import { readDrc, readNetlist } from './circuit-check';

interface Target { projectId: string; documentUuid: string; documentType: number }
type Args = Record<string, any>;
type Netlist = Awaited<ReturnType<typeof readNetlist>>;
const api = () => eda as any;
const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
const upper = (v: unknown) => text(v).toUpperCase();
const brief = (v: unknown) => text(v).slice(0, 128);
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const idOf = (part: any) => part?.getState_PrimitiveId?.();
const refOf = (part: any) => text(part?.getState_Designator?.());

function check(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

// Never open a document or substitute the first sheet. Check focus after asynchronous reads
// and immediately before each mutation (including rollback, which also acts on the active PCB).
async function active(target: Target) {
	const e = api();
	const project = e.dmt_Project?.getCurrentProjectInfo;
	if (project)
		check((await e.dmt_Project.getCurrentProjectInfo())?.uuid === target.projectId, '当前工程不符');
	const doc = await e.dmt_SelectControl.getCurrentDocumentInfo();
	check(doc?.uuid === target.documentUuid && Number(doc.documentType) === target.documentType
		&& (doc.parentProjectUuid === target.projectId || (doc.parentProjectUuid == null && project)), '当前文档或所属工程不符');
}

function scope(target: Target, pcb: boolean): Target {
	const { projectId, documentUuid, documentType } = target;
	check(typeof projectId === 'string' && projectId.trim() && typeof documentUuid === 'string' && documentUuid.trim()
		&& documentType === (pcb ? 3 : 1), '缺少精确工程、文档标识或文档类型不符');
	return { projectId, documentUuid, documentType };
}

function page<T>(items: T[], args: Args, max = 40) {
	const offset = Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0;
	const limit = Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, max) : max;
	return { total: items.length, offset, more: offset + limit < items.length, rows: items.slice(offset, offset + limit) };
}

function component(part: any) {
	const locked = part.getState_PrimitiveLock?.();
	return {
		primitiveId: brief(idOf(part)),
		designator: brief(refOf(part)),
		uniqueId: brief(part.getState_UniqueId?.()),
		subPartName: brief(part.getState_SubPartName?.()),
		name: brief(part.getState_Component?.()?.name || part.getState_Name?.()),
		supplierId: brief(part.getState_SupplierId?.()),
		footprint: brief(part.getState_Footprint?.()?.name),
		x: num(part.getState_X?.()),
		y: num(part.getState_Y?.()),
		rotation: num(part.getState_Rotation?.()),
		layer: num(part.getState_Layer?.()),
		locked: typeof locked === 'boolean' ? locked : undefined,
	};
}

async function parts(pcb: boolean): Promise<any[]> {
	const list = pcb ? await api().pcb_PrimitiveComponent.getAll() : await api().sch_PrimitiveComponent.getAll('part', false);
	check(Array.isArray(list), '无法读取当前文档的器件');
	return list;
}

async function netlist(target: Target) {
	const sch = await api().dmt_Schematic.getCurrentSchematicInfo();
	const sheet = await api().dmt_Schematic.getCurrentSchematicPageInfo();
	check(sch?.uuid && (!sch.parentProjectUuid || sch.parentProjectUuid === target.projectId) && sheet?.uuid === target.documentUuid
		&& (!sheet.parentSchematicUuid || sheet.parentSchematicUuid === sch.uuid), '当前原理图与图页不符');
	await active(target);
	return readNetlist({ projectId: target.projectId, projectName: '', boardName: sch.parentBoardName, schematicUuid: sch.uuid, schematicName: sch.name, pageUuid: sheet.uuid, pageName: sheet.name });
}

// A multipart package has one netlist row, but only pins actually present on the
// current symbol may be reported. Never synthesize connections from wire proximity.
function netsFor(part: any, data: Netlist) {
	const ref = upper(refOf(part));
	const row = data.byRef.get(ref);
	const uid = text(part.getState_UniqueId?.());
	if (!row || ref.includes('?') || (uid && row.uid && (uid !== row.uid || data.byUid.get(uid) !== row)))
		return undefined;
	return row.pins;
}

async function pins(part: any, pcb: boolean, data?: Netlist) {
	const pads = pcb && part.getState_Pads?.();
	if (Array.isArray(pads)) {
		return pads.map(p => ({ pinId: text(p.primitiveId), pinNumber: text(p.padNumber), pinName: '', net: p.net as string | undefined }));
	}
	const service = pcb ? api().pcb_PrimitiveComponent : api().sch_PrimitiveComponent;
	const raw = part.getAllPins ? await part.getAllPins() : await service.getAllPinsByPrimitiveId(idOf(part));
	check(Array.isArray(raw), '无法读取器件引脚或焊盘');
	const map = data && netsFor(part, data);
	return raw.map((pin: any) => {
		const pinNumber = text(pcb ? pin.getState_PadNumber() : pin.getState_PinNumber());
		const net = pcb ? pin.getState_Net() : pin.getState_NoConnected?.() ? '' : map?.get(pinNumber)?.net;
		return { pinId: text(idOf(pin)), pinNumber, pinName: text(pin.getState_PinName?.()), net: typeof net === 'string' ? net : undefined };
	});
}

async function queryComponent(all: any[], args: Args, pcb: boolean, target: Target) {
	const id = text(args.primitiveId ?? args.id);
	const ref = upper(args.designator);
	check(id || ref, '缺少器件图元 ID 或位号');
	const matches = all.filter(p => (!id || idOf(p) === id) && (!ref || upper(refOf(p)) === ref));
	const { rows, ...info } = page(matches, args, 8);
	const data = !pcb && rows.length ? await netlist(target) : undefined;
	const components = [];
	for (const part of rows) {
		await active(target);
		const list = await pins(part, pcb, data);
		const { rows: selected, ...pinPage } = page(list, { offset: args.pinOffset }, Math.floor(128 / rows.length));
		components.push({ ...component(part), pinPage, pins: selected.map(p => ({
			pinId: brief(p.pinId),
			pinNumber: brief(p.pinNumber),
			pinName: brief(p.pinName),
			net: p.net === undefined ? null : brief(p.net),
		})) });
	}
	return { ...info, components };
}

async function queryNet(all: any[], args: Args, pcb: boolean, target: Target) {
	const net = text(args.net ?? args.name ?? args.netName);
	check(net && net.length <= 128, '缺少有效网络名');
	const data = pcb ? undefined : await netlist(target);
	const details = pcb ? await api().pcb_Net.getNet(net) : undefined;
	const endpoints = [];
	let unresolved = 0;
	let checked = 0;
	await active(target);
	for (const part of all) {
		if (data) {
			const map = netsFor(part, data);
			if (!map) {
				unresolved++;
				continue;
			}
			if (![...map.values()].some(pin => pin?.net === net))
				continue;
		}
		if (!pcb || !Array.isArray(part.getState_Pads?.())) {
			if (++checked > 256) {
				unresolved++;
				continue;
			}
			await active(target);
		}
		for (const pin of await pins(part, pcb, data)) {
			if (pin.net === net && pin.pinNumber) {
				endpoints.push({ primitiveId: brief(idOf(part)), designator: brief(refOf(part)), subPartName: brief(part.getState_SubPartName?.()), pinNumber: brief(pin.pinNumber), pinName: brief(pin.pinName), pinId: brief(pin.pinId) });
			}
		}
	}
	const { rows, ...info } = page(endpoints, args);
	return { net, ...info, endpoints: rows, unresolvedComponents: unresolved, length: num(details?.length), source: pcb ? 'pads' : 'netlist+pagePins' };
}

async function summary(all: any[], args: Args, pcb: boolean) {
	const { rows, ...info } = page(all, args);
	const wires = pcb ? undefined : await api().sch_PrimitiveWire.getAll();
	const names: string[] = pcb ? await api().pcb_Net.getAllNetsName() : wires.map((w: any) => text(w.getState_Net()));
	const nets = [...new Set(names.filter(Boolean))];
	return { ...info, components: rows.map(component), wireCount: wires?.length, netSource: pcb ? 'pcb' : 'pageWires', netCount: nets.length, nets: nets.slice(0, 64).map(brief) };
}

async function overlaps(args: Args, target: Target) {
	if (api().sch_Document?.checkComponentOverlaps) {
		const result = await api().sch_Document.checkComponentOverlaps();
		check(result?.pageUuid === target.documentUuid && Number.isSafeInteger(result.checkedCount)
			&& Array.isArray(result.overlaps) && Array.isArray(result.uncheckedComponents), '原理图重叠检查图页或结果不符');
		const { rows, ...info } = page<any>(result.overlaps, args, 16);
		const ref = (p: any) => ({ primitiveId: brief(p.primitiveId), designator: brief(p.designator) });
		return {
			...info,
			method: 'checkComponentOverlaps',
			checked: result.checkedCount as number,
			skipped: result.uncheckedComponents.length as number,
			unchecked: result.uncheckedComponents.slice(0, 16).map(ref),
			overlaps: rows.map(hit => ({
				a: ref(hit.componentA),
				b: ref(hit.componentB),
				relation: brief(hit.relation),
				direction: brief(hit.direction),
				width: num(hit.overlapWidth),
				height: num(hit.overlapHeight),
			})),
		};
	}
	const all = await parts(false);
	const boxes = [];
	for (const part of all.slice(0, 256)) {
		await active(target);
		const b = await api().sch_Primitive.getPrimitivesBBox([idOf(part)]);
		if (b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.minX < b.maxX && b.minY < b.maxY)
			boxes.push({ ...component(part), minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY });
	}
	const hits = [];
	boxes.sort((a, b) => a.minX - b.minX);
	for (let i = 0; i < boxes.length; i++) {
		const a = boxes[i];
		for (let j = i + 1; j < boxes.length && boxes[j].minX < a.maxX; j++) {
			const b = boxes[j];
			if (a.minY < b.maxY && b.minY < a.maxY)
				hits.push({ a, b });
		}
	}
	const { rows, ...info } = page(hits, args, 16);
	return { ...info, method: 'componentBBox', checked: boxes.length, skipped: all.length - boxes.length, overlaps: rows };
}

async function schematicDrc(args: Args, target: Target) {
	const { drc, violations } = await readDrc();
	const local = violations.filter(v => v.refs.some(r => r.sheet === target.documentUuid));
	const unscoped = violations.filter(v => !v.refs.some(r => r.sheet)).length;
	const { rows, ...info } = page(local, args);
	return {
		...info,
		available: drc.available,
		global: { total: violations.length, errors: drc.errors, warnings: drc.warnings, unscoped },
		errors: local.filter(v => v.item.severity === 'error').length,
		warnings: local.filter(v => v.item.severity === 'warning').length,
		items: rows.map(v => ({
			severity: v.item.severity,
			message: brief(v.item.message),
			refs: v.refs.filter(r => r.sheet === target.documentUuid).slice(0, 4).map(r => ({ primitiveId: brief(r.primitiveId), designator: brief(r.designator) })),
		})),
	};
}

async function pcbDrc(args: Args) {
	const raw = await api().pcb_Drc.checkDetailed();
	const violations: any[] = raw?.violations;
	check(Array.isArray(violations) && raw.failedItems === 0 && raw.totalCount === violations.length
		&& raw.state === (violations.length ? 'failed' : 'passed'), 'PCB DRC 结果不完整');
	const { rows, ...info } = page(violations, args);
	const report = { ...info, passed: raw.state === 'passed', items: rows.map(v => ({ rule: brief(v.ruleName), type: brief(v.errorType), obj1: brief(v.obj1), obj2: brief(v.obj2), x: num(v.position?.x), y: num(v.position?.y), message: brief(v.explanation) })) };
	return { report, violations };
}

export async function readLiveEda(tool: string, args: Args, target: Target) {
	const key = tool.trim().toLowerCase();
	check(/^(?:sch\.(?:summary|component|net|drc|overlaps)|pcb\.(?:summary|component|net|drc))$/.test(key), '不支持的实时查询');
	const pcb = key.startsWith('pcb.');
	target = scope(target, pcb);
	await active(target);
	if (!pcb && api().sch_Document?.waitForAllDocsConsistent) {
		const state = await api().sch_Document.waitForAllDocsConsistent({ timeoutMs: 15000 });
		check(state?.ok === true && !state.timeout, '原理图画布未同步');
		await active(target);
	}
	let result;
	if (key.endsWith('.drc')) {
		result = pcb ? (await pcbDrc(args)).report : await schematicDrc(args, target);
	}
	else if (key === 'sch.overlaps') {
		result = await overlaps(args, target);
	}
	else {
		const all = await parts(pcb);
		await active(target);
		switch (key.split('.')[1]) {
			case 'component':
				result = await queryComponent(all, args, pcb, target);
				break;
			case 'net':
				result = await queryNet(all, args, pcb, target);
				break;
			default: result = await summary(all, args, pcb);
		}
	}
	await active(target);
	return { tool: key, target, unit: pcb ? 'mil' : '10mil', ...result };
}

// Compare complete multisets, not the bounded report, count alone or unstable DRC indexes.
function noNewViolations(before: any[], after: any[]) {
	const counts = new Map<string, number>();
	const key = (v: any) => JSON.stringify([v.ruleName, v.errorType, v.layerIds, v.obj1Type, v.obj1, v.obj2Type, v.obj2, v.position?.x, v.position?.y, v.minDistance, v.clearance, v.explanation]);
	for (const item of before)
		counts.set(key(item), (counts.get(key(item)) || 0) + 1);
	for (const item of after) {
		const id = key(item);
		const n = counts.get(id) || 0;
		check(n > 0, '移动后出现新增或变化的 DRC 违规');
		counts.set(id, n - 1);
	}
}

function verify(part: any, id: string, expected: Args) {
	check(idOf(part) === id && part.getState_PrimitiveLock?.() === false, 'PCB 器件标识不符、锁定或锁定状态未知');
	const current = component(part);
	check([current.x, current.y, current.rotation].every(Number.isFinite) && (current.layer === 1 || current.layer === 2)
		&& current.x === expected.x && current.y === expected.y && current.rotation === expected.rotation && current.layer === expected.layer
		&& (expected.primitiveId === undefined || expected.primitiveId === id) && (expected.locked === undefined || expected.locked === false)
		&& (expected.designator === undefined || expected.designator === current.designator)
		&& (expected.uniqueId === undefined || expected.uniqueId === current.uniqueId), 'PCB 器件身份、位置、角度或层与预期不符');
	return current;
}

/** Caller owns explicit human confirmation of this exact target, expected state and absolute destination (mil). */
export async function movePcbComponent(args: Args, target: Target) {
	target = scope(target, true);
	const { primitiveId: id, x, y } = args;
	check(typeof id === 'string' && id === id.trim() && id.length > 0 && id.length <= 128 && args.expected
		&& Object.keys(args).every(k => ['primitiveId', 'x', 'y', 'expected'].includes(k))
		&& [x, y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e6), '仅支持按精确图元 ID、原状态和绝对 mil 坐标移动');
	const expected = { ...args.expected };
	const doc = api().pcb_Document;
	const service = api().pcb_PrimitiveComponent;
	check(['beginCommandGroup', 'commitCommandGroup', 'rollbackCommandGroup'].every(k => typeof doc?.[k] === 'function')
		&& service?.get && service.modify && api().pcb_Drc?.checkDetailed, '缺少命令组、回读或详细 DRC 能力，未移动');
	await active(target);
	const matches = (await parts(true)).filter(p => idOf(p) === id);
	check(matches.length === 1, 'PCB 图元 ID 缺失或不唯一');
	const before = verify(matches[0], id, expected);
	check(x !== before.x || y !== before.y, '目的位置与当前位置相同');
	await active(target);
	const baseline = await pcbDrc({ limit: 8 });
	await active(target);
	const { groupId } = await doc.beginCommandGroup('PowerBudget: PCB XY');
	check(typeof groupId === 'string' && groupId.trim(), 'PCB 命令组标识无效，未移动，命令组状态未知');
	const readBack = async (state: Args) => {
		await active(target);
		const part = await service.get(id);
		await active(target);
		return verify(part, id, state);
	};
	try {
		await readBack(before);
		await service.modify(id, { x, y });
		const destination = { ...before, x, y };
		await readBack(destination);
		const drc = await pcbDrc({ limit: 8 });
		noNewViolations(baseline.violations, drc.violations);
		const after = await readBack(destination);
		check(await doc.commitCommandGroup(groupId) === true, 'PCB 命令组提交失败');
		return { target, unit: 'mil', before, after, drcBefore: baseline.report, drc: drc.report, committed: true };
	}
	catch (error) {
		const reason = error instanceof Error ? brief(error.message) : '移动失败';
		try {
			await active(target);
			check(await doc.rollbackCommandGroup(groupId) === true, '命令组回滚失败');
			await readBack(before);
		}
		catch {
			throw new Error(`${reason}；PCB 回滚未确认，命令组或图元可能已变化`);
		}
		throw new Error(`${reason}；PCB 命令组已回滚并核实原位置`);
	}
}
