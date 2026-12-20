import type { NodeCircuitPlan } from '../src/flow/node-circuit';
import type { FlowGraph } from '../src/flow/types';
import assert from 'node:assert/strict';
import { chatWithAi } from '../src/flow/ai';
import { executeAiToolCall } from '../src/flow/ai-tools';
import { projectDesignContext } from '../src/flow/design-context';
import { validateDesignPlan } from '../src/flow/design-plan';
import { buildPowerTreeIR } from '../src/flow/semantic';

const graph: FlowGraph = {
	nodes: [
		{ id: 'source', title: '电源', role: 'positive', x: 10, y: 20, power: { outputVoltage: 5 } },
		{ id: 'a', title: '主控', role: 'process', x: 30, y: 40, coreComponent: 'CHIP', supplierId: 'C1', svg: 'secret-svg', binding: { gndNet: 'GND', primitiveId: 'secret-id' } },
		{ id: 'b', title: '传感器', role: 'process', x: 150, y: 40, binding: { gndNet: 'GND' } },
		{ id: 'other', title: 'secret-other', role: 'process', x: 300, y: 40 },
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
assert.throws(() => validateDesignPlan(graph, [{ ...plan, nets: plan.nets!.slice(0, -1) }, peer], 'circuit'), /两端命名/);
assert.throws(() => validateDesignPlan(graph, [{ ...plan, nets: plan.nets!.slice(1) }], 'circuit'), /电源端口/);
assert.throws(() => validateDesignPlan(graph, [plan], 'cores'), /布线/);
assert.throws(() => validateDesignPlan(graph, [{ ...plan, parts: [{ ...plan.parts[0], supplierId: 'C666' }] }], 'circuit'), /已选核心/);
assert.throws(() => validateDesignPlan({ ...graph, edges: [...graph.edges, { from: 'other', to: 'a' }] }, [plan], 'circuit'), /未决/);
const payload = { contextType: 'fullAccess', designScope: 'selected', selectedNodeIds: ['a'], flowchart: graph, schematic: { snapshot: { wires: ['secret-wire'] } }, referenceCases: ['secret-case'] };
const whole = projectDesignContext({ ...payload, designScope: 'tree' }).flowchart;
assert.equal(whole.nodes.length, 4);
assert.doesNotMatch(JSON.stringify(whole), /secret-(id|path|svg)/);
assert.throws(() => projectDesignContext({ ...payload, selectedNodeIds: ['absent'] }), /重新选择/);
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
assert(!sent.flowchart.nodes && !sent.schematic && !sent.referenceCases);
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
		coreReselection: [{ nodeId: 'a', id: 'core', mode: 'custom', query: 'STM32G474', previous: ['CHIP'], matches: [{ name: 'NEXT', supplierId: 'C9' }], original: [{ name: 'CHIP', supplierId: 'C1' }] }],
	},
});
const retryRequest = JSON.parse(request);
const retrySystem = retryRequest.messages[0].content;
const retryContext = JSON.parse(retrySystem.split('## 当前上下文（JSON）\n').pop());
assert(retrySystem.includes('本轮是核心器件重新选型') && retrySystem.includes('coreReselection'));
assert.equal(retryContext.coreReselection[0].query, 'STM32G474');
assert.equal(retryContext.coreReselection[0].original, undefined, 'old candidates must not overwrite accepted work');
assert.equal(retryContext.flowchart.tasks.length, 1);
assert(!retryContext.schematic);
console.log('Design plan: scoped AI request, pin lookup, shared supply, signal interfaces and rejection checks passed');
