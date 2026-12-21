import assert from 'node:assert/strict';
import { chatWithAi } from '../src/flow/ai';

const device = { name: 'EXAMPLE', uuid: 'dev', libraryUuid: 'lib', supplierId: 'C123', footprint: { name: 'SOIC-8' } };
const write = '```powerbudget-schematic-action\n{"format":"power-budget-schematic-action","action":"circuit","modules":[{"parts":[{"supplierId":"C123"}]}]}\n```';
const answers = [
	'```powerbudget-tool-call\n{"tool":"devicePins","arguments":{"supplierId":"C123"}}\n```',
	JSON.stringify([{ pin: '1', possibleFunction: '候选输出', alternative: '可能是供电脚', check: '查厂商该封装引脚表' }]),
	`供人工核对。\n${write}`,
];
let requests = 0;
(globalThis as any).eda = {
	lib_Device: { search: () => [device] },
	sys_Storage: { getExtensionUserConfig: () => ({ apiKey: 'mock', model: 'mock' }) },
	sys_ClientUrl: { request: async (_url: string, _method: string, body: string) => {
		const messages = JSON.parse(body).messages;
		if (++requests === 2) {
			assert.equal(messages.length, 2);
			assert.match(messages[1].content, /SOIC-8/);
			assert.doesNotMatch(JSON.stringify(messages), /私有历史/);
		}
		if (requests === 3)
			assert.match(JSON.stringify(messages), /候选输出/);
		return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: answers.shift() } }] }) };
	} },
};
const result = await chatWithAi({ context: { contextType: 'fullAccess' }, messages: [{ role: 'user', content: '私有历史；请试错，猜测引脚' }] });
assert.equal(requests, 3);
assert.equal(result.toolTrace?.[0].ok, false);
assert.match(result.content, /未生成可写入卡/);
assert.doesNotMatch(result.content, /```powerbudget-schematic-action/);
console.log('Pin hypothesis: isolated metadata, unverified tool result, unsafe write card blocked');
