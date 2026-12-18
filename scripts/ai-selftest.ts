import { chatWithAi, getAiConfig, getAiHistory, getAiUserProfile, saveAiConfig, saveAiHistory } from '../src/flow/ai';

const storage = new Map<string, any>();
const requests: Array<{ url: string; method: string; data: string; options: any }> = [];
let responder: () => Promise<any> = async () => ({ ok: true, status: 200, text: async () => '{}' });
let environmentUser: any = { nickname: '测试昵称', username: 'test-username' };
let environmentOffline = false;

(globalThis as any).eda = {
	sys_Storage: {
		getExtensionUserConfig: (key: string) => storage.get(key),
		setExtensionUserConfig: async (key: string, value: any) => {
			storage.set(key, value);
			return true;
		},
	},
	sys_ClientUrl: {
		request: async (url: string, method: string, data: string, options: any) => {
			requests.push({ url, method, data, options });
			return responder();
		},
	},
	sys_Environment: {
		getUserInfo: () => environmentUser,
		isOfflineMode: () => environmentOffline,
	},
};

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

const initial = getAiConfig();
assert(initial.configured === false && initial.hasApiKey === false, 'initial config should be unconfigured');
assert(initial.baseUrl === 'https://api.deepseek.com', 'default base url should be DeepSeek');
assert(initial.model === 'deepseek-flash', 'default model should be deepseek-flash');
assert(!('apiKey' in initial), 'public config must not expose apiKey');

const saved = await saveAiConfig({ baseUrl: 'https://example.test/v1/', apiKey: 'sk-test', model: 'model-a' });
assert(saved.configured && saved.hasApiKey, 'saved config should be configured');
assert(saved.baseUrl === 'https://example.test/v1', 'base url should be normalized');
assert(!('apiKey' in saved), 'saved public config must not expose apiKey');
assert((storage.get('powerBudget.ai') as any).apiKey === 'sk-test', 'api key should be stored');

const updated = await saveAiConfig({ baseUrl: 'https://example.test/v1', apiKey: '', model: 'model-b' });
assert(updated.model === 'model-b' && updated.hasApiKey, 'blank key should preserve the stored key');
assert((storage.get('powerBudget.ai') as any).apiKey === 'sk-test', 'stored key should remain');

assert(getAiUserProfile().displayName === '测试昵称', 'profile should prefer the nickname');
environmentUser = { nickname: '   ', username: 'login-user' };
assert(getAiUserProfile().displayName === 'login-user', 'profile should fall back to username when nickname is empty');
environmentUser = {};
assert(getAiUserProfile().displayName === '用户', 'profile should fall back to 用户 when name is unavailable');
environmentOffline = true;
environmentUser = { nickname: '离线昵称', username: 'offline-user' };
const offlineProfile = getAiUserProfile();
assert(offlineProfile.displayName === '用户' && offlineProfile.offline, 'offline mode should always display 用户');
environmentOffline = false;

requests.length = 0;
responder = async () => ({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({ model: 'mock-model', choices: [{ message: { content: '测试回复' } }], usage: { total_tokens: 12 } }),
});
const context = { flowchartTitle: '测试', nodes: [{ id: 'n1', role: 'positive', title: '电池' }] };
const result = await chatWithAi({ messages: [{ role: 'user', content: '检查预算' }], context });
assert(result.content === '测试回复', 'assistant content should be extracted');
assert(requests.length === 1, 'one AI request should be made');
const req = requests[0];
assert(req.url === 'https://example.test/v1/chat/completions', `unexpected endpoint: ${req.url}`);
assert(req.method === 'POST', 'request should use POST');
assert(req.options.headers.Authorization === 'Bearer sk-test', 'authorization header should use stored key');
const body = JSON.parse(req.data);
assert(body.model === 'model-b', 'model should be sent');
assert(body.messages[0].role === 'system' && body.messages[0].content.includes('当前上下文'), 'system context should be included');
assert(body.messages[0].content.includes('referenceCases'), 'system prompt should mention built-in reference cases');
assert(body.messages[1].content === '检查预算', 'user message should be sent');
assert(!body.messages[0].content.includes('power-budget-flow-proposal'), 'normal chat should not include the agent drawing prompt');

requests.length = 0;
await chatWithAi({
	messages: [{ role: 'user', content: '帮我画一张 STM32 电源树' }],
	context: { contextType: 'agentFlow', nodes: [] },
	mode: 'agent',
});
assert(requests.length === 1, 'agent mode should make one chat request');
const agentSystem = JSON.parse(requests[0].data).messages[0].content;
assert(agentSystem.includes('分析与绘电源树模式') && agentSystem.includes('powerbudget-flow'), 'agent mode should include the drawing protocol');
assert(agentSystem.includes('groundGroups') && agentSystem.includes('processLoad'), 'agent prompt should include power-tree modeling rules');
assert(agentSystem.includes('默认建议使用地网络（非强制）') && agentSystem.includes('不要画地网络')
	&& agentSystem.includes('它不是硬性要求'), 'agent prompt should recommend but not force ground containers');
assert(!agentSystem.includes('默认强制使用地网络'), 'agent prompt should not force ground containers');
assert(agentSystem.includes('地网络到负极的汇总线') && agentSystem.includes('ground → negative')
	&& agentSystem.includes('未独立连到 negative'), 'agent prompt should explain optional ground → negative return aggregation');
assert(agentSystem.includes('一次列出最多 8 个相关问题') && agentSystem.includes('questions 数组'),
	'agent prompt should support multi-question batches');
assert(agentSystem.includes('修改当前流程图（参数 / 增枝 / 减枝）') && agentSystem.includes('不要只输出局部片段'),
	'agent prompt should support parameter edits and branch add/remove');
assert(agentSystem.includes('参考内置案例（referenceCases）') && agentSystem.includes('caseNumber 1–7')
	&& agentSystem.includes('参考案例7'), 'agent prompt should explain built-in reference cases');
assert(agentSystem.includes('信号方向是**弱约束**') && agentSystem.includes('双向代表双方互相通信')
	&& agentSystem.includes('单向代表单向通信、采集、控制') && agentSystem.includes('UART') && agentSystem.includes('CAN'),
	'agent prompt should explain weak signal-direction conventions');
assert(agentSystem.includes('连线走线与避障（必须遵守）') && agentSystem.includes('前方有节点必须绕行')
	&& agentSystem.includes('A(x1,y1) → B(x1,y2) → C(x3,y2)') && agentSystem.includes('15~20 px'),
	'agent prompt should require orthogonal obstacle-avoiding routes');
assert(agentSystem.includes('powerbudget-question') && agentSystem.includes('allowCustom')
	&& agentSystem.includes('power-budget-question'), 'agent prompt should include the structured question protocol');
assert(agentSystem.includes('## 当前上下文'), 'agent mode should still include the current context');
assert(JSON.stringify(JSON.parse(requests[0].data).messages).includes('帮我画一张 STM32 电源树'), 'agent user message should be sent');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context: { contextType: 'agentFlow', nodes: [] } });
assert(JSON.parse(requests[0].data).messages[0].content.includes('分析与绘电源树模式'), 'agentFlow context should activate agent drawing without an explicit mode');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '读取并修改原理图' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const fullAccessSystem = JSON.parse(requests[0].data).messages[0].content;
assert(fullAccessSystem.includes('完全权限模式') && fullAccessSystem.includes('powerbudget-schematic-action')
	&& fullAccessSystem.includes('"action": "modify"') && fullAccessSystem.includes('updateComponent')
	&& fullAccessSystem.includes('addNetFlag') && fullAccessSystem.includes('schematic.snapshot')
	&& fullAccessSystem.includes('"operations"'),
	'fullAccess context should include schematic read/modify protocols');
assert(fullAccessSystem.includes('分析与绘电源树模式') && fullAccessSystem.includes('powerbudget-flow'),
	'fullAccess should also allow flowchart proposals');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context: { contextType: 'schematicFlow', flowchart: {}, schematic: {} } });
const analysisOnlySystem = JSON.parse(requests[0].data).messages[0].content;
assert(analysisOnlySystem.includes('电源分析') && analysisOnlySystem.includes('schematic.snapshot')
	&& !analysisOnlySystem.includes('power-budget-flow-proposal')
	&& !analysisOnlySystem.includes('## 完全权限模式')
	&& !analysisOnlySystem.includes('"action": "modify"'),
	'schematicFlow should be a read-only power-analysis context');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context, mode: 'assistant' });
assert(!JSON.parse(requests[0].data).messages[0].content.includes('power-budget-flow-proposal'), 'assistant mode should stay analysis-only');

responder = async () => ({
	ok: false,
	status: 401,
	text: async () => JSON.stringify({ error: { message: 'Incorrect API key provided' } }),
});
let failure = '';
try {
	await chatWithAi({ messages: [{ role: 'user', content: 'hello' }] });
}
catch (error) {
	failure = String((error as any).message || error);
}
assert(failure.includes('401') && failure.includes('Incorrect API key provided'), 'HTTP errors should be surfaced');

storage.delete('powerBudget.ai');
responder = async () => ({ ok: true, status: 200, text: async () => '{}' });
let unconfigured = '';
try {
	await chatWithAi({ messages: [{ role: 'user', content: 'hello' }] });
}
catch (error) {
	unconfigured = String((error as any).message || error);
}
assert(unconfigured.includes('使用预算助手前请先配置'), 'unconfigured chat should be rejected with prompt');

const defaultSaved = await saveAiConfig({ apiKey: 'sk-default', model: '' });
assert(defaultSaved.baseUrl === 'https://api.deepseek.com' && defaultSaved.model === 'deepseek-flash',
	'blank base url/model should fall back to DeepSeek defaults');
assert(defaultSaved.configured, 'default model plus API key should configure the assistant');
storage.delete('powerBudget.ai');

const conversation = {
	id: 'conv-test-1',
	title: '测试历史对话',
	createdAt: '2026-12-16T00:00:00.000Z',
	updatedAt: '2026-12-16T00:00:00.000Z',
	contextType: 'schematicFlow',
	messages: [
		{ role: 'user', content: '检查预算' },
		{ role: 'assistant', content: '**结论**' },
	],
};
const historySaved = await saveAiHistory({ projectId: 'project-a', conversations: [conversation] });
assert(historySaved.length === 1 && historySaved[0].messages.length === 2, 'history should be saved');
assert(historySaved[0].contextType === 'schematicFlow', 'history context type should be preserved');
const historyRead = getAiHistory({ projectId: 'project-a' });
assert(historyRead.length === 1 && historyRead[0].title === '测试历史对话', 'history should be read back');
assert(historyRead[0].messages[1].content === '**结论**', 'history message content should be preserved');
assert(storage.has('powerBudget.aiHistory.project-a'), 'history should be stored under the project id');

const projectBConversation = { ...conversation, id: 'conv-test-b', title: '工程 B 的对话' };
await saveAiHistory({ projectId: 'project-b', conversations: [projectBConversation] });
assert(getAiHistory({ projectId: 'project-a' }).length === 1 && getAiHistory({ projectId: 'project-a' })[0].id === 'conv-test-1', 'project A history must not include project B');
assert(getAiHistory({ projectId: 'project-b' }).length === 1 && getAiHistory({ projectId: 'project-b' })[0].id === 'conv-test-b', 'project B history should be independent');
storage.set('powerBudget.aiHistory', [{ ...conversation, id: 'conv-legacy', title: '旧版未归属对话' }]);
assert(getAiHistory({ projectId: 'project-a' }).length === 1 && getAiHistory({ projectId: 'project-a' })[0].id === 'conv-test-1', 'legacy global history must not leak into a project');
assert(getAiHistory({}).length === 0, 'missing project id should not read legacy history');

const tooMany = Array.from({ length: 31 }, (_, index) => ({
	id: `conv-limit-${index}`,
	title: `对话 ${index}`,
	createdAt: '2026-12-16T00:00:00.000Z',
	updatedAt: '2026-12-16T00:00:00.000Z',
	messages: [{ role: 'user', content: 'hello' }],
}));
let historyLimitError = '';
try {
	await saveAiHistory({ projectId: 'project-a', conversations: tooMany });
}
catch (error) {
	historyLimitError = String((error as any).message || error);
}
assert(historyLimitError.includes('30'), 'history should reject more than 30 conversations');
assert(getAiHistory({ projectId: 'project-a' }).length === 1, 'failed history save should not overwrite stored history');

let historyMissingProjectError = '';
try {
	await saveAiHistory({ conversations: [conversation] });
}
catch (error) {
	historyMissingProjectError = String((error as any).message || error);
}
assert(historyMissingProjectError.includes('工程标识'), 'history save should require a project id');

console.log(JSON.stringify({ ok: true, saved, updated, result, failure, unconfigured, historyRead, historyLimitError, historyMissingProjectError }, null, 2));
