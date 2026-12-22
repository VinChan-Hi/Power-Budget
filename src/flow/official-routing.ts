import type { SchematicContext } from './types';
import { readDrc, readNetlist } from './circuit-check';
import { routeCircuit } from './circuit-router';

interface Target { projectId: string; documentUuid: string; documentType: number }
interface Pin { ref: string; number: string; name: string; x: number; y: number; nc: boolean }
interface Part { id: string; uid: string; designator: string; pins: Pin[] }
interface Observation {
	synced: boolean;
	drc?: Awaited<ReturnType<typeof readDrc>>['drc'];
	wireCount?: number;
	wireNets?: string[];
	netlist?: { total: number; matched: number; unexpected: number; actual: Record<string, string> };
}
const api = () => eda as any;
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
function check(ok: unknown, message: string): asserts ok {
	if (!ok)
		throw new Error(message);
}

function validId(s: unknown): s is string {
	return typeof s === 'string' && /^[\w:#-]{1,128}$/.test(s) && !(s in Object.prototype);
}

function plan(args: Record<string, any>) {
	const { primitiveIds, nets } = args;
	check(Array.isArray(primitiveIds) && primitiveIds.length >= 2 && primitiveIds.length <= 16
		&& primitiveIds.every(validId) && new Set(primitiveIds).size === primitiveIds.length, '请明确列出 2–16 个不重复的器件图元 ID');
	check(Array.isArray(nets) && nets.length > 0 && nets.length <= 32, '请提供 1–32 个明确的测试网络');
	const names = new Set<string>();
	const expected = new Map<string, string>();
	const used = new Set<string>();
	for (const net of nets) {
		const name = net?.name;
		check(typeof name === 'string' && /^[\w+/-]{1,64}$/.test(name) && !(name in Object.prototype) && !names.has(name.toUpperCase()), '测试网名无效或重复');
		names.add(name.toUpperCase());
		check(Array.isArray(net.pins) && net.pins.length >= 2 && net.pins.length + expected.size <= 96, '每网至少两个引脚，合计最多 96 个');
		const owners = new Set<string>();
		for (const ref of net.pins) {
			check(typeof ref === 'string' && ref.split('.').length === 2 && !expected.has(ref), '端点须为唯一的 图元ID.脚号');
			const [id, number] = ref.split('.');
			check(primitiveIds.includes(id) && validId(number), `${ref} 不属于器件白名单或脚号无效`);
			owners.add(id);
			used.add(id);
			expected.set(ref, name);
		}
		check(owners.size > 1, `${name} 须连接至少两个器件`);
	}
	check(used.size === primitiveIds.length, '不允许带入本次不参与布线的器件');
	return { ids: [...primitiveIds] as string[], expected };
}

// 不使用可能回退到首张图页的上下文，也不替用户打开、保存或切换文档。
async function active(target: Target, previous?: SchematicContext): Promise<SchematicContext> {
	const e = api();
	const sch = await e.dmt_Schematic.getCurrentSchematicInfo();
	const page = await e.dmt_Schematic.getCurrentSchematicPageInfo();
	const doc = await e.dmt_SelectControl.getCurrentDocumentInfo();
	check(target.documentType === 1 && target.projectId && target.documentUuid && doc?.documentType === 1
		&& doc.uuid === target.documentUuid && doc.parentProjectUuid === target.projectId
		&& sch?.parentProjectUuid === target.projectId && sch.uuid && page?.uuid === doc.uuid && page.parentSchematicUuid === sch.uuid
		&& (!previous || (previous.schematicUuid === sch.uuid && previous.schematicName === sch.name && previous.pageName === page.name)), '当前工程、文档或图页不是已确认的原理图目标');
	check(sch.itemType === 'Schematic' && !sch.parentBoardName && /^PB_ROUTE_TEST(?:_[\w-]+)?$/.test(sch.name)
		&& Array.isArray(sch.page) && sch.page.length === 1 && sch.page[0]?.uuid === doc.uuid, '仅允许用户激活的独立单页测试原理图 PB_ROUTE_TEST 或 PB_ROUTE_TEST_*（不属于任何板）');
	return { projectId: target.projectId, projectName: '', schematicUuid: sch.uuid, schematicName: sch.name, pageUuid: doc.uuid, pageName: page.name };
}

async function inspectParts(ids: string[]): Promise<Part[]> {
	const all = await api().sch_PrimitiveComponent.getAll();
	check(Array.isArray(all), '无法核对图页器件');
	const live = all.filter(p => p.getState_ComponentType() !== 'sheet');
	check(live.length === ids.length && live.every(p => p.getState_ComponentType() === 'part' && ids.includes(p.getState_PrimitiveId())), '测试图页只能含白名单器件，禁止额外器件、网络标志或端口');
	const parts: Part[] = [];
	const positions = new Set<string>();
	for (const id of ids) {
		const p = live.find(p => p.getState_PrimitiveId() === id);
		const uid = p?.getState_UniqueId();
		const designator = p?.getState_Designator();
		check(validId(uid) && validId(designator) && !parts.some(v => v.uid === uid || v.designator.toUpperCase() === designator.toUpperCase()), `${id} 缺少唯一 ID、位号或存在重复，请检查并保存测试图`);
		const rows = await p.getAllPins();
		check(Array.isArray(rows) && rows.length && positions.size + rows.length <= 256, `${id} 缺少引脚或测试规模超限`);
		const pins: Pin[] = [];
		for (const row of rows) {
			const number = row.getState_PinNumber();
			const name = row.getState_PinName();
			const x = row.getState_X();
			const y = row.getState_Y();
			check(validId(number) && !pins.some(pin => pin.number === number) && typeof name === 'string'
				&& Number.isFinite(x) && Number.isFinite(y) && !positions.has(`${x},${y}`), `${id} 引脚缺失、重复或重叠`);
			positions.add(`${x},${y}`);
			pins.push({ ref: `${id}.${number}`, number, name, x, y, nc: !!row.getState_NoConnected() });
		}
		parts.push({ id, uid, designator, pins: pins.sort((a, b) => a.number.localeCompare(b.number)) });
	}
	return parts;
}

async function lines(out: Observation, preflight: boolean) {
	const buses = await api().sch_PrimitiveBus.getAll();
	check(Array.isArray(buses) && !buses.length, '测试图页不能含总线');
	const wires = await api().sch_PrimitiveWire.getAll();
	check(Array.isArray(wires), '无法核对现有导线');
	out.wireCount = wires.length;
	check(!preflight || !wires.length, '测试图页含已有导线，禁止自动布线');
	out.wireNets = [...new Set<string>(wires.map(w => w.getState_Net()))];
}

async function observe(target: Target, ctx: SchematicContext, ids: string[], expected: Map<string, string>, out: Observation, before?: Part[]) {
	await active(target, ctx);
	const sync = await api().sch_Document.waitForAllDocsConsistent({ timeoutMs: 30000 });
	out.synced = sync?.ok === true && !sync.timeout;
	check(out.synced, sync?.timeout ? '画布同步超时' : '无法确认画布同步');
	await active(target, ctx);
	out.drc = (await readDrc()).drc;
	await lines(out, !before);
	const parts = await inspectParts(ids);
	check(!before || JSON.stringify(before) === JSON.stringify(parts), '试验后图元、引脚或位置发生变化');
	const { byRef, byUid } = await readNetlist(ctx);
	await active(target, ctx);
	check(byRef.size === parts.length, '网表器件与白名单数量不符');
	const actual = new Map<string, string>();
	let matched = 0;
	let unexpected = 0;
	for (const { designator, uid, pins } of parts) {
		const part = byRef.get(designator.toUpperCase());
		check(part && (!part.uid || (part.uid === uid && byUid.get(uid) === part)) && part.pins.size === pins.length, `${designator} 网表身份或引脚数不符`);
		for (const pin of pins) {
			const net = part.pins.get(pin.number)?.net;
			check(net !== undefined, `${pin.ref} 缺少可核对的网表引脚`);
			actual.set(pin.ref, net);
			if (expected.has(pin.ref)) {
				check(!pin.nc, `${pin.ref} 含非连接标识`);
				if (expected.get(pin.ref) === net)
					matched++;
			}
			else if (net) {
				unexpected++;
			}
		}
	}
	check([...expected.keys()].every(ref => actual.has(ref)), '存在未核实的目标引脚');
	out.netlist = { total: expected.size, matched, unexpected, actual: Object.fromEntries(actual) };
	check(before || ![...actual.values()].some(Boolean), '测试器件已有网络，不允许重布');
	check(out.drc.available, '无法读取完整的 DRC 结果');
	return parts;
}

// 唯一 ID 是官方 netlist.component 的键，不是 uuids 中的图元 ID。只传本次目标脚。
function options(parts: Part[], expected: Map<string, string>) {
	const component = Object.fromEntries(parts.map(({ uid, pins }) => {
		const pinInfoMap = Object.fromEntries(pins.filter(pin => expected.has(pin.ref)).map(({ ref, name, number }) =>
			[number, { name, number, net: expected.get(ref)!, props: { 'Pin Number': number } }]));
		check(Object.keys(pinInfoMap).length, '禁止空网表');
		return [uid, { pinInfoMap }];
	}));
	check(Object.keys(component).length >= 2, '禁止空范围布线');
	return { uuids: parts.map(p => p.id), netlist: { component } };
}

// 同一摆位下仅做内存几何对照，不在测试图上叠加第二组线，也不伪造网表/DRC。
async function baseline(ctx: SchematicContext, parts: Part[], expected: Map<string, string>) {
	try {
		const bodies = [];
		const traces = [];
		const pins = parts.flatMap(p => p.pins);
		const stubs = [];
		const { projectId, schematicName, pageName } = ctx;
		for (const part of parts) {
			const res = await api().sch_SourcePin.getGeometry({ projectId, schematicName, pageName, primitiveId: part.id });
			check(res?.ok && Array.isArray(res.value) && res.value.length === part.pins.length, '缺少 Source 引脚几何');
			const box = res.value[0].bodyBBox;
			check(box && [box.minX, box.minY, box.maxX, box.maxY].every(Number.isFinite), '缺少本体边界');
			bodies.push(box);
			for (const { ref, x, y, number } of part.pins) {
				const name = expected.get(ref);
				if (!name)
					continue;
				const pin = res.value.find((p: any) => p.pinNumber === number && p.x === x && p.y === y);
				const dx = pin?.side === 'left' ? -35 : pin?.side === 'right' ? 35 : 0;
				const dy = pin?.side === 'bottom' ? -35 : pin?.side === 'top' ? 35 : 0;
				check(dx || dy, '引脚坐标或方向不确定');
				stubs.push({ minX: Math.min(x, x + dx), maxX: Math.max(x, x + dx), minY: Math.min(y, y + dy), maxY: Math.max(y, y + dy), ref });
				traces.push({ ref, name, line: [[x, y], [x + dx, y + dy]] });
			}
		}
		// routeCircuit 的前提是所有初始引出线都已避障；无法复现安全出口时不作对照。
		const obstacles = [...bodies, ...stubs, ...pins.map(p => ({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y, ref: p.ref }))];
		for (const s of stubs) {
			check(!obstacles.some(b => b.ref !== s.ref && s.minX <= b.maxX + 0.3 && s.maxX >= b.minX - 0.3
				&& s.minY <= b.maxY + 0.3 && s.maxY >= b.minY - 0.3), '自研路由的引出线受阻');
		}
		const xs = pins.map(p => p.x);
		const ys = pins.map(p => p.y);
		const bounds = { minX: Math.min(...xs) - 70, maxX: Math.max(...xs) + 70, minY: Math.min(...ys) - 70, maxY: Math.max(...ys) + 70 };
		const routes = routeCircuit({ traces, pins, bodies, wires: [], bounds });
		const direct = routes.filter(r => r.direct).length;
		return { simulated: true, wireCount: routes.length, direct, stubs: routes.length - direct };
	}
	catch (e) {
		return { simulated: false, reason: reason(e) };
	}
}

let running = false;

/** 宿主先取得单次写入确认；此处仅对已激活的隔离测试原理图调用一次 beta API。 */
export async function runOfficialRouting(args: Record<string, any>, target: Target) {
	check(!running, '已有布线试验进行中，请勿重复提交');
	running = true;
	try {
		return await run(args, { ...target });
	}
	finally {
		running = false;
	}
}

async function run(args: Record<string, any>, target: Target) {
	const { ids, expected } = plan(args);
	const ctx = await active(target);
	const document = api().sch_Document;
	check(typeof document?.autoRouting === 'function', '当前版本不支持官方原理图自动布线');
	const before: Observation = { synced: false };
	const after: Observation = { synced: false };
	const parts = await observe(target, ctx, ids, expected, before);
	const props = options(parts, expected);
	const comparison = await baseline(ctx, parts, expected);
	await active(target, ctx);
	check(JSON.stringify(parts) === JSON.stringify(await inspectParts(ids)), '试验准备期间图元或引脚变化');
	await lines(before, true);
	await active(target, ctx);
	const errors: string[] = [];
	try {
		const result = await document.autoRouting(props);
		if (result === false || result?.ok === false || result?.success === false || result?.error)
			errors.push('官方布线接口返回失败');
	}
	catch (e) {
		errors.push(`官方布线异常：${reason(e)}`);
	}
	// 即便调用抛错也可能已有部分落图；绝不重试、删除或自动回退到另一算法。
	try {
		await observe(target, ctx, ids, expected, after, parts);
		const wanted = new Set(expected.values());
		if (!after.wireCount || after.wireNets?.some(net => !wanted.has(net)) || [...wanted].some(net => !after.wireNets?.includes(net)))
			errors.push('导线数量或网名与计划不符');
		if (after.netlist?.matched !== expected.size || after.netlist.unexpected)
			errors.push('网表端点与计划不符');
		if (after.drc?.errors)
			errors.push('DRC 仍有错误');
	}
	catch (e) {
		errors.push(`布线后核验失败：${reason(e)}`);
	}
	return {
		ok: !errors.length,
		attempted: true,
		primitiveIds: ids,
		expected: Object.fromEntries(expected),
		before,
		after,
		baseline: comparison,
		errors,
		message: errors.length ? '可能已部分写入；请检查测试图，不要自动重试' : '测试图网表与计划一致；请复核 DRC 警告及布线几何',
	};
}
