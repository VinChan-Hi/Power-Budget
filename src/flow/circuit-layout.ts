import type { NodeCircuitPlan } from './node-circuit';
import type { FlowCircuitBinding, FlowNode } from './types';
import { shortNodeBase } from './net-names';

type Box = NonNullable<FlowCircuitBinding['bbox']>;
type Template = Exclude<NodeCircuitPlan['template'], undefined | 'auto'>;
type Spec = NodeCircuitPlan['parts'][number];
interface LayoutPart {
	id: string;
	role: Spec['role'];
	primitiveId: string;
	box: Box;
	anchor: { x: number; y: number };
}

// fullBBox 已含引脚和文字锚点；两侧留 30 的引线/符号间隔。1.3.0 起收紧，避免自动模块框过大。
export const circuitPadding = 30;
// 新器件锚点使用 5 个原理图单位（50 mil）栅格；已有器件保持原位。
const schematicGrid = 5;
const gap = 2 * circuitPadding + 4;
const width = (b: Box) => b.maxX - b.minX;
const height = (b: Box) => b.maxY - b.minY;
const cx = (b: Box) => (b.minX + b.maxX) / 2;
const cy = (b: Box) => (b.minY + b.maxY) / 2;

const commonMode = /common[\s_-]*mode|共模|\bcmc/i;
const reverseProtection = /反接|防反|反极性|reverse[\s_-]*(?:mos|polarity|protect)|ideal[\s_-]*diode|理想二极管/i;

function partFunction(p: Spec, plan: NodeCircuitPlan, node: FlowNode) {
	if (p.function && typeof p.function !== 'string')
		throw new Error(`${p.id} 的器件功能标注必须是字符串`);
	const key = (p.function || p.id).toLowerCase().replace(/[\s_-]/g, '');
	// 先识别具体功能，再匹配 input、output、L 等宽泛前缀。没有标注时也检查库名称。
	const label = p.function ? key : `${key} ${p.name}`;
	if (commonMode.test(label) || (/^(?:inductor|电感)/.test(key) && commonMode.test(p.name)))
		return 'commonModeChoke';
	if (reverseProtection.test(label))
		return 'reverseMos';
	if (/^(?:input)?(?:connector|conn|terminal|j\d*$|连接器|端子)/.test(key) || (!p.function && /^J$/i.test(p.prefix || '')))
		return 'connector';
	if (/^(?:input)?(?:e?fuse|ptc|f\d*$|保险|熔断)/.test(key) || (!p.function && /^F$/i.test(p.prefix || '')))
		return 'fuse';
	if (/tvs|浪涌|瞬态抑制|^esd/i.test(label))
		return 'tvs';
	if (/^(?:gate|rg|栅极)/.test(key))
		return 'gate';
	if (/^(?:inputhigh|inhigh|buckhigh|hs1|qh1|输入侧?上管)/.test(key))
		return 'inputHigh';
	if (/^(?:inputlow|inlow|bucklow|ls1|ql1|输入侧?下管)/.test(key))
		return 'inputLow';
	if (/^(?:outputhigh|outhigh|boosthigh|hs2|qh2|输出侧?上管)/.test(key))
		return 'outputHigh';
	if (/^(?:outputlow|outlow|boostlow|ls2|ql2|输出侧?下管)/.test(key))
		return 'outputLow';
	if (/^(?:inputboot|c?boot(?:strap)?1|c?bst1|输入侧?自举)/.test(key))
		return 'inputBoot';
	if (/^(?:outputboot|c?boot(?:strap)?2|c?bst2|输出侧?自举)/.test(key))
		return 'outputBoot';
	if (/^(?:c?boot|c?bst|自举)/.test(key))
		return 'bootstrap';
	if (/^(?:r?sense|shunt|current(?:sense|shunt)|采样|电流检测|分流)/.test(key))
		return 'sense';
	if (/^(?:[rc]?comp|补偿)/.test(key))
		return 'compensation';
	if (/^(?:enable|r?en\d*$|uvlo|使能|欠压)/.test(key))
		return 'enable';
	if (/^(?:diode|schottky|freewheel|续流|肖特基)/.test(key))
		return 'diode';
	if (/^(?:input|cin|vin|输入)/.test(key))
		return 'inputCap';
	if (/^(?:output|cout|vout|输出)/.test(key))
		return 'outputCap';
	if (/^(?:inductor|l\d*$|电感)/.test(key) || (!p.function && p.prefix?.toUpperCase() === 'L'))
		return 'inductor';
	if (/^(?:feedback|r?fb|divider|反馈)/.test(key))
		return 'feedback';
	if (/^(?:decoup|bypass|cdec|去耦|旁路)/.test(key))
		return 'decoupling';
	if (/^(?:crystal|xtal|osc|y\d*$|晶振)/.test(key))
		return 'crystal';
	if (/^(?:reset|n?rst|复位)/.test(key))
		return 'reset';
	if (/^(?:debug|swd|jtag|调试)/.test(key))
		return 'debug';
	if (!p.function) {
		const nets = (plan.nets || []).filter(n => n.pins.some(ref => ref.startsWith(`${p.id}.`)));
		if (nets.some(n => /^(?:FB|FEEDBACK)$/i.test(n.name)))
			return 'feedback';
		if (/^c/i.test(p.prefix || p.id)) {
			const supply = nets.filter(n => n.kind === 'power');
			if (supply.some(n => /^VIN/i.test(n.name) || n.name.toUpperCase() === node.binding?.vin?.toUpperCase()))
				return 'inputCap';
			if (supply.some(n => /^VOUT/i.test(n.name) || n.name.toUpperCase() === node.binding?.vout?.toUpperCase()))
				return 'outputCap';
			if (node.role === 'convert' && supply.length === 1) {
				const own = node.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 22);
				const name = supply[0].name.toUpperCase();
				const base = shortNodeBase(node);
				if (name === base || name.startsWith(`${base}_`) || name.startsWith(`PB_PWR_${own}_`))
					return 'outputCap';
				if (/^PB_PWR_/i.test(name))
					return 'inputCap';
			}
			return 'decoupling';
		}
	}
	return 'other';
}

function selectTemplate(node: FlowNode, plan: NodeCircuitPlan, functions: string[]): Template {
	if (plan.template && plan.template !== 'auto')
		return plan.template;
	const primary = plan.parts.find(p => p.role === 'primary')!;
	const description = [node.title, primary.name, primary.function, node.description, node.coreComponent].join(' ');
	const frontEnd = (s: string) => reverseProtection.test(s) || commonMode.test(s) || /输入保护|输入滤波|input[\s_-]*(?:protection|filter)|e-?fuse|^protection$/i.test(s);
	// 节点标题优先于说明中可能提到的下游 Buck。共模扼流圈不用于推断 Buck。
	if (frontEnd(node.title) || frontEnd(primary.function || '') || frontEnd(primary.name)
		|| (!/buck|降压/i.test(node.title) && frontEnd(node.description || ''))) {
		return 'protection';
	}
	if (/反激|flyback|SEPIC|[cć]uk\b|正激|forward converter|半桥谐振|LLC\b/i.test(description))
		return 'generic';
	if (/TPS55288|LM517[567]|LT839[01]|LTC378[09]/i.test(description)
		|| (/(?:四|4|four)[\s_-]*(?:开关|管|switch|mos)/i.test(description) && /升降压|降升压|buck[\s/-]*boost|boost[\s/-]*buck/i.test(description))
		|| ['inputHigh', 'inputLow', 'outputHigh', 'outputLow'].every(f => functions.includes(f))) {
		return 'buckboost';
	}
	if (/boost|升降压|降升压|升压|step[\s-]?up/i.test(description))
		return 'generic';
	if (/LDO|低压差|线性稳压|(?:AMS|LM|AP)1117/i.test(description))
		return 'ldo';
	if (/buck|降压|step[\s-]?down|LM2596|MP1584/i.test(description))
		return 'buck';
	if (/MCU|微控制器|单片机|STM(?:8|32)|GD32|ESP32|RP2040|CH32/i.test(description))
		return 'mcu';
	if (frontEnd(description) || functions.includes('commonModeChoke') || functions.includes('reverseMos')
		|| (functions.includes('fuse') && functions.includes('tvs'))) {
		return 'protection';
	}
	if (functions.includes('crystal') || functions.includes('debug'))
		return 'mcu';
	if (functions.includes('inductor') && node.role === 'convert')
		return 'buck';
	return 'generic';
}

/** 只选布局偏好，不改变引脚、网络、器件选型或固定器件坐标。坐标 Y 向上。 */
export function circuitLayout(node: FlowNode, plan: NodeCircuitPlan) {
	const functions = new Map<string, ReturnType<typeof partFunction>>(plan.parts.filter(p => p.role !== 'primary').map(p => [p.id, partFunction(p, plan, node)]));
	const template = selectTemplate(node, plan, [...functions.values()]);
	const hasInductor = template === 'buck' && [...functions.values()].includes('inductor');
	const bridge = template === 'buckboost';
	// [水平位置，垂直位置，排布次序]；开关节点先放电感，再把输出电容排在它右侧。
	const presets: Record<Exclude<ReturnType<typeof partFunction>, 'other'>, [number, number, number]> = {
		inputCap: [bridge ? -2 : -1, 0, 1],
		outputCap: [hasInductor || bridge ? 2 : 1, 0, 1],
		inductor: bridge ? [0, 1, 0] : [1, 0, 0],
		feedback: [template === 'buck' || bridge ? 1 : 0, -1, 2],
		connector: [-2, 0, 0],
		fuse: [-1, 0, 0],
		tvs: [-1, -1, 1],
		reverseMos: [-1, 0, 0],
		commonModeChoke: [1, 0, 0],
		gate: [0, -1, 1],
		inputHigh: [-1, 1, 0],
		inputLow: [-1, 0, 0],
		outputHigh: [1, 1, 0],
		outputLow: [1, 0, 0],
		inputBoot: [-1, 2, 1],
		outputBoot: [1, 2, 1],
		bootstrap: [0, 1, 1],
		sense: [-1, -1, 1],
		compensation: [0, -1, 2],
		enable: [-1, -1, 2],
		diode: [1, 1, 1],
		decoupling: template === 'ldo' ? [1, 0, 1] : [0, 1, 0],
		crystal: [-1, 0, 1],
		reset: [-1, -1, 2],
		debug: [1, 0, 2],
	};
	if (template === 'protection') {
		// 主件可能是入口端子、防反管或扼流圈；压缩缺省级，保留从左到右的保护链。
		const stages = ['connector', 'fuse', 'reverseMos', 'commonModeChoke'] as const;
		const primary = partFunction(plan.parts.find(p => p.role === 'primary')!, plan, node);
		const center = stages.find(fn => fn === primary) || 'reverseMos';
		const chain = stages.filter(fn => fn === center || [...functions.values()].includes(fn));
		for (const fn of chain)
			presets[fn] = [chain.indexOf(fn) - chain.indexOf(center), 0, 0];
		presets.tvs = [chain.includes('fuse') ? presets.fuse[0] : -chain.indexOf(center), -1, 1];
		presets.gate = [presets.reverseMos[0], -1, 1];
		presets.inputCap = [-chain.indexOf(center), 1, 1];
		presets.outputCap = [chain.length - chain.indexOf(center), 0, 1];
	}
	const slots = new Map<string, { dx: number; dy: number; priority: number }>();
	let index = 0;
	for (const [id, fn] of functions) {
		if (fn === 'other') {
			// 未标注的外围围绕主件分布，MCU 下方优先留给普通接口。
			const side = (index++ + (template === 'mcu' ? 2 : 0)) % 4;
			slots.set(id, { dx: [-1, 1, 0, 0][side], dy: [0, 0, -1, 1][side], priority: 3 });
			continue;
		}
		const [dx, dy, priority] = presets[fn];
		slots.set(id, { dx, dy, priority });
	}

	function preferredSize(parts: LayoutPart[]) {
		const main = parts.find(p => p.role === 'primary')!.box;
		let w = width(main) + 80;
		let h = height(main) + 80;
		for (const p of parts) {
			const slot = slots.get(p.id);
			if (!slot)
				continue;
			w = Math.max(w, width(main) + 80 + 2 * Math.abs(slot.dx) * (width(p.box) + gap));
			h = Math.max(h, height(main) + 80 + 2 * Math.abs(slot.dy) * (height(p.box) + gap));
		}
		return { w, h };
	}

	function locate(frame: Box, obstacles: Box[], parts: LayoutPart[]) {
		const occupied = obstacles.filter(b => b.maxX >= frame.minX && b.minX <= frame.maxX && b.maxY >= frame.minY && b.minY <= frame.maxY);
		const cells = new Map<string, { box: Box; anchor: LayoutPart['anchor'] }>();
		const main = parts.find(p => p.role === 'primary')!;
		for (const p of parts) {
			if (!p.primitiveId)
				continue;
			const b = p.box;
			if (b.minX < frame.minX || b.minY < frame.minY || b.maxX > frame.maxX || b.maxY > frame.maxY)
				return false;
			cells.set(p.id, { box: b, anchor: p.anchor });
			occupied.push(padded(b));
		}
		const priority = (p: LayoutPart) => slots.get(p.id)?.priority ?? -1;
		const movable = parts.filter(p => !p.primitiveId).sort((a, b) => priority(a) - priority(b));
		for (const p of movable) {
			const { dx, dy } = slots.get(p.id) || { dx: 0, dy: 0 };
			const base = cells.get(main.id)?.box || frame;
			const w = width(p.box);
			const h = height(p.box);
			const x = cx(base) + dx * ((width(base) + w) / 2 + gap);
			const y = cy(base) + dy * ((height(base) + h) / 2 + gap);
			const cell = nearestCell(frame, occupied, x, y, p.box);
			if (!cell)
				return false;
			cells.set(p.id, cell);
			occupied.push(padded(cell.box));
		}
		for (const p of movable)
			p.anchor = cells.get(p.id)!.anchor;
		return true;
	}
	return { template, preferredSize, locate };
}

function padded(b: Box): Box {
	const d = circuitPadding;
	return { minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d };
}

// 在目标投影、框边和障碍边界上搜索合法锚点，不逐格遍历大图纸。
// 符号边框可能带小数，量化器件原点而非外框中心；无合法格点时交给上层扩框，不退回非格点。
function nearestCell(frame: Box, occupied: Box[], x: number, y: number, box: Box) {
	const dx = width(box) / 2 + circuitPadding;
	const dy = height(box) / 2 + circuitPadding;
	const ox = cx(box);
	const oy = cy(box);
	const ceilGrid = (v: number) => Math.ceil(v / schematicGrid) * schematicGrid;
	const floorGrid = (v: number) => Math.floor(v / schematicGrid) * schematicGrid;
	const minX = ceilGrid(frame.minX + dx + 5 - ox);
	const maxX = floorGrid(frame.maxX - dx - 5 - ox);
	const minY = ceilGrid(frame.minY + dy + 5 - oy);
	const maxY = floorGrid(frame.maxY - dy - 5 - oy);
	if (minX > maxX || minY > maxY)
		return;
	const targetX = Math.round((x - ox) / schematicGrid) * schematicGrid;
	const targetY = Math.round((y - oy) / schematicGrid) * schematicGrid;
	const xs = new Set([minX, maxX, Math.max(minX, Math.min(maxX, targetX))]);
	for (const b of occupied) {
		xs.add(ceilGrid(b.maxX + dx + 1 - ox));
		xs.add(floorGrid(b.minX - dx - 1 - ox));
	}
	const byY = [...occupied].sort((a, b) => a.minY - b.minY);
	let best: { box: Box; anchor: LayoutPart['anchor'] } | undefined;
	let distance = Infinity;
	for (const ax of xs) {
		const px = ax + ox;
		if (ax < minX || ax > maxX || (px - x) ** 2 >= distance)
			continue;
		let low = minY;
		const consider = (high: number) => {
			if (high < low)
				return;
			const ay = Math.max(low, Math.min(high, targetY));
			const py = ay + oy;
			const score = (px - x) ** 2 + (py - y) ** 2;
			if (score < distance) {
				distance = score;
				best = {
					box: { minX: ax + box.minX, maxX: ax + box.maxX, minY: ay + box.minY, maxY: ay + box.maxY },
					anchor: { x: ax, y: ay },
				};
			}
		};
		for (const b of byY) {
			if (px + dx < b.minX || px - dx > b.maxX)
				continue;
			consider(Math.min(maxY, floorGrid(b.minY - dy - 1 - oy)));
			low = Math.max(low, ceilGrid(b.maxY + dy + 1 - oy));
			if (low > maxY)
				break;
		}
		consider(maxY);
	}
	return best;
}
