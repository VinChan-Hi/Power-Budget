import type { NodeCircuitPlan } from '../src/flow/node-circuit';
import type { FlowNode } from '../src/flow/types';
import assert from 'node:assert/strict';
import { circuitLayout } from '../src/flow/circuit-layout';

const node: FlowNode = { id: 'n', title: '模块', x: 0, y: 0, role: 'convert' };
const frame = { minX: -500, minY: -320, maxX: 500, maxY: 320 };
const primary = { id: 'main', name: 'U', supplierId: 'C123', role: 'primary' as const };
const build = (functions: string[], template?: NodeCircuitPlan['template']) => {
	const support = functions.map((fn, i) => ({ id: `p${i}`, name: 'P', role: 'support' as const, supplierId: 'C456', function: fn }));
	const plan: NodeCircuitPlan = { nodeId: node.id, template, parts: [...support, primary] };
	const parts = plan.parts.map(p => ({ ...p, primitiveId: '', anchor: { x: 0, y: 0 }, box: { minX: -20, maxX: 20, minY: -20, maxY: 20 } }));
	return { plan, parts, layout: circuitLayout(node, plan) };
};

const ldo = build(['outputCap', 'inputCap', 'feedback'], 'ldo');
assert.equal(ldo.layout.template, 'ldo');
assert(ldo.layout.locate(frame, [], ldo.parts));
const [output, input, fb, main] = ldo.parts;
assert.deepEqual(main.anchor, { x: 0, y: 0 });
assert(input.anchor.x < 0 && output.anchor.x > 0 && fb.anchor.y < 0);
assert.equal(circuitLayout({ ...node, title: 'STM32' }, ldo.plan).template, 'ldo', 'explicit template wins');
const buck = build(['outputCap', 'feedback', 'inputCap', 'inductor'], 'auto');
assert.equal(buck.layout.template, 'buck');
assert(buck.layout.locate(frame, [], buck.parts));
const [cout, divider, cin, coil] = buck.parts;
assert(cin.anchor.x < 0 && coil.anchor.x > 0 && coil.anchor.x < cout.anchor.x && divider.anchor.y < 0);
const mcu = build(['debug', 'crystal', 'reset', 'decoupling', 'decoupling']);
assert.equal(mcu.layout.template, 'mcu');
assert(mcu.layout.locate(frame, [], mcu.parts));
const [debug, xtal, reset, dec] = mcu.parts;
assert(debug.anchor.x > 0 && xtal.anchor.x < 0 && reset.anchor.y < 0 && dec.anchor.y > 0);
assert(Math.hypot(dec.anchor.x, dec.anchor.y) <= 150);
for (const p of mcu.parts) {
	for (const q of mcu.parts) {
		if (p !== q)
			assert(Math.abs(p.anchor.x - q.anchor.x) > 136 || Math.abs(p.anchor.y - q.anchor.y) > 136);
	}
}
const generic = build(['unknown']);
assert.equal(generic.layout.template, 'generic');
assert.equal(circuitLayout({ ...node, description: '降压转换器' }, generic.plan).template, 'buck');
for (const title of ['升降压 1-12V', 'Buck-Boost', '升压电路', 'TPS55288'])
	assert.equal(circuitLayout({ ...node, title }, buck.plan).template, 'generic');
const inferred = build(['', ''], 'ldo');
inferred.plan.parts[0].prefix = inferred.plan.parts[1].prefix = 'C';
inferred.plan.nets = [{ name: 'VBAT', kind: 'power', pins: ['p0.1'] }, { name: 'VDD', kind: 'power', pins: ['p1.1'] }];
assert(circuitLayout({ ...node, binding: { vin: 'VBAT', vout: 'VDD' } }, inferred.plan).locate(frame, [], inferred.parts));
assert(inferred.parts[0].anchor.x < 0 && inferred.parts[1].anchor.x > 0);
assert.equal(circuitLayout({ ...node, title: '低压差稳压器' }, generic.plan).template, 'ldo');
assert.equal(circuitLayout(node, { nodeId: 'n', parts: [{ ...primary, name: 'STM32G030' }] }).template, 'mcu');
const fixed = generic.parts[1];
fixed.primitiveId = 'existing';
fixed.box = { minX: -490, minY: 260, maxX: -450, maxY: 300 };
fixed.anchor = { x: -470, y: 280 };
const obstacle = { minX: -440, maxX: -220, minY: -320, maxY: 320 };
assert(generic.layout.locate(frame, [obstacle], generic.parts));
assert.deepEqual(fixed.anchor, { x: -470, y: 280 });
assert(generic.parts[0].anchor.x > obstacle.maxX + 68);
assert(!generic.layout.locate(frame, [frame], generic.parts), 'no room');
assert(!generic.layout.locate({ ...frame, minX: -300 }, [], generic.parts), 'fixed part outside frame');
console.log('Circuit layout: explicit and inferred templates, relative placement, spacing, obstacles and fixed parts passed');
