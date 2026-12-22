import type { SchematicContext } from './types';
import { assertActive, readDrc, readNetlist } from './circuit-check';

export interface NetRename { from: string; to: string }
interface Wire { net: string; line: string }
const api = () => eda as any;
const norm = (name: unknown) => String(name ?? '').trim().toUpperCase();
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

async function wires(ctx: SchematicContext) {
	await assertActive(ctx);
	const all = await api().sch_PrimitiveWire.getAll();
	const map = new Map<string, Wire>();
	for (const w of all) {
		const id = w.getState_PrimitiveId();
		const line = w.getState_Line();
		if (!id || map.has(id) || !Array.isArray(line) || !line.length)
			throw new Error('导线标识或几何不可核对，停止改名');
		map.set(id, { net: norm(w.getState_Net()), line: JSON.stringify(line) });
	}
	return map;
}

async function endpoints(ctx: SchematicContext) {
	const { byRef } = await readNetlist(ctx);
	const result = new Map<string, string>();
	for (const [ref, part] of byRef) {
		if (!part)
			throw new Error(`${ref} 网表位号有歧义`);
		for (const [number, pin] of part.pins) {
			if (!pin || pin.net === undefined)
				throw new Error(`${ref}.${number} 网表端点无法识别`);
			result.set(`${ref}.${number}`, norm(pin.net));
		}
	}
	return result;
}

async function settle(ctx: SchematicContext) {
	await assertActive(ctx);
	const state = await api().sch_Document.waitForAllDocsConsistent({ timeoutMs: 30000 });
	if (state?.ok !== true)
		throw new Error('未能确认图页同步');
	await assertActive(ctx);
}

// Each call changes only `net`, never submits copied geometry, deletes or redraws a group.
export async function renameSchematicNets(ctx: SchematicContext, input: NetRename[], expected: Array<{ primitiveId: string; net: string; line: unknown }>) {
	if (!Array.isArray(input) || !input.length || input.length > 40 || !Array.isArray(expected) || !expected.length)
		throw new Error('需要 1–40 对网名及当前图页的导线快照');
	const pairs = input.map(item => ({ from: norm(item?.from), to: norm(item?.to) }));
	const names = new Set<string>();
	for (const { from, to } of pairs) {
		for (const name of [from, to]) {
			if (!/^[A-Z0-9_+./-]{1,64}$/.test(name) || names.has(name) || /^(?:GND|PGND|AGND|DGND|0V|VSS|BAT_NEG)$/.test(name))
				throw new Error(`网络 ${name} 无效、重复、涉及回流或构成改名链，未写入`);
			names.add(name);
		}
	}
	await settle(ctx);
	const initial = await wires(ctx);
	const before = await endpoints(ctx);
	const refs = new Set((await api().sch_PrimitiveComponent.getAll('part', false)).map((p: any) => norm(p.getState_Designator())));
	const flags = await api().sch_PrimitiveComponent.getAll('netflag');
	if (!Array.isArray(flags) || flags.some((p: any) => names.has(norm(p.getState_Net?.())) || names.has(norm(p.getState_Name?.()))))
		throw new Error('涉及网络标记或无法核对标记，不能只改导线名');
	const snapshot = new Map(expected.map(w => [w.primitiveId, w]));
	if (snapshot.size !== expected.length || initial.size !== snapshot.size || [...initial].some(([id, wire]) => {
		const old = snapshot.get(id);
		return !old || norm(old.net) !== wire.net || JSON.stringify(old.line) !== wire.line;
	})) {
		throw new Error('导线或几何自对话开始后已变化，未改名，请重新获取快照');
	}
	const groups = pairs.map(({ from, to }) => {
		const ids = [...initial].filter(([, w]) => w.net === from).map(([id]) => id);
		const pins = [...before].filter(([, net]) => net === from);
		if (!ids.length || !pins.length || pins.some(([key]) => !refs.has(key.slice(0, key.lastIndexOf('.')))))
			throw new Error(`${from} 缺少可核实的本页导线或网表端点，未改名`);
		if ([...initial.values()].some(w => w.net === to) || [...before.values()].includes(to))
			throw new Error(`${to} 已存在，避免合并或覆盖部分改名的网络，未写入`);
		return { from, to, ids };
	});
	if (groups.reduce((n, group) => n + group.ids.length, 0) > 160)
		throw new Error('一次最多原位修改 160 条导线，请分批处理');
	const applied: NetRename[] = [];
	const warnings: string[] = [];
	const mapped = new Map<string, string>();
	let changed = 0;
	let verified = false;
	const validate = (current: Map<string, Wire>, group?: NetRename) => {
		if (current.size !== initial.size || [...initial].some(([id, w]) => {
			const now = current.get(id);
			return now?.line !== w.line || (now.net !== (mapped.get(w.net) || w.net) && !(group && w.net === group.from && now.net === group.to));
		})) {
			throw new Error('图元、坐标或无关网络发生变化，已停止');
		}
	};
	const verifyPins = async () => {
		const after = await endpoints(ctx);
		if (before.size !== after.size || [...before].some(([pin, name]) => after.get(pin) !== (mapped.get(name) || name)))
			throw new Error('改名前后网表端点不一致，禁止视为已完成');
	};
	for (const { from, to, ids } of groups) {
		const group = { from, to };
		let attempted = false;
		try {
			let current = await wires(ctx);
			validate(current);
			for (const id of ids) {
				if (current.get(id)?.net === to)
					continue; // EDA may have already propagated the previous change.
				await assertActive(ctx);
				attempted = true;
				await api().sch_PrimitiveWire.modify(id, { net: to });
				current = await wires(ctx);
				validate(current, group);
				if (current.get(id)?.net !== to)
					throw new Error(`${from} 改名后读回不符`);
			}
			await settle(ctx);
			mapped.set(from, to);
			validate(await wires(ctx));
			await verifyPins();
			applied.push(group);
			changed += ids.length;
		}
		catch (error) {
			mapped.delete(from);
			warnings.push(`${from} → ${to}：${reason(error)}，已停止后续改名`);
			if (attempted) {
				try {
					for (const id of ids) {
						const current = await wires(ctx);
						validate(current, group);
						if (current.get(id)?.net === to) {
							await assertActive(ctx);
							await api().sch_PrimitiveWire.modify(id, { net: from });
						}
					}
					await settle(ctx);
					validate(await wires(ctx));
					await verifyPins();
					warnings.push('已核实本组恢复原名，之前已核实的其他组保留');
				}
				catch (restoreError) {
					warnings.push(`本组可能部分改名，恢复未确认：${reason(restoreError)}`);
				}
			}
			break;
		}
	}
	let drc = '全图 DRC 未能验证';
	try {
		await settle(ctx);
		const { drc: report } = await readDrc();
		await assertActive(ctx);
		drc = report.available ? `全图 DRC：${report.errors} 个错误，${report.warnings} 个警告` : `全图 DRC 未能验证：${report.reason}`;
		validate(await wires(ctx));
		await verifyPins();
		verified = true;
	}
	catch (error) {
		warnings.push(`最终检测未通过：${reason(error)}`);
	}
	return { applied, changed, warnings, summary: `已核实改名 ${applied.length}/${pairs.length} 组、${changed} 条导线。${verified ? '几何与改名前后网表端点核对一致' : '未确认连通性'}。${drc}` };
}
