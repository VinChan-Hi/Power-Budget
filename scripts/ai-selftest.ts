import { chatWithAi, getAiCapabilities, getAiConfig, getAiHistory, getAiSkills, getAiUserProfile, normalizeAiCapabilities, saveAiConfig, saveAiHistory, saveAiSkills } from '../src/flow/ai';

const storage = new Map<string, any>();
const requests: Array<{ url: string; method: string; data: string; options: any }> = [];
let responder: (...args: any[]) => Promise<any> = async () => ({ ok: true, status: 200, text: async () => '{}' });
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
			return responder(url, method, data, options);
		},
	},
	sys_Environment: {
		getUserInfo: () => environmentUser,
		isOfflineMode: () => environmentOffline,
	},
	lib_Device: {
		search: async (keyword: string) => {
			if (!String(keyword).includes('TPS55288'))
				return [];
			return [{
				name: 'TPS55288',
				uuid: 'dev-tps55288',
				libraryUuid: 'lib-ti',
				symbol: { uuid: 'sym-tps55288', libraryUuid: 'lib-ti', name: 'TPS55288' },
				supplierId: 'C286257',
				manufacturer: 'Texas Instruments',
				description: '36V 16A Buck-Boost Converter',
				footprint: { name: 'VQFN-32' },
			}];
		},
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
assert(body.messages[0].content.includes('powerbudget-tool-call') && body.messages[0].content.includes('searchDevices')
	&& body.messages[0].content.includes('webSearch') && body.messages[0].content.includes('webFetch'),
	'system prompt should include component and web search tool protocol');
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
assert(agentSystem.includes('辅助电源拓扑与压差') && agentSystem.includes('压差 ≤ 2V') && agentSystem.includes('压差 > 2V')
	&& agentSystem.includes('7.4V→3.3V') && agentSystem.includes('DC-DC buck'),
	'agent prompt should require LDO only when voltage drop is at most 2V');
assert(agentSystem.includes('searchDevices') && agentSystem.includes('libraryUuid') && agentSystem.includes('不要为了凑绑定编造库 UUID'),
	'agent prompt should bind real library ids found through search');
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
assert(fullAccessSystem.includes('schematic.snapshot.page') && fullAccessSystem.includes('usable')
	&& fullAccessSystem.includes('Y 向上') && fullAccessSystem.includes('所有坐标必须落在 usable 内'),
	'fullAccess prompt should require reading schematic page bounds before placing');
assert(fullAccessSystem.includes('分析与绘电源树模式') && fullAccessSystem.includes('powerbudget-flow'),
	'fullAccess should also allow flowchart proposals');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context: { contextType: 'schematicFlow', flowchart: {}, schematic: {} } });
const analysisOnlySystem = JSON.parse(requests[0].data).messages[0].content;
assert(analysisOnlySystem.includes('仅电源分析') && analysisOnlySystem.includes('schematic.snapshot')
	&& !analysisOnlySystem.includes('power-budget-flow-proposal')
	&& !analysisOnlySystem.includes('## 完全权限模式')
	&& !analysisOnlySystem.includes('"action": "modify"'),
	'schematicFlow should be a read-only power-analysis context');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context, mode: 'assistant' });
assert(!JSON.parse(requests[0].data).messages[0].content.includes('power-budget-flow-proposal'), 'assistant mode should stay analysis-only');

// 自定义 Skill：配置导入、解析 frontmatter、仅在完全权限注入。
assert(getAiSkills().length === 0, 'skills should start empty');
const savedSkills = await saveAiSkills({
	skills: [{
		source: 'power-tree-helper/SKILL.md',
		content: [
			'---',
			'name: power-tree-helper',
			'description: >-',
			'  Review voltage drop and',
			'  propose a safe topology.',
			'---',
			'',
			'# Power Tree Helper',
			'When reviewing, calculate the LDO voltage drop and use SEARCH_DEVICE_FOR_BINDING.',
		].join('\n'),
	}],
});
assert(savedSkills.length === 1 && savedSkills[0].name === 'power-tree-helper'
	&& savedSkills[0].description === 'Review voltage drop and propose a safe topology.'
	&& savedSkills[0].chars === savedSkills[0].content.length
	&& !savedSkills[0].content.startsWith('---'), 'SKILL.md frontmatter should be parsed and stripped');
assert(getAiSkills().length === 1 && getAiSkills()[0].content.includes('SEARCH_DEVICE_FOR_BINDING'), 'saved skills should load back');
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '使用我的 Skill' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const skillSystem = JSON.parse(requests[0].data).messages[0].content;
assert(skillSystem.includes('用户导入的自定义 Skills') && skillSystem.includes('<imported_skills>')
	&& skillSystem.includes('power-tree-helper') && skillSystem.includes('SEARCH_DEVICE_FOR_BINDING')
	&& skillSystem.includes('仅完全权限模式启用'), 'fullAccess should include imported skills in system prompt');
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '不要使用 Skill' }], context: { contextType: 'schematicFlow' } });
const noSkillSystem = JSON.parse(requests[0].data).messages[0].content;
assert(!noSkillSystem.includes('<imported_skills>') && !noSkillSystem.includes('SEARCH_DEVICE_FOR_BINDING'),
	'non-fullAccess contexts must not receive imported skills');
await saveAiSkills({ skills: [] });
assert(getAiSkills().length === 0, 'skills should be removable');

// searchDevices → LIB_Device.search：工具调用块、回填结果、再次请求模型。
let searchRound = 0;
responder = async (url: string) => {
	if (!String(url).includes('/chat/completions'))
		return { ok: false, status: 500, text: async () => '' };
	searchRound++;
	const content = searchRound === 1
		? ['正在查元件库。', '```powerbudget-tool-call', JSON.stringify({ tool: 'searchDevices', arguments: { keyword: 'TPS55288', limit: 3 } }), '```'].join('\n')
		: '已找到 TPS55288（libraryUuid=lib-ti）。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mock-tool', choices: [{ message: { content } }] }) };
};
requests.length = 0;
const searchChat = await chatWithAi({ messages: [{ role: 'user', content: '帮我查 TPS55288 元件' }], context: { contextType: 'schematicFlow' } });
assert(searchChat.content === '已找到 TPS55288（libraryUuid=lib-ti）。', 'search tool loop should return final text without tool block');
assert(searchChat.toolTrace?.length === 1 && searchChat.toolTrace[0].tool === 'searchDevices' && searchChat.toolTrace[0].ok,
	'searchDevices tool should execute successfully');
const searchData = searchChat.toolTrace[0].data as any;
assert(searchData.results?.[0]?.name === 'TPS55288' && searchData.results[0].libraryUuid === 'lib-ti'
	&& searchData.results[0].symbolUuid === 'sym-tps55288' && searchData.results[0].supplierId === 'C286257',
	'searchDevices should map LIB_Device.search results with library/symbol ids');
assert(requests.length === 2, 'search tool loop should make one follow-up AI request');
const toolResultBody = JSON.parse(requests[1].data);
assert(toolResultBody.messages.some((message: any) => message.role === 'user'
	&& message.content.includes('TPS55288') && message.content.includes('lib-ti') && message.content.includes('symbolUuid')),
	'tool result should be fed back to the model as an internal message');

// webSearch → Bing RSS → webFetch → 网页正文；底层都走 sys_ClientUrl.request。
let webRound = 0;
const rss = '<?xml version="1.0"?><rss><channel><item><title>TPS55288 数据表</title>'
	+ '<link>https://www.ti.com/product/TPS55288</link>'
	+ '<description>36V 16A buck-boost converter &amp; datasheet</description></item></channel></rss>';
responder = async (url: string) => {
	if (String(url).includes('bing.com/search'))
		return { ok: true, status: 200, headers: { get: () => 'application/rss+xml' }, text: async () => rss };
	if (String(url).includes('www.ti.com/product/TPS55288'))
		return {
			ok: true,
			status: 200,
			headers: { get: () => 'text/html; charset=utf-8' },
			text: async () => '<html><head><title>TPS55288 Spec</title></head><body><h1>TPS55288</h1><p>Input voltage 2.7V to 36V.</p><script>alert("ignore")</script></body></html>',
		};
	if (!String(url).includes('/chat/completions'))
		return { ok: false, status: 500, text: async () => '' };
	webRound++;
	const content = webRound === 1
		? ['先联网搜索。', '```powerbudget-tool-call', JSON.stringify({ tool: 'webSearch', arguments: { query: 'TPS55288 datasheet', maxResults: 3 } }), '```'].join('\n')
		: webRound === 2
			? ['读取 TI 页面。', '```powerbudget-tool-call', JSON.stringify({ tool: 'webFetch', arguments: { url: 'https://www.ti.com/product/TPS55288' } }), '```'].join('\n')
			: '已查到 TI 页面：输入 2.7V–36V。来源：https://www.ti.com/product/TPS55288';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mock-web', choices: [{ message: { content } }] }) };
};
requests.length = 0;
const webChat = await chatWithAi({ messages: [{ role: 'user', content: '帮我查 TPS55288 的输入电压范围' }], context: { contextType: 'schematicFlow' } });
assert(webChat.content.includes('https://www.ti.com/product/TPS55288') && !webChat.content.includes('powerbudget-tool-call'),
	'web tool loop should return cited final answer');
assert(webChat.toolTrace?.length === 2 && webChat.toolTrace[0].tool === 'webSearch' && webChat.toolTrace[0].ok
	&& webChat.toolTrace[1].tool === 'webFetch' && webChat.toolTrace[1].ok,
	webChat.toolTrace?.[0]?.error || 'webSearch + webFetch tools should execute');
const webSearchData = webChat.toolTrace[0].data as any;
assert(webSearchData.engine === 'bing-rss' && webSearchData.results?.[0]?.url === 'https://www.ti.com/product/TPS55288'
	&& webSearchData.results[0].snippet.includes('buck-boost'), 'webSearch should parse Bing RSS results');
const webFetchData = webChat.toolTrace[1].data as any;
assert(webFetchData.title === 'TPS55288 Spec' && webFetchData.text.includes('2.7V to 36V')
	&& !webFetchData.text.includes('alert("ignore")'), 'webFetch should strip HTML/scripts and return readable text');
assert(requests.some(request => request.url.includes('bing.com/search') && request.url.includes(encodeURIComponent('TPS55288 datasheet'))),
	'webSearch should call sys_ClientUrl.request with the search query');
assert(requests.some(request => request.url === 'https://www.ti.com/product/TPS55288'), 'webFetch should call sys_ClientUrl.request with the target URL');
assert(requests.length === 5, 'web tool loop should make 3 AI + 2 network requests');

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

// 0.8.3：核心/可关闭能力、内置原理图 Skills、自定义 Skill 启停与宿主侧拦截。
const defaultCapabilities = getAiCapabilities();
assert(defaultCapabilities.deviceSearch && defaultCapabilities.webAccess && defaultCapabilities.schematicRead
	&& defaultCapabilities.schematicGenerate && defaultCapabilities.schematicModify,
	'all capabilities should default to enabled');
const dependencyCapabilities = normalizeAiCapabilities({ schematicRead: false, schematicModify: true, deviceSearch: false, webAccess: false });
assert(dependencyCapabilities.schematicRead === false && dependencyCapabilities.schematicModify === false
	&& dependencyCapabilities.deviceSearch === false && dependencyCapabilities.webAccess === false,
	'capability normalization should preserve flags and enforce modify → read dependency');

const cappedConfig = await saveAiConfig({
	apiKey: 'sk-test',
	model: 'model-b',
	capabilities: { deviceSearch: false, webAccess: false, schematicRead: true, schematicGenerate: false, schematicModify: true },
});
assert(cappedConfig.capabilities.deviceSearch === false && cappedConfig.capabilities.webAccess === false
	&& cappedConfig.capabilities.schematicGenerate === false && cappedConfig.capabilities.schematicRead === true
	&& cappedConfig.capabilities.schematicModify === true, 'capability settings should be saved in AI config');
const plainReply = () => Promise.resolve({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({ model: 'cap-model', choices: [{ message: { content: '已读取当前上下文。' } }] }),
});
responder = plainReply;
requests.length = 0;
await chatWithAi({
	messages: [{ role: 'user', content: '读一下原理图' }],
	context: { contextType: 'fullAccess', flowchart: { nodes: [] }, schematic: { snapshot: { page: { width: 1000, height: 800 } } } },
});
const capsSystem = JSON.parse(requests[0].data).messages[0].content;
assert(capsSystem.includes('## 当前能力开关') && capsSystem.includes('元件库搜索：关闭')
	&& capsSystem.includes('联网搜索与网页读取：关闭') && capsSystem.includes('从电源树放置器件/生成原理图：关闭')
	&& capsSystem.includes('修改原理图：开启') && capsSystem.includes('读取原理图的 AI 工作流：开启'),
	'capability status should be reflected in the system prompt');
assert(capsSystem.includes('## 内置 Skill：读取原理图的 AI 工作流') && capsSystem.includes('## 内置 Skill：修改原理图')
	&& !capsSystem.includes('## 内置 Skill：从电源树放置器件/生成原理图'),
	'builtin schematic Skills should be included/excluded by capability switches');
assert(!capsSystem.includes('**searchDevices**') && !capsSystem.includes('**webSearch**')
	&& !capsSystem.includes('**webFetch**') && !capsSystem.includes('powerbudget-tool-call'),
	'disabled tools should not be offered in the prompt');

const generateReply = [
	'准备生成到原理图。',
	'```powerbudget-schematic-action',
	JSON.stringify({ format: 'power-budget-schematic-action', version: 1, action: 'generate', title: '生成到原理图', summary: '测试' }),
	'```',
].join('\n');
responder = async () => ({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({ model: 'cap-model', choices: [{ message: { content: generateReply } }] }),
});
const blockedActionChat = await chatWithAi({
	messages: [{ role: 'user', content: '生成到原理图' }],
	context: { contextType: 'fullAccess', flowchart: { nodes: [] }, schematic: { snapshot: {} } },
});
assert(!blockedActionChat.content.includes('powerbudget-schematic-action') && blockedActionChat.content.includes('相关动作块已被忽略'),
	'disabled schematic generate action block should be filtered by host');

await saveAiConfig({
	apiKey: 'sk-test',
	model: 'model-b',
	capabilities: { deviceSearch: true, webAccess: true, schematicRead: false, schematicGenerate: true, schematicModify: true },
});
const readOffCaps = getAiCapabilities();
assert(readOffCaps.schematicRead === false && readOffCaps.schematicModify === false && readOffCaps.schematicGenerate === true,
	'disabling schematic read should also disable schematic modify');
responder = plainReply;
requests.length = 0;
await chatWithAi({
	messages: [{ role: 'user', content: '分析一下' }],
	context: { contextType: 'schematicFlow', flowchart: { nodes: [] }, schematic: { snapshot: { page: { width: 1000, height: 800 } } } },
});
const readOffSystem = JSON.parse(requests[0].data).messages[0].content;
assert(!readOffSystem.includes('## 内置 Skill：读取原理图的 AI 工作流') && !readOffSystem.includes('schematic.snapshot'),
	'read-workflow disabled should omit read Skill and snapshot schema');
const contextMarker = '## 当前上下文（JSON）\n';
const contextIndex = readOffSystem.lastIndexOf(contextMarker);
const sentContext = contextIndex >= 0 ? JSON.parse(readOffSystem.slice(contextIndex + contextMarker.length)) : null;
assert(sentContext && !('schematic' in sentContext), 'read-workflow disabled should strip schematic context before sending');

await saveAiConfig({
	apiKey: 'sk-test',
	model: 'model-b',
	capabilities: { deviceSearch: false, webAccess: false, schematicRead: true, schematicGenerate: true, schematicModify: true },
});
let disabledToolRound = 0;
responder = async () => {
	disabledToolRound++;
	const content = disabledToolRound === 1
		? ['查询元件库。', '```powerbudget-tool-call', JSON.stringify({ tool: 'searchDevices', arguments: { keyword: 'TPS55288' } }), '```'].join('\n')
		: '元件库搜索当前已关闭。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'cap-model', choices: [{ message: { content } }] }) };
};
const disabledToolChat = await chatWithAi({ messages: [{ role: 'user', content: '查一下 TPS55288' }], context: { contextType: 'schematicFlow', flowchart: {} } });
assert(disabledToolChat.toolTrace?.[0]?.ok === false && String(disabledToolChat.toolTrace[0].error || '').includes('关闭'),
	'disabled device search should be rejected by host tool runtime');

await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: {} });
await saveAiSkills({
	skills: [
		{ source: 'enabled.md', content: '---\nname: enabled-skill\n---\nENABLED_SKILL_TOKEN' },
		{ source: 'disabled.md', content: '---\nname: disabled-skill\n---\nDISABLED_SKILL_TOKEN', enabled: false },
	],
});
const skillToggleRecords = getAiSkills();
assert(skillToggleRecords[0]?.enabled === true && skillToggleRecords[1]?.enabled === false,
	'custom Skills should persist enabled state');
responder = plainReply;
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '用我的 Skill' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const toggledSkillSystem = JSON.parse(requests[0].data).messages[0].content;
assert(toggledSkillSystem.includes('ENABLED_SKILL_TOKEN') && !toggledSkillSystem.includes('DISABLED_SKILL_TOKEN'),
	'disabled custom Skill should not be injected into fullAccess prompt');
await saveAiSkills({ skills: [] });

console.log(JSON.stringify({ ok: true, saved, updated, result, failure, unconfigured, historyRead, historyLimitError, historyMissingProjectError }, null, 2));
