import type { NodeCircuitPlan } from '../src/flow/node-circuit';
import type { FlowNode } from '../src/flow/types';
import assert from 'node:assert/strict';
import { circuitLayout, circuitPadding } from '../src/flow/circuit-layout';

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
			assert(Math.abs(p.anchor.x - q.anchor.x) > 2 * circuitPadding + 40 || Math.abs(p.anchor.y - q.anchor.y) > 2 * circuitPadding + 40);
	}
}
const generic = build(['unknown']);
assert.equal(generic.layout.template, 'generic');
assert.equal(circuitLayout({ ...node, description: '降压转换器' }, generic.plan).template, 'buck');
for (const title of ['升降压 1-12V', 'Buck-Boost', '升压电路', '反激', 'Flyback', 'SEPIC'])
	assert.equal(circuitLayout({ ...node, title }, buck.plan).template, 'generic');
for (const title of ['TPS55288', 'LM5176', '四开关升降压', '4-switch buck-boost', '四管降升压'])
	assert.equal(circuitLayout({ ...node, title }, buck.plan).template, 'buckboost');
for (const title of ['电池输入防反接（下游 Buck）', '共模电感滤波', 'Reverse polarity protection', 'Input filter'])
	assert.equal(circuitLayout({ ...node, title }, buck.plan).template, 'protection');
const filter = build(['']);
filter.plan.parts[0].prefix = 'L';
filter.plan.parts[0].name = '共模扼流圈';
assert.equal(circuitLayout(node, filter.plan).template, 'protection');
filter.plan.parts[0].function = 'inductor';
assert.equal(circuitLayout(node, filter.plan).template, 'protection');
assert.equal(circuitLayout({ ...node, description: '防反接后进入 Buck' }, filter.plan).template, 'protection');
assert.equal(circuitLayout(node, { ...filter.plan, template: 'generic' }).template, 'generic');
const front = build(['outputCap', 'commonModeChoke', 'gate', 'tvs', 'fuse', 'connector', 'inputCap']);
assert.equal(front.layout.template, 'protection');
assert(front.layout.locate(frame, [], front.parts));
const [out, cmc, gate, tvs, fuse, connector, bypass] = front.parts.map(p => p.anchor);
assert(connector.x < fuse.x && fuse.x < 0 && cmc.x > 0 && cmc.x < out.x);
assert(tvs.x === fuse.x && tvs.y < 0 && gate.y < 0 && bypass.y > 0);
const bridge = build(['inputHigh', 'inputLow', 'outputHigh', 'outputLow', 'inputBoot', 'outputBoot', 'inductor', 'feedback', 'sense', 'compensation', 'cin', 'cout']);
assert.equal(bridge.layout.template, 'buckboost');
const large = { ...frame, minY: -400, maxY: 400 };
assert(bridge.layout.locate(large, [], bridge.parts));
const [ih, il, oh, ol, ib, ob, inductor, feedback, sense, comp, bIn, bOut] = bridge.parts.map(p => p.anchor);
assert(ih.x === il.x && oh.x === ol.x && ih.x < inductor.x && inductor.x < oh.x);
assert(ib.y > ih.y && ih.y > il.y && ob.y > oh.y && oh.y > ol.y && inductor.y > 0);
assert(sense.x < 0 && feedback.x > 0 && comp.y < 0 && bIn.x < il.x && bOut.x > ol.x);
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
assert(generic.parts[0].anchor.x > obstacle.maxX + circuitPadding + 20);
assert(!generic.layout.locate(frame, [frame], generic.parts), 'no room');
assert(!generic.layout.locate({ ...frame, minX: -300 }, [], generic.parts), 'fixed part outside frame');
// 引脚与引出线端点要落在 5 单位栅格上，新器件的锚点必须已吸附（负坐标取余会得到 -0，取绝对值再比）。
for (const p of [...ldo.parts, ...buck.parts, ...mcu.parts, ...front.parts, ...bridge.parts, ...inferred.parts, generic.parts[0]]) {
	assert.equal(Math.abs(p.anchor.x % 5), 0, `${p.id}.x off grid`);
	assert.equal(Math.abs(p.anchor.y % 5), 0, `${p.id}.y off grid`);
}
// 最近的窄缝只有非格点位置时，必须改找远处空位；整框无合法格点时返回失败。
const corridor = { ...frame, minY: -56, maxY: 56 };
const leftWall = { ...corridor, maxX: -50 };
const rightWall = { ...corridor, minX: 53, maxX: 149 };
const narrow = build([], 'generic');
assert(narrow.layout.locate(corridor, [leftWall, rightWall], narrow.parts));
assert(narrow.parts[0].anchor.x >= 200, 'skip the off-grid gap and search a different free region');
assert.equal(Math.abs(narrow.parts[0].anchor.x % 5), 0);
const priorAnchor = { ...narrow.parts[0].anchor };
assert(!narrow.layout.locate(corridor, [leftWall, { ...rightWall, maxX: corridor.maxX }], narrow.parts), 'do not fall back to an off-grid position');
assert.deepEqual(narrow.parts[0].anchor, priorAnchor, 'failed layout must not change anchors');

// 符号边框可含文字带来的小数偏移；量化的是器件原点，不是外框中心。
const fractional = build([], 'generic');
fractional.parts[0].box = { minX: -20.3, maxX: 23.7, minY: -12.75, maxY: 14.25 };
const shiftedFrame = { minX: -301.3, maxX: -100.7, minY: -201.1, maxY: 0.9 };
assert(fractional.layout.locate(shiftedFrame, [], fractional.parts));
const { anchor, box } = fractional.parts[0];
assert.equal(Math.abs(anchor.x % 5), 0);
assert.equal(Math.abs(anchor.y % 5), 0);
assert(box.minX + anchor.x >= shiftedFrame.minX + circuitPadding + 5 && box.maxX + anchor.x <= shiftedFrame.maxX - circuitPadding - 5);
assert(box.minY + anchor.y >= shiftedFrame.minY + circuitPadding + 5 && box.maxY + anchor.y <= shiftedFrame.maxY - circuitPadding - 5);
assert(fractional.layout.locate(shiftedFrame, [], fractional.parts));
assert.deepEqual(fractional.parts[0].anchor, anchor, 'grid search must be deterministic');

// 网络端口样式：芯片左右留标签位，MCU 晶振在右、去耦与复位/调试件在下方。
const mcuPorts = build(['debug', 'crystal', 'reset', 'decoupling', 'decoupling']);
const portLayout = circuitLayout(node, mcuPorts.plan, { netports: true });
const portFrame = { minX: -700, minY: -500, maxX: 700, maxY: 500 };
assert(portLayout.locate(portFrame, [], mcuPorts.parts));
const legacySize = mcu.layout.preferredSize(mcu.parts);
const portSize = portLayout.preferredSize(mcuPorts.parts);
assert(portSize.w > legacySize.w + 80, 'netport styling reserves horizontal label space');
const [debugPort, xtalPort, resetPort, decPort] = mcuPorts.parts.map(part => part.anchor);
assert(xtalPort.x > 156, 'crystal sits to the right of the chip with label-safe gap');
assert(decPort.y < 0 && resetPort.y < 0 && debugPort.y < 0, 'decoupling, reset and debug parts stay below the chip');

// 输入/输出各两颗滤波电容时，同一侧槽位会上下排开；尺寸估算必须计入多件，否则 locate 失败后会溢出图框。
const ldoFilter = build(['inputCap', 'inputCap', 'outputCap', 'outputCap'], 'ldo');
const filterSize = ldoFilter.layout.preferredSize(ldoFilter.parts);
const ldoTwoCaps = build(['inputCap', 'outputCap'], 'ldo');
const twoCapSize = ldoTwoCaps.layout.preferredSize(ldoTwoCaps.parts);
assert(filterSize.h > twoCapSize.h + 100, 'stacked same-slot capacitors enlarge the preferred frame height');
const filterFrame = { minX: 0, minY: 0, maxX: 600, maxY: Math.ceil(filterSize.h / 10) * 10 };
assert(filterSize.w <= 600 && ldoFilter.layout.locate(filterFrame, [], ldoFilter.parts), 'same-slot filter capacitors fit the preferred frame');

// 已放器件即使不在格点上，也不能被本次布局擅自移动。
const existing = build(['inputCap'], 'ldo');
existing.parts[1].primitiveId = 'fixed-off-grid';
existing.parts[1].anchor = { x: 2.5, y: -1.25 };
existing.parts[1].box = { minX: -17.5, maxX: 22.5, minY: -21.25, maxY: 18.75 };
assert(existing.layout.locate(frame, [], existing.parts));
assert.deepEqual(existing.parts[1].anchor, { x: 2.5, y: -1.25 });
assert.equal(Math.abs(existing.parts[0].anchor.x % 5), 0);
assert.equal(Math.abs(existing.parts[0].anchor.y % 5), 0);
console.log('Circuit layout: templates, spacing, fixed parts, fractional bounds and constrained grid search passed');
