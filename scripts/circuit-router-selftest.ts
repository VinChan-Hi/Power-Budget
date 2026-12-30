import type { CircuitRouting, RoutedTrace } from '../src/flow/circuit-router';
import assert from 'node:assert/strict';
import { routeCircuit } from '../src/flow/circuit-router';

type Trace = CircuitRouting['traces'][number];
type Box = CircuitRouting['bounds'];
const bounds = { minX: 0, minY: 0, maxX: 150, maxY: 150 };
const stub = (ref: string, x: number, y: number, dx: number, dy: number, name = 'VCC'): Trace => ({
	ref, name, kind: 'power', line: [[x, y], [x + dx, y + dy]],
});
const left = stub('U.1', 10, 50, 10, 0);
const right = stub('C.1', 90, 50, -10, 0);
const top = stub('R.1', 20, 130, 0, -10);
const pair = [left, right];
const wall = { minX: 45, maxX: 55, minY: 0, maxY: 150 };

function intersects(a: Box, b: Box) {
	return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

function segments({ line }: RoutedTrace) {
	return line.slice(1).map(([x, y], i) => {
		const [u, v] = line[i];
		assert.notEqual(x === u, y === v, 'orthogonal, non-zero length');
		return { minX: Math.min(x, u), minY: Math.min(y, v), maxX: Math.max(x, u), maxY: Math.max(y, v) };
	});
}

// Independently check the actual vertices that would be sent to SourceWire, after simplification.
function run(traces: Trace[], extra: Partial<CircuitRouting> = {}) {
	const pins = traces.filter(t => !t.existing).map(t => ({ x: t.line[0][0], y: t.line[0][1] }));
	const input = { traces, bounds, bodies: [], wires: [], ...extra, pins: pins.concat(extra.pins || []) };
	const snapshot = structuredClone(input);
	const routes = routeCircuit(input);
	assert.deepEqual(snapshot, input);
	assert.deepEqual(routes, routeCircuit(snapshot), 'deterministic');
	assert.deepEqual(routes.flatMap(r => r.refs).sort(), traces.filter(t => !t.existing).map(t => t.ref).sort());
	const occupied: { box: Box; name: string; ends: string[] }[] = [];
	const degree = new Map<string, number>();
	for (const r of routes) {
		const { line, refs, name, direct } = r;
		assert(line.length >= 2);
		for (const [i, ref] of refs.entries()) {
			const trace = traces.find(t => t.ref === ref)!;
			assert.equal(name, trace.name);
			assert.equal(r.kind, trace.kind);
			assert.deepEqual(line[i ? line.length - 1 : 0], trace.line[0]);
			if (!direct)
				assert.deepEqual(line, trace.line);
		}
		if (direct && refs.length === 1)
			assert.equal(degree.get(line[line.length - 1].join()), 2, 'branch to an explicit vertex of a prior route');
		for (const [i, box] of segments(r).entries()) {
			assert(box.minX > input.bounds.minX && box.maxX < input.bounds.maxX && box.minY > input.bounds.minY && box.maxY < input.bounds.maxY);
			assert(![...input.wires, ...input.bodies].some(b => intersects(b, box)));
			const ends = [line[i].join(), line[i + 1].join()];
			for (const { x, y } of input.pins) {
				if (intersects(box, { minX: x, minY: y, maxX: x, maxY: y }))
					assert((!i && ends[0] === [x, y].join()) || (refs.length === 2 && i === line.length - 2 && ends[1] === [x, y].join()));
			}
			for (const prev of occupied) {
				if (!intersects(prev.box, box))
					continue;
				assert.equal(name, prev.name);
				assert(ends.some(e => prev.ends.includes(e)), 'no crossing or mid-segment contact');
				assert.equal(Math.max(box.minX, prev.box.minX), Math.min(box.maxX, prev.box.maxX));
				assert.equal(Math.max(box.minY, prev.box.minY), Math.min(box.maxY, prev.box.maxY));
			}
			occupied.push({ box, name, ends });
			for (const e of ends)
				degree.set(e, (degree.get(e) || 0) + 1);
		}
	}
	assert([...degree.values()].every(n => n <= 3));
	return routes;
}

assert.deepEqual(run(pair)[0].line, [[10, 50], [90, 50]]);
const fractional = [stub('A.1', -165.75, -75.625, 5, 0), stub('B.2', -65.5, -75.625, -5, 0)];
const shifted = run(fractional, { bounds: { minX: -200, minY: -100, maxX: -50, maxY: -50 } });
assert.deepEqual(shifted[0].line, [[-165.75, -75.625], [-65.5, -75.625]], 'do not round pin coordinates');
assert.deepEqual(run([left, stub('D.1', 90, 110, 0, -10)])[0].line, [[10, 50], [90, 50], [90, 110]]);
assert.equal(run([left, stub('D.1', 90, 110, -10, 0)])[0].line.length, 4, 'Z');
assert.equal(run([left, stub('D.1', 90, 50, 10, 0)])[0].line.length, 6, 'avoid folding back onto a stub');
assert.equal(run([left, { ...right, name: 'VIN' }]).filter(r => r.direct).length, 0);
assert.equal(run([left])[0].direct, false);

for (const obstacle of [
	{ bodies: [{ ...wall, minY: 25, maxY: 65 }] },
	{ wires: [{ ...wall, minX: 55, maxY: 50 }] },
	{ pins: [{ x: 50, y: 50.2 }] },
]) {
	const route = run(pair, obstacle)[0];
	assert(route.direct && route.line.length > 2, 'detour, even at a wire endpoint or near a pin');
}
assert(run(pair, { wires: [wall] }).every(r => !r.direct));
assert(run(pair, { bodies: [{ ...wall, minY: 0.4, maxY: 149.6 }] }).every(r => !r.direct), 'no squeezing around frame');
const reserved = run([...pair, stub('Q.1', 45, 40, 0, 20, 'VEE')]);
assert(reserved[0].direct && reserved[0].line.length > 2 && !reserved[1].direct, 'reserve unprocessed stubs');
const crossing = run([...pair, stub('Q.1', 45, 20, 0, 10, 'VEE'), stub('Q.2', 45, 100, 0, -10, 'VEE')]);
assert(crossing[0].direct && crossing[1].direct && crossing[1].line.length > 2, 'reserve committed routes');

const tree = run([...pair, top, stub('R.2', 80, 10, 0, 10)]);
assert.deepEqual(tree.map(t => t.refs.length), [2, 1, 1]);
assert(tree.every(t => t.direct));
assert.deepEqual(tree[0].line, [[10, 50], [20, 50], [80, 50], [90, 50]], 'retain collinear junctions');
const partial = run([...pair, top], { wires: [wall] });
assert.deepEqual(partial.map(t => t.refs), [[left.ref, top.ref], [right.ref]]);
assert(!partial[1].direct);
const existing = pair.map(t => ({ ...t, line: [], existing: 'wire-1' }));
assert.deepEqual(run(existing), []);
assert.deepEqual(run([...existing, top], { wires: segments(tree[0]) }).map(r => r.direct), [false], 'retry does not tap an existing route');
const retry = run([...existing, stub('D.1', 20, 10, 0, 5), top], { wires: segments(tree[0]) });
assert(retry[0].direct && retry[0].line.length > 2, 'retry goes around existing vertices');

for (const bad of [stub('U.7', 10, 10, 0, 0), stub('U.7', 10, 10, 1, 1), stub('U.7', 10, 10, NaN, 0)])
	assert.throws(() => run([bad]), /U.7/);
// 引出线越出模块框/图页时仍保留为具名短线并先完成绘制，不再作为硬错误阻止整次生成。
const overflowTrace = stub('U.8', 10, 10, -10, 0);
const overflowRoutes = routeCircuit({ traces: [overflowTrace], bounds, bodies: [], wires: [], pins: [{ x: 10, y: 10 }] });
assert.equal(overflowRoutes.length, 1);
assert.equal(overflowRoutes[0].direct, false);
assert.deepEqual(overflowRoutes[0].line, overflowTrace.line, 'out-of-frame stub must be preserved for drawing');
const dense = Array.from({ length: 300 }, (_, i) => stub(`J.${i}`, 10, 5 + i * 5, 5, 0));
assert(run(dense, { bounds: { ...bounds, maxY: 1510 } }).every(t => !t.direct), 'bounded dense fallback');
assert(run(pair, { pins: Array.from({ length: 2050 }, (_, i) => ({ x: 60 + i % 50, y: 70 + Math.floor(i / 50) })) }).every(t => !t.direct));
for (let i = 0; i < 30; i++) {
	const traces = Array.from({ length: 12 }, (_, j) => stub(`P.${j}`, j % 2 ? 140 : 10, 10 + j * 10, j % 2 ? -5 : 5, 0, `N${(i + j * j) % 5}`));
	run(traces, { bodies: [{ minX: 35 + i, maxX: 80, minY: i * 2, maxY: 65 + i * 2 }] });
}
console.log('Circuit router: straight/L/Z, obstacle and pin clearance, reserved stubs, explicit branches, partial fallback, retry, bounds and dense geometry passed');
