import type { NodeCircuitPlan } from './node-circuit';
import type { FlowCircuitBinding, FlowNode } from './types';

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

// fullBBox 已含引脚和文字锚点；两侧各留 35 的引线和额外的网络名间隔。
export const circuitPadding = 48;
const gap = 2 * circuitPadding + 4;
const width = (b: Box) => b.maxX - b.minX;
const height = (b: Box) => b.maxY - b.minY;
const cx = (b: Box) => (b.minX + b.maxX) / 2;
const cy = (b: Box) => (b.minY + b.maxY) / 2;

function partFunction(p: Spec, plan: NodeCircuitPlan, node: FlowNode) {
	if (p.function && typeof p.function !== 'string')
		throw new Error(`${p.id} 的器件功能标注必须是字符串`);
	const key = (p.function || p.id).toLowerCase().replace(/[\s_-]/g, '');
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
			if (node.role === 'convert' && supply.length === 1 && /^PB_PWR_/i.test(supply[0].name)) {
				const own = node.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 22);
				return supply[0].name.toUpperCase().startsWith(`PB_PWR_${own}_`) ? 'outputCap' : 'inputCap';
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
	if (/boost|升降压|升压|反激|flyback|TPS55288|LM5176/i.test(description))
		return 'generic';
	if (/LDO|低压差|线性稳压|(?:AMS|LM|AP)1117/i.test(description))
		return 'ldo';
	if (/buck|降压|step[\s-]?down|LM2596|MP1584/i.test(description))
		return 'buck';
	if (/MCU|微控制器|单片机|STM(?:8|32)|GD32|ESP32|RP2040|CH32/i.test(description))
		return 'mcu';
	if (functions.includes('inductor') && !/boost|升压/i.test(description))
		return 'buck';
	if (functions.includes('crystal') || functions.includes('debug'))
		return 'mcu';
	return 'generic';
}

/** 只选布局偏好，不改变引脚、网络、器件选型或固定器件坐标。坐标 Y 向上。 */
export function circuitLayout(node: FlowNode, plan: NodeCircuitPlan) {
	const functions = new Map<string, ReturnType<typeof partFunction>>(plan.parts.filter(p => p.role !== 'primary').map(p => [p.id, partFunction(p, plan, node)]));
	const template = selectTemplate(node, plan, [...functions.values()]);
	const hasInductor = template === 'buck' && [...functions.values()].includes('inductor');
	// [水平位置，垂直位置，排布次序]；开关节点先放电感，再把输出电容排在它右侧。
	const presets: Record<Exclude<ReturnType<typeof partFunction>, 'other'>, [number, number, number]> = {
		inputCap: [-1, 0, 1],
		outputCap: [hasInductor ? 2 : 1, 0, 1],
		inductor: [1, 0, 0],
		feedback: [template === 'buck' ? 1 : 0, -1, 2],
		decoupling: template === 'ldo' ? [1, 0, 1] : [0, 1, 0],
		crystal: [-1, 0, 1],
		reset: [-1, -1, 2],
		debug: [1, 0, 2],
	};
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
		let w = width(main) + 120;
		let h = height(main) + 120;
		for (const p of parts) {
			const slot = slots.get(p.id);
			if (!slot)
				continue;
			w = Math.max(w, width(main) + 120 + 2 * Math.abs(slot.dx) * (width(p.box) + gap));
			h = Math.max(h, height(main) + 120 + 2 * Math.abs(slot.dy) * (height(p.box) + gap));
		}
		return { w, h };
	}

	function locate(frame: Box, obstacles: Box[], parts: LayoutPart[]) {
		const occupied = obstacles.filter(b => b.maxX >= frame.minX && b.minX <= frame.maxX && b.maxY >= frame.minY && b.minY <= frame.maxY);
		const cells = new Map<string, Box>();
		const main = parts.find(p => p.role === 'primary')!;
		for (const p of parts) {
			if (!p.primitiveId)
				continue;
			const b = p.box;
			if (b.minX < frame.minX || b.minY < frame.minY || b.maxX > frame.maxX || b.maxY > frame.maxY)
				return false;
			cells.set(p.id, b);
			occupied.push(padded(b));
		}
		const priority = (p: LayoutPart) => slots.get(p.id)?.priority ?? -1;
		const movable = parts.filter(p => !p.primitiveId).sort((a, b) => priority(a) - priority(b));
		for (const p of movable) {
			const { dx, dy } = slots.get(p.id) || { dx: 0, dy: 0 };
			const base = cells.get(main.id) || frame;
			const w = width(p.box);
			const h = height(p.box);
			const x = cx(base) + dx * ((width(base) + w) / 2 + gap);
			const y = cy(base) + dy * ((height(base) + h) / 2 + gap);
			const cell = nearestCell(frame, occupied, x, y, w, h);
			if (!cell)
				return false;
			cells.set(p.id, cell);
			occupied.push(padded(cell));
		}
		for (const p of movable) {
			const cell = cells.get(p.id)!;
			p.anchor = { x: cell.minX - p.box.minX, y: cell.minY - p.box.minY };
		}
		return true;
	}
	return { template, preferredSize, locate };
}

function padded(b: Box): Box {
	const d = circuitPadding;
	return { minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d };
}

// 最靠近目标的可行点只需在目标投影、框边和障碍边界上找；不逐格遍历大图纸。
function nearestCell(frame: Box, occupied: Box[], x: number, y: number, w: number, h: number): Box | undefined {
	const dx = w / 2 + circuitPadding;
	const dy = h / 2 + circuitPadding;
	const minX = frame.minX + dx + 5;
	const maxX = frame.maxX - dx - 5;
	const minY = frame.minY + dy + 5;
	const maxY = frame.maxY - dy - 5;
	if (minX > maxX || minY > maxY)
		return;
	const xs = new Set([minX, maxX, Math.max(minX, Math.min(maxX, x))]);
	for (const b of occupied) {
		xs.add(b.maxX + dx + 1);
		xs.add(b.minX - dx - 1);
	}
	const byY = [...occupied].sort((a, b) => a.minY - b.minY);
	let best: Box | undefined;
	let distance = Infinity;
	for (const px of xs) {
		if (px < minX || px > maxX || (px - x) ** 2 >= distance)
			continue;
		let low = minY;
		const consider = (high: number) => {
			if (high < low)
				return;
			const py = Math.max(low, Math.min(high, y));
			const score = (px - x) ** 2 + (py - y) ** 2;
			if (score < distance) {
				distance = score;
				best = { minX: px - w / 2, maxX: px + w / 2, minY: py - h / 2, maxY: py + h / 2 };
			}
		};
		for (const b of byY) {
			if (px + dx < b.minX || px - dx > b.maxX)
				continue;
			consider(Math.min(maxY, b.minY - dy - 1));
			low = Math.max(low, b.maxY + dy + 1);
			if (low > maxY)
				break;
		}
		consider(maxY);
	}
	return best;
}
