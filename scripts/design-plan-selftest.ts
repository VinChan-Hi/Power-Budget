import type { NodeCircuitPlan } from '../src/flow/node-circuit';
import type { FlowGraph } from '../src/flow/types';
import assert from 'node:assert/strict';
import { chatWithAi } from '../src/flow/ai';
import { executeAiToolCall } from '../src/flow/ai-tools';
import { projectDesignContext } from '../src/flow/design-context';
import { checkCircuitProposalPorts, validateDesignPlan, validatePortBindings } from '../src/flow/design-plan';
import { buildPowerTreeIR } from '../src/flow/semantic';

const graph: FlowGraph = {
	nodes: [
		{ id: 'source', title: '电源', role: 'positive', x: 10, y: 20, power: { outputVoltage: 5 } },
		{ id: 'a', title: '主控', role: 'process', x: 30, y: 40, coreComponent: 'CHIP', supplierId: 'C1', svg: 'secret-svg', binding: { gndNet: 'GND', primitiveId: 'secret-id' } },
		{ id: 'b', title: '传感器', role: 'process', x: 150, y: 40, binding: { gndNet: 'GND' } },
		{ id: 'other', title: '未选中且未绑定', role: 'process', x: 300, y: 40, binding: { designNotes: '预留 1.8V IO' } },
	],
	edges: [{ from: 'source', to: 'a' }, { from: 'source', to: 'b' }, { from: 'a', to: 'b', layer: 'signal', signal: { protocol: 'i2c' }, geometry: { d: 'secret-path' } }],
};
const ir = buildPowerTreeIR(graph, ['a']);
const power = ir.rails[0].net!;
const prefix = ir.signals[0].netPrefix;
const plan: NodeCircuitPlan = {
	nodeId: 'a',
	parts: [{ id: 'core', name: 'CHIP', supplierId: 'C1', role: 'primary' }],
	nets: [
		{ name: power, pins: ['core.1'], kind: 'power' },
		{ name: 'GND', pins: ['core.2'], kind: 'ground' },
		{ name: `${prefix}_SCL`, pins: ['core.3'], kind: 'signal' },
		{ name: `${prefix}_SDA`, pins: ['core.4'], kind: 'signal' },
	],
};
const peer = { ...plan, nodeId: 'b' };
validateDesignPlan(graph, [plan, peer], 'circuit');
validateDesignPlan(graph, [{ ...plan, parts: [{ ...plan.parts[0], name: '库显示别名' }] }, peer], 'circuit');
validateDesignPlan(graph, [plan, peer], 'circuit', ['a', 'b']);
assert.throws(() => validateDesignPlan(graph, [plan, peer], 'circuit', ['a']), /未选中节点只读/);
assert.throws(() => validateDesignPlan(graph, [plan], 'circuit', []), /所选节点/);
assert.throws(() => validateDesignPlan(graph, [{ ...plan, nets: plan.nets!.slice(0, -1) }, peer], 'circuit'), /两端命名/);
assert.throws(() => validateDesignPlan(graph, [{ ...plan, nets: plan.nets!.slice(0, 2) }], 'circuit'), error => {
	const message = String((error as Error)?.message || error);
	return message.includes('信号接口 a → b') && message.includes(prefix) && message.includes('未给出匹配的 signal 网')
		&& message.includes('kind:"signal"') && message.includes('对端本轮未纳入方案') && message.includes('不要用 local/power/ground');
});
assert.throws(() => validateDesignPlan(graph, [{ ...plan, nets: plan.nets!.slice(1) }], 'circuit'), /电源端口/);
assert.throws(() => validateDesignPlan(graph, [plan], 'cores'), /布线/);
assert.throws(() => validateDesignPlan(graph, [{ ...plan, parts: [{ ...plan.parts[0], supplierId: 'C666' }] }], 'circuit'), /已选核心/);
assert.throws(() => validateDesignPlan({ ...graph, edges: [...graph.edges, { from: 'other', to: 'a' }] }, [plan], 'circuit'), /未决/);
// 自动绘制允许结构安全但电气待补全的草案；完整性在写入后报告，不能把模型挡在生成之前。
const withoutGround = { ...plan, nets: plan.nets!.filter(net => net.kind !== 'ground') };
assert.throws(() => validateDesignPlan(graph, [withoutGround], 'circuit'), /缺少参考地|电源端口/);
validateDesignPlan(graph, [withoutGround], 'circuit', undefined, { allowIncomplete: true });
assert.throws(() => validateDesignPlan(graph, [{ ...withoutGround, nets: [{ ...withoutGround.nets[0], pins: ['absent.1'] }] }], 'circuit', undefined, { allowIncomplete: true }), /不属于方案器件/);
assert.throws(() => validateDesignPlan(graph, [{ ...withoutGround, parts: [{ ...withoutGround.parts[0], supplierId: 'C666' }] }], 'circuit', undefined, { allowIncomplete: true }), /已选核心/);

const pair: FlowGraph = {
	nodes: [
		{ id: 'pos', role: 'positive', title: '电池正极', x: 0, y: 0, binding: { vout: 'BAT+', gndNet: 'BAT_NEG', pairedNegativeId: 'neg', pinOut: '1', pinGnd: '2' } },
		{ id: 'neg', role: 'negative', title: '电池负极', x: 0, y: 400, binding: { portOnly: true } },
		{ id: 'load', role: 'convert', title: '隔离电源', x: 0, y: 140, binding: { returnNet: 'bat_neg', gndNet: 'PGND' } },
	],
	edges: [{ from: 'pos', to: 'load' }, { from: 'load', to: 'neg' }],
};
const sourcePlan: NodeCircuitPlan = {
	nodeId: 'pos', parts: [{ id: 'J', name: 'CONN', supplierId: 'C1', role: 'primary' }],
	nets: [{ name: 'BAT+', kind: 'power', pins: ['J.1'] }, { name: 'BAT_NEG', kind: 'ground', pins: ['J.2'] }],
};
const loadPlan: NodeCircuitPlan = {
	nodeId: 'load', parts: plan.parts,
	nets: [{ name: 'BAT+', kind: 'power', pins: ['core.1'] }, { name: 'PGND', kind: 'ground', pins: ['core.2'] }, { name: 'BAT_NEG', kind: 'return', pins: ['core.3'] }],
};
validatePortBindings(graph); // 普通旧图、未决节点不误报
validatePortBindings(pair);
validateDesignPlan(pair, [sourcePlan, loadPlan], 'circuit');
validateDesignPlan(pair, [{ ...sourcePlan, nets: [] }], 'cores');
assert.throws(() => validateDesignPlan(pair, [sourcePlan], 'circuit', ['neg']), /只读/);
assert.throws(() => validateDesignPlan(pair, [{ ...sourcePlan, nodeId: 'neg' }], 'circuit', ['neg']), /不是可设计/);
assert.throws(() => validateDesignPlan(pair, [{ ...sourcePlan, nets: sourcePlan.nets!.map((n, i) => ({ ...n, pins: [i ? 'J.1' : 'J.2'] })) }], 'circuit'), /共享连接器/);
assert.throws(() => validateDesignPlan(pair, [{ ...loadPlan, nets: loadPlan.nets!.slice(0, 2) }], 'circuit'), /未连接输入回流/);
const invalidReturn = (net: Partial<NonNullable<NodeCircuitPlan['nets']>[number]>) => ({ ...loadPlan, nets: [...loadPlan.nets!.slice(0, 2), { ...loadPlan.nets![2], ...net }] });
assert.throws(() => validateDesignPlan(pair, [invalidReturn({ kind: 'local' })], 'circuit'), /网络类型/);
assert.throws(() => validateDesignPlan(pair, [invalidReturn({ name: 'OTHER' })], 'circuit'), /输入回流/);
assert.throws(() => validateDesignPlan(pair, [invalidReturn({ pins: [] })], 'circuit'), /没有引脚/);
assert.throws(() => validateDesignPlan(pair, [invalidReturn({ pins: ['absent.1'] })], 'circuit'), /不属于方案器件/);
assert.throws(() => validateDesignPlan(pair, [invalidReturn({ pins: ['core.2'] })], 'circuit'), /重复分配/);
const changed = (index: number, update: FlowGraph['nodes'][number]['binding']) => ({
	...pair, nodes: pair.nodes.map((n, i) => i === index ? { ...n, binding: { ...n.binding, ...update } } : n),
});
assert.throws(() => validateDesignPlan(changed(2, { returnNet: undefined }), [loadPlan], 'circuit'), /未声明/);
assert.throws(() => validatePortBindings(changed(2, { gndNet: 'BAT_NEG' })), /本地参考地/);
assert.throws(() => validatePortBindings(changed(2, { returnNet: 'GND' })), /唯一上游/);
assert.throws(() => validatePortBindings(changed(2, { vout: 'bat_neg' })), /电源/);
assert.throws(() => validatePortBindings(changed(2, { portOnly: true })), /仅端口/);
assert.throws(() => validatePortBindings(changed(0, { pinOut: '2' })), /不同的真实引脚号/);
assert.throws(() => validatePortBindings(changed(0, { pairedNegativeId: 'load' })), /负极/);
assert.throws(() => validatePortBindings(changed(0, { portOnly: true })), /仅端口/);
assert.throws(() => validatePortBindings(changed(1, { gndNet: 'PGND' })), /与负极一致/);
assert.throws(() => validatePortBindings(changed(1, { circuit: { primitiveIds: ['old-jack'] } })), /已有独立绑定/);
assert.throws(() => validatePortBindings({ ...pair, nodes: [...pair.nodes, { ...pair.nodes[0], id: 'pos2' }] }), /占用/);
assert.throws(() => validatePortBindings({ ...pair, edges: [...pair.edges, { from: 'pos2', to: 'load' }], nodes: [...pair.nodes, { ...pair.nodes[0], id: 'pos2', binding: { gndNet: 'BAT_NEG' } }] }), /唯一上游/);
assert.throws(() => validateDesignPlan(changed(0, { pairedNegativeId: undefined, portOnly: true }), [sourcePlan], 'circuit'), /仅端口/);
validateDesignPlan(changed(0, { pairedNegativeId: undefined, name: 'CONN' }), [sourcePlan], 'circuit');

const payload = { contextType: 'fullAccess', designScope: 'selected', selectedNodeIds: ['a'], flowchart: graph, schematic: { snapshot: { wires: ['secret-wire'] } }, referenceCases: ['secret-case'] };
const whole = projectDesignContext({ ...payload, designScope: 'tree' }).flowchart;
assert.equal(whole.nodes.length, 4);
assert.equal(whole.nodes[1].bound, true);
assert.equal(whole.nodes[1].selected, true);
assert.equal(whole.nodes[3].selected, false);
assert.equal(whole.nodes[3].readOnly, false);
assert.equal(projectDesignContext({ ...payload, designScope: 'tree', contextType: 'schematicFlow' }).flowchart.nodes[0].bound, undefined);
assert.doesNotMatch(JSON.stringify(whole), /secret-(id|path|svg)/);
assert.throws(() => projectDesignContext({ ...payload, selectedNodeIds: ['absent'] }), /重新选择/);
const multi = projectDesignContext({ ...payload, selectedNodeIds: ['a', 'b'], flowchart: { ...graph,
	nodes: graph.nodes.map(n => ({ ...n, calc: { delivered: 1, voltage: [5, 5], current: { primitiveId: 'secret-calc' } } })),
	budget: [{ sourceId: 'source', messages: ['余量 1 W', { x: 'secret-calc' }], svg: 'secret-budget' }],
} }).flowchart;
assert.deepEqual(multi.tasks.map((t: any) => t.nodeId), ['a', 'b']);
assert.deepEqual(multi.nodes.map((n: any) => [n.id, n.selected, n.bound, n.readOnly]), [
	['source', false, false, true], ['a', true, true, false], ['b', true, false, false], ['other', false, false, true],
]);
assert.deepEqual(multi.nodes[3].calc.voltage, [5, 5]);
assert.deepEqual(multi.budget[0].messages, ['余量 1 W']);
assert.doesNotMatch(JSON.stringify(multi), /secret-/);
assert.equal(projectDesignContext({ ...payload, contextType: 'agentFlow' }).flowchart.nodes, undefined);
assert.throws(() => projectDesignContext({ ...payload, coreReselection: [{ nodeId: 'b', id: 'core' }] }), /超出所选/);
let request = '';
const bad = '```powerbudget-schematic-action\n{"action":"generate"}\n```';
let modelReply = bad;
(globalThis as any).eda = {
	sys_Storage: { getExtensionUserConfig: (key: string) => key === 'powerBudget.ai' ? { apiKey: 'mock', model: 'mock', baseUrl: 'https://example.test' } : undefined },
	sys_ClientUrl: { request: async (_url: string, _method: string, body: string) => {
		request = body;
		return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: modelReply } }] }) };
	} },
	lib_Device: { search: () => [{ name: 'CHIP', supplierId: 'C1', libraryUuid: 'L', symbol: { uuid: 'sym', libraryUuid: 'L' } }] },
	lib_Symbol: { getGeometry: () => ({ pins: [{ pinNumber: '1', pinName: 'VIN', x: 999, y: 777 }] }) },
};
const reply = await chatWithAi({ context: payload, messages: [{ role: 'assistant', content: '```powerbudget-flow\n{"secret-history":true}\n```' }, { role: 'user', content: '补绘选中节点' }] });
assert.doesNotMatch(reply.content, /```/);
assert.doesNotMatch(request, /secret-/);
const system = JSON.parse(request).messages[0].content;
const sent = JSON.parse(system.split('## 当前上下文（JSON）\n').pop());
assert.equal(sent.flowchart.tasks.length, 1);
assert.equal(sent.flowchart.tasks[0].ports.inputs[0].net, power);
assert.equal(sent.flowchart.nodes.length, 4);
assert.equal(sent.flowchart.nodes[3].binding.designNotes, '预留 1.8V IO');
assert.equal(sent.flowchart.edges.length, 3);
assert.equal(sent.flowchart.signals[0].netPrefix, prefix);
assert(!sent.schematic && !sent.referenceCases);
assert.doesNotMatch(JSON.stringify(sent), /"(?:x|y|geometry|position|svg|primitiveId)":/);
const tool = { tool: 'devicePins', arguments: { supplierId: 'C1' } };
const pins = await executeAiToolCall(tool, null);
assert(pins.ok && JSON.stringify(pins.data).includes('VIN') && !JSON.stringify(pins.data).includes('999'));
assert(!(await executeAiToolCall(tool, null, { deviceSearch: false })).ok);
modelReply = '```powerbudget-schematic-action\n{"format":"power-budget-schematic-action","version":1,"action":"cores","coreChoices":[{"nodeId":"a","id":"core","label":"主控","options":[{"name":"NEXT","supplierId":"C9"}]}]}\n```';
await chatWithAi({
	messages: [{ role: 'user', content: '请按 STM32G474 重新选型' }],
	context: {
		contextType: 'fullAccess', designScope: 'selected', selectedNodeIds: ['a'], flowchart: graph,
		coreReselection: [{ nodeId: 'a', id: 'core', mode: 'custom', query: 'STM32G474', previous: ['CHIP'], matches: [{ name: 'NEXT', supplierId: 'C9', primitiveId: 'secret-match' }], original: [{ name: 'CHIP', supplierId: 'C1' }] }],
	},
});
const retryRequest = JSON.parse(request);
const retrySystem = retryRequest.messages[0].content;
const retryContext = JSON.parse(retrySystem.split('## 当前上下文（JSON）\n').pop());
assert(retrySystem.includes('本轮是核心器件重新选型') && retrySystem.includes('coreReselection'));
assert.equal(retryContext.coreReselection[0].query, 'STM32G474');
assert.equal(retryContext.coreReselection[0].original, undefined, 'old candidates must not overwrite accepted work');
assert.equal(retryContext.flowchart.tasks.length, 1);
assert.equal(retryContext.flowchart.nodes.length, 4);
assert.equal(retryContext.flowchart.nodes[3].readOnly, true);
assert.doesNotMatch(JSON.stringify(retryContext), /secret-/);
assert(!retryContext.schematic);

const filterGraph: FlowGraph = {
	nodes: [
		{ id: 'bat', role: 'positive', title: '电池', x: 0, y: 0, binding: { vout: 'BAT+', gndNet: 'BAT_NEG' } },
		{ id: 'infilt', role: 'process', title: '输入滤波 / 防反接', x: 100, y: 0, power: { processLoad: false }, binding: { returnNet: 'BAT_NEG', gndNet: 'PGND' } },
		{ id: 'load', role: 'convert', title: '升降压', x: 250, y: 0 },
	],
	edges: [{ from: 'bat', to: 'infilt' }, { from: 'infilt', to: 'load' }],
};
const filterPorts = buildPowerTreeIR(filterGraph, ['infilt']).tasks[0].ports;
assert.equal(filterPorts.outputs[0].net, 'FILTER');
const filterPlan = { nodeId: 'infilt', parts: [{ ...plan.parts[0] }], nets: [
	{ name: 'BAT+', kind: 'power', pins: ['core.1'] }, { name: 'BAT_NEG', kind: 'return', pins: ['core.2'] },
	{ name: 'VPROT', kind: 'local', pins: ['core.3', 'core.4'] },
] };
const fence = (modules: object[]) => `\`\`\`powerbudget-schematic-action\n${JSON.stringify({ action: 'circuit', modules })}\n\`\`\``;
const draft = fence([filterPlan]);
assert.deepEqual(checkCircuitProposalPorts(draft, filterGraph).issues, ['输入滤波 / 防反接：未连接电源输出端口 FILTER']);
assert.doesNotMatch(checkCircuitProposalPorts(draft, filterGraph).content, /VPROT|powerbudget/);
const complete = fence([{ ...filterPlan, nets: [...filterPlan.nets, { name: filterPorts.outputs[0].net, kind: 'power', pins: ['core.5'] }] }]);
assert.equal(checkCircuitProposalPorts(complete, filterGraph).content, complete);
modelReply = draft;
const blockedOutput = await chatWithAi({ context: { ...payload, flowchart: filterGraph, selectedNodeIds: ['infilt'] }, messages: [{ role: 'user', content: '补绘输入滤波' }] });
assert.match(JSON.parse(request).messages.at(-1).content, /草案未通过端口预检/);
assert.match(blockedOutput.content, /未连接电源输出端口 FILTER/);
assert.doesNotMatch(blockedOutput.content, /```powerbudget/);

// Automatic requests do not fall back to delete/redraw if a model emits the old action protocol.
const autoAnswers = [bad, '```powerbudget-schematic-action\n' + JSON.stringify({ format: 'power-budget-schematic-action', version: 1, action: 'circuit', modules: [plan, peer] }) + '\n```'];
const mock = (globalThis as any).eda;
mock.sys_ClientUrl.request = async (_url: string, _method: string, body: string) => {
	request = body;
	assert.ok(autoAnswers.length);
	return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: autoAnswers.shift() } }] }) };
};
const automatic = await chatWithAi({ autoTask: 'circuit', context: { ...payload, flowchart: graph, selectedNodeIds: ['a', 'b'] }, messages: [{ role: 'user', content: '请补绘选中节点' }] });
assert.equal(autoAnswers.length, 0);
assert.match(JSON.parse(request).messages[0].content, /自动绘图任务/);
assert.match(JSON.parse(request).messages.at(-1).content, /请修订本轮 circuit/);
assert.match(automatic.content, /"action":"circuit"/);
// 自动任务的参考地尚未确认时仍先写入；严格检查不再是生成前阻断项。
autoAnswers.push('```powerbudget-schematic-action\n' + JSON.stringify({ format: 'power-budget-schematic-action', version: 1, action: 'circuit', modules: [withoutGround] }) + '\n```');
const automaticIncomplete = await chatWithAi({ autoTask: 'circuit', context: { ...payload, flowchart: graph, selectedNodeIds: ['a'] }, messages: [{ role: 'user', content: '请补绘选中节点' }] });
assert.match(automaticIncomplete.content, /"action":"circuit"/);
assert.doesNotMatch(automaticIncomplete.content, /未写入/);
autoAnswers.push('没有可以安全改名的网络');
await chatWithAi({ autoTask: 'renameNets', context: { ...payload, flowchart: graph, designScope: 'tree', selectedNodeIds: [] }, messages: [{ role: 'user', content: '将连线标签改短' }] });
assert.match(JSON.parse(request).messages[0].content, /原位网络改名/);
console.log('Design plan: scoped AI request, pin lookup, shared supply, signal interfaces and rejection checks passed');
