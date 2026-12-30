interface Box { minX: number; minY: number; maxX: number; maxY: number }
type Point = number[];

interface Trace {
	ref: string;
	name: string;
	kind?: string;
	line: Point[];
	existing?: string;
}

export interface CircuitRouting {
	traces: Trace[];
	bounds: Box;
	bodies: Box[];
	wires: Box[];
	pins: { x: number; y: number }[];
}

export interface RoutedTrace {
	refs: string[];
	name: string;
	kind?: string;
	line: Point[];
	direct: boolean;
}

interface Stub { trace: Trace; box: Box }
interface Joint { point: Point; legs: Box[] }
interface Scene { bounds: Box; blocked: Box[]; budget: number }

// 与短线预检一致；几何预算而非计时器保证不同机器上选择相同的路径。
const gap = 0.3;
const lane = 5;
const distance = (a: Point, b: Point) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
const equal = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];

function segment(a: Point, b: Point): Box {
	return { minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]), minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]) };
}

function touches(a: Box, b: Box) {
	return a.minX <= b.maxX + gap && a.maxX >= b.minX - gap && a.minY <= b.maxY + gap && a.maxY >= b.minY - gap;
}

function inside(p: Point, b: Box) {
	return p[0] >= b.minX + gap && p[0] <= b.maxX - gap && p[1] >= b.minY + gap && p[1] <= b.maxY - gap;
}

// 仅放行计划连接的段端点。共线折返会有正长度交集，也必须拦截。
function meetsOnlyAt(a: Box, b: Box, p: Point) {
	return Math.max(a.minX, b.minX) === p[0] && Math.min(a.maxX, b.maxX) === p[0]
		&& Math.max(a.minY, b.minY) === p[1] && Math.min(a.maxY, b.maxY) === p[1];
}

function clear(scene: Scene, path: Point[], start: Box, end: Box[]) {
	const previous: Box[] = [];
	for (let i = 1; i < path.length; i++) {
		const part = segment(path[i - 1], path[i]);
		if (!inside(path[i - 1], scene.bounds) || !inside(path[i], scene.bounds))
			return false;
		for (let j = 0; j < previous.length - 1; j++) {
			if (touches(part, previous[j]))
				return false;
		}
		for (const b of scene.blocked) {
			if (!touches(part, b))
				continue;
			if (i === 1 && b === start && meetsOnlyAt(part, b, path[0]))
				continue;
			if (i === path.length - 1 && end.includes(b) && meetsOnlyAt(part, b, path[i]))
				continue;
			return false;
		}
		previous.push(part);
	}
	return true;
}

function bend(a: Point, b: Point, c: Point) {
	return (a[0] === b[0]) !== (b[0] === c[0]);
}

// 尝试端点间的直线、两种 L、共享走线通道的 Z / U，以及不同侧绕行的双通道。
function* candidates(a: Point, b: Point, scene: Scene): Generator<Point[]> {
	const [x, y] = a;
	const [u, v] = b;
	if (x === u || y === v) {
		yield [a, b];
	}
	else {
		yield [a, [x, v], b];
		yield [a, [u, y], b];
	}
	const frame = scene.bounds;
	const xs = new Set([(x + u) / 2, frame.minX + lane, frame.maxX - lane]);
	const ys = new Set([(y + v) / 2, frame.minY + lane, frame.maxY - lane]);
	const area = segment(a, b);
	for (const box of scene.blocked) {
		if (!touches(area, box))
			continue;
		xs.add(box.minX - lane).add(box.maxX + lane);
		ys.add(box.minY - lane).add(box.maxY + lane);
	}
	function channels(set: Set<number>, from: number, to: number, min: number, max: number) {
		const middle = (from + to) / 2;
		const valid = [...set].filter(t => t !== from && t !== to && t >= min + gap && t <= max - gap);
		return valid.sort((p, q) => Math.abs(p - middle) - Math.abs(q - middle) || p - q).slice(0, 12);
	}
	const columns = channels(xs, x, u, frame.minX, frame.maxX);
	const rows = channels(ys, y, v, frame.minY, frame.maxY);
	for (const col of columns) {
		if (y !== v)
			yield [a, [col, y], [col, v], b];
	}
	for (const row of rows) {
		if (x !== u)
			yield [a, [x, row], [u, row], b];
	}
	for (const col of columns.slice(0, 5)) {
		for (const row of rows.slice(0, 5)) {
			yield [a, [col, y], [col, row], [u, row], b];
			yield [a, [x, row], [col, row], [col, v], b];
		}
	}
}

function connect(scene: Scene, stub: Stub, target: Stub | Joint) {
	const [pin, a] = stub.trace.line;
	const b = 'trace' in target ? target.trace.line[1] : target.point;
	const end = 'trace' in target ? [target.box] : target.legs;
	let best: Point[] | undefined;
	let turns = Infinity;
	let length = Infinity;
	for (const path of candidates(a, b, scene)) {
		if (scene.budget <= 0)
			break;
		let bends = path.length - 2 + Number(bend(pin, a, path[1]));
		if ('trace' in target)
			bends += Number(bend(path[path.length - 2], b, target.trace.line[0]));
		if (bends > turns)
			continue;
		const cost = path.slice(1).reduce((sum, p, i) => sum + distance(path[i], p), 0);
		if (bends === turns && cost >= length)
			continue;
		scene.budget -= scene.blocked.length * (path.length - 1);
		if (path.some((p, i) => i > 0 && equal(p, path[i - 1])) || !clear(scene, path, stub.box, end))
			continue;
		best = path;
		turns = bends;
		length = cost;
		if (!turns)
			break;
	}
	return best;
}

function routeNet(stubs: Stub[], scene: Scene): RoutedTrace[] {
	const result: RoutedTrace[] = [];
	const joints: Joint[] = [];
	const used = new Set<Point>();
	const pending = new Set(stubs);
	for (const stub of pending) {
		pending.delete(stub);
		const { ref, name, kind, line } = stub.trace;
		const output = { refs: [ref], name, kind, line: line.slice(), direct: false };
		result.push(output);
		if (scene.budget <= 0)
			continue;
		const byDistance = (p: Point) => distance(line[1], p);
		// 先延伸本次新画的同网树；不能安全分支时仍可另起一对，其余端点保留具名短线。
		const targets = [
			...joints.filter(j => !used.has(j.point)).sort((a, b) => byDistance(a.point) - byDistance(b.point)).slice(0, 6),
			...[...pending].sort((a, b) => byDistance(a.trace.line[1]) - byDistance(b.trace.line[1])).slice(0, 6),
		];
		for (const target of targets) {
			const bridge = connect(scene, stub, target);
			if (!bridge)
				continue;
			output.direct = true;
			output.line = [line[0], ...bridge];
			const legs = [stub.box];
			for (let i = 1; i < bridge.length; i++) {
				const box = segment(bridge[i - 1], bridge[i]);
				scene.blocked.push(box);
				legs.push(box);
			}
			if ('trace' in target) {
				pending.delete(target);
				output.refs.push(target.trace.ref);
				output.line.push(target.trace.line[0]);
				legs.push(target.box);
			}
			else {
				used.add(target.point);
			}
			for (let i = 1; i < legs.length; i++)
				joints.push({ point: output.line[i], legs: [legs[i - 1], legs[i]] });
			break;
		}
	}
	// SourceWire 保留共线顶点。仅去掉未分支的冗余点；每个结点严格对应三个段端点。
	for (const route of result)
		route.line = route.line.filter((p, i, points) => !i || i === points.length - 1 || used.has(p) || bend(points[i - 1], p, points[i + 1]));
	return result;
}

/**
 * 单模块纯几何路由。入参短线已通过引脚、器件预检；仅在两个安全出口之间加线。
 * 已有线（包括重试时上轮成功的线）只作为障碍，不重画、不接入、不拆分。
 * 引出线/图页越界不再作为硬错误：越界短线无法在框内桥接时原样保留为具名短线，先完成绘制。
 */
export function routeCircuit({ traces, bounds, bodies, wires, pins }: CircuitRouting): RoutedTrace[] {
	const groups = new Map<string, Stub[]>();
	const blocked = [...bodies, ...wires, ...pins.map(p => ({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }))]
		.filter(b => touches(b, bounds));
	let count = 0;
	for (const trace of traces) {
		if (trace.existing)
			continue;
		const [a, b] = trace.line;
		const validLine = trace.line.length === 2 && trace.line.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
		if (!validLine
			|| equal(a, b) || (a[0] !== b[0] && a[1] !== b[1])) {
			throw new Error(`${trace.ref} 缺少合法的正交引出线`);
		}
		const box = segment(a, b);
		blocked.push(box);
		if (!groups.has(trace.name))
			groups.set(trace.name, []);
		groups.get(trace.name)!.push({ trace, box });
		count++;
	}
	// 超密区域避免两两搜索；普通模块也限制比较次数，耗尽后其余端点原样回退。
	const scene = { bounds, blocked, budget: count <= 256 && blocked.length <= 2048 ? 3_000_000 : 0 };
	return [...groups.values()].flatMap(group => routeNet(group, scene));
}
