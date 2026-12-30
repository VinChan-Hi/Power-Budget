import { adaptAiSkill, analyzeAiSkill, cancelAiChatGeneration, chatWithAi, confirmAiSkill, disableAiSkill, getAiCapabilities, getAiChatProgress, getAiConfig, getAiHistory, getAiSkills, getAiUserProfile, normalizeAiCapabilities, replaceAiSkill, restoreAiSkillOriginal, saveAiConfig, saveAiHistory, saveAiSkills } from '../src/flow/ai';
import { registerPowerBudgetExternalApi } from '../src/flow/external-api';
import { AI_NODE_DESIGN_PROMPT, buildAiToolUsePrompt } from '../src/flow/agent-prompt';
import { extractAiToolCalls } from '../src/flow/ai-tools';

const storage = new Map<string, any>();
const requests: Array<{ url: string; method: string; data: string; options: any }> = [];
let responder: (...args: any[]) => Promise<any> = async () => ({ ok: true, status: 200, text: async () => '{}' });
let environmentUser: any = { nickname: '测试昵称', username: 'test-username' };
let environmentOffline = false;
let confirmResult = true;
const confirmMessages: string[] = [];
const externalApis = new Map<string, { call: (...args: any[]) => any; help?: any }>();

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
	sys_Dialog: {
		showConfirmationMessage: (message: string, _title: string, _confirmText: string, _cancelText: string, callback?: (value: boolean) => void) => {
			confirmMessages.push(String(message || ''));
			if (typeof callback === 'function')
				setTimeout(() => callback(confirmResult), 0);
			return Promise.resolve(confirmResult);
		},
	},
	sys_ExternalApi: {
		register: (namespace: string, apiName: string, callFn: (...args: any[]) => any, help?: any) => {
			externalApis.set(`${namespace}.${apiName}`, { call: callFn, help });
		},
		unregister: (namespace: string, apiName: string) => {
			externalApis.delete(`${namespace}.${apiName}`);
			return true;
		},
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
// DSML / XML 风格的原生工具标记：部分模型会在文本中直接输出这些标记，扩展需转成受控工具调用，
// 并避免把未识别的标记漏到最终回答里导致“未生成原理图”。
{
	const dsml = [
		'先核对引脚。',
		'<｜｜DSML｜｜ calls>',
		'<｜｜DSML｜｜ invoke name="powerbudget-tool-call">',
		'{"tool":"devicePins","arguments":{"supplierId":"C17042"}}</｜｜DSML｜｜ parameter>',
		'</｜｜DSML｜｜ invoke>',
		'</｜｜DSML｜｜ calls>',
	].join('\n');
	const extracted = extractAiToolCalls(dsml);
	assert(extracted.errors.length === 0, `DSML tool call should not report format errors: ${extracted.errors.join('; ')}`);
	assert(extracted.calls.length === 1 && extracted.calls[0].tool === 'devicePins'
		&& extracted.calls[0].arguments.supplierId === 'C17042', 'DSML tool call should become a controlled tool call');
	assert(extracted.cleanText === '先核对引脚。', 'DSML tool markup should be removed from visible text');

	const parameterStyle = extractAiToolCalls('<｜｜DSML｜｜ invoke name="devicePins"><｜｜DSML｜｜ parameter name="supplierId">C17042</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke>');
	assert(parameterStyle.calls.length === 1 && parameterStyle.calls[0].tool === 'devicePins'
		&& parameterStyle.calls[0].arguments.supplierId === 'C17042', 'DSML invoke/parameter style should also be accepted');
	assert(parameterStyle.cleanText === '', 'standalone DSML invoke should be removed from visible text');

	const actionWrapped = extractAiToolCalls([
		'方案如下。',
		'<｜｜DSML｜｜ calls>',
		'<｜｜DSML｜｜ invoke name="powerbudget-schematic-action">',
		'{"format":"power-budget-schematic-action","version":1,"action":"circuit","modules":[]}',
		'</｜｜DSML｜｜ invoke>',
		'</｜｜DSML｜｜ calls>',
	].join('\n'));
	assert(actionWrapped.calls.length === 0 && actionWrapped.errors.length === 0, 'DSML-wrapped schematic action is not a tool call');
	assert(actionWrapped.cleanText.includes('```powerbudget-schematic-action\n{"format":"power-budget-schematic-action"'), 'DSML action should be normalized to a fenced action block');

	const malformed = extractAiToolCalls('<｜｜DSML｜｜ calls>\nnot a tool call\n</｜｜DSML｜｜ calls>');
	assert(malformed.calls.length === 0 && malformed.errors.length === 1, 'malformed DSML tool block should be reported for retry');
	assert(!malformed.cleanText.includes('DSML'), 'malformed DSML markup must not leak to the visible answer');
}
assert(initial.configured === false && initial.hasApiKey === false, 'initial config should be unconfigured');
assert(initial.baseUrl === 'https://api.deepseek.com', 'default base url should be DeepSeek');
assert(initial.model === 'deepseek-flash', 'default model should be deepseek-flash');
assert(!('apiKey' in initial), 'public config must not expose apiKey');
assert(initial.searchRoundLimits.deviceSearch === 15 && initial.searchRoundLimits.webAccess === 25,
	'search round limits should default to 15 device searches and 25 web rounds');
assert(initial.conversationTimeLimitMinutes === 30, 'conversation time limit should default to 30 minutes');
assert(JSON.stringify(initial.reasoningPresets.map(item => [item.label, item.value])) === JSON.stringify([['Max', 'max'], ['High', 'high'], ['Medium', 'medium']]), 'default reasoning presets should be Max/High/Medium');
assert(initial.selectedReasoningPresetId === 'max', 'default reasoning preset should be Max');

// 1.3.3：联网搜索默认 25 轮、元件库仍 15 轮；显式保存 15/15 必须覆盖默认值。
const explicitRoundLimits = await saveAiConfig({ apiKey: 'sk-round-override', model: 'model-a', searchRoundLimits: { deviceSearch: 15, webAccess: 15 } });
assert(explicitRoundLimits.searchRoundLimits.deviceSearch === 15 && explicitRoundLimits.searchRoundLimits.webAccess === 15,
	'explicitly saved 15/15 search limits should override the 25-round web default');
storage.delete('powerBudget.ai');
const restoredDefaults = getAiConfig();
assert(restoredDefaults.searchRoundLimits.deviceSearch === 15 && restoredDefaults.searchRoundLimits.webAccess === 25,
	'removing stored config should restore the 15 device / 25 web defaults');

const saved = await saveAiConfig({ baseUrl: 'https://example.test/v1/', apiKey: 'sk-test', model: 'model-a' });
assert(saved.configured && saved.hasApiKey, 'saved config should be configured');
assert(saved.baseUrl === 'https://example.test/v1', 'base url should be normalized');
assert(!('apiKey' in saved), 'saved public config must not expose apiKey');
assert((storage.get('powerBudget.ai') as any).apiKey === 'sk-test', 'api key should be stored');
assert(saved.searchRoundLimits.deviceSearch === 15 && saved.searchRoundLimits.webAccess === 25,
	'saving unrelated config must preserve default 15 device / 25 web search limits');

const updated = await saveAiConfig({ baseUrl: 'https://example.test/v1', apiKey: '', model: 'model-b' });
assert(updated.model === 'model-b' && updated.hasApiKey, 'blank key should preserve the stored key');
assert((storage.get('powerBudget.ai') as any).apiKey === 'sk-test', 'stored key should remain');
const reasoningSaved = await saveAiConfig({
	reasoningPresets: [{ id: 'max', label: '极限', value: 'max' }, { id: 'balanced', label: '均衡', value: 'medium' }],
	selectedReasoningPresetId: 'balanced',
});
assert(reasoningSaved.reasoningPresets[0].label === '极限' && reasoningSaved.selectedReasoningPresetId === 'balanced');
let duplicateReasoningError = '';
try {
	await saveAiConfig({ reasoningPresets: [{ id: 'a', label: 'A', value: 'x' }, { id: 'b', label: 'B', value: 'x' }] });
}
catch (error) {
	duplicateReasoningError = String((error as Error)?.message || error);
}
assert(duplicateReasoningError.includes('重复'), 'duplicate reasoning API values must be rejected');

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
assert(body.reasoning_effort === 'medium', 'selected reasoning effort should be sent');
assert(body.messages[0].role === 'system' && body.messages[0].content.includes('当前上下文'), 'system context should be included');
assert(body.messages[0].content.includes('referenceCases'), 'system prompt should mention built-in reference cases');
assert(body.messages[0].content.includes('powerbudget-tool-call') && body.messages[0].content.includes('searchDevices')
	&& body.messages[0].content.includes('webSearch') && body.messages[0].content.includes('webFetch'),
	'system prompt should include component and web search tool protocol');
assert(body.messages[0].content.includes('元件库搜索：15 轮') && body.messages[0].content.includes('联网搜索与网页读取：25 轮'),
	'default system prompt should advertise 15 device search rounds and 25 web search rounds');
assert(body.messages[1].content === '检查预算', 'user message should be sent');
assert(!body.messages[0].content.includes('power-budget-flow-proposal'), 'normal chat should not include the agent drawing prompt');

requests.length = 0;
await chatWithAi({ reasoningPresetId: 'max', messages: [{ role: 'user', content: '指定档位' }], context });
assert(JSON.parse(requests.at(-1)!.data).reasoning_effort === 'max', 'per-chat reasoning selection should override stored selection');

requests.length = 0;
await chatWithAi({
	messages: [{ role: 'user', content: '帮我画一张 STM32 电源树' }],
	context: { contextType: 'agentFlow', nodes: [] },
	mode: 'agent',
});
assert(requests.length === 1, 'agent mode should make one chat request');
const agentSystem = JSON.parse(requests[0].data).messages[0].content;
assert(agentSystem.includes('分析绘制电源树模式') && agentSystem.includes('powerbudget-flow'), 'agent mode should include the drawing protocol');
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
assert(agentSystem.includes('### 器件选型：为节点填写核心器件、描述与供应商编号')
	&& agentSystem.includes('多个用 ; 分隔') && agentSystem.includes('不要为了选型编造 binding')
	&& agentSystem.includes('最终在完整最终图（powerbudget-flow）中'),
	'agent prompt should explain multi-core selection fields and avoid fabricating bindings');
assert(agentSystem.includes('powerbudget-question') && agentSystem.includes('allowCustom')
	&& agentSystem.includes('power-budget-question'), 'agent prompt should include the structured question protocol');
assert(agentSystem.includes('## 当前上下文'), 'agent mode should still include the current context');
assert(JSON.stringify(JSON.parse(requests[0].data).messages).includes('帮我画一张 STM32 电源树'), 'agent user message should be sent');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context: { contextType: 'agentFlow', nodes: [] } });
assert(JSON.parse(requests[0].data).messages[0].content.includes('分析绘制电源树模式'), 'agentFlow context should activate agent drawing without an explicit mode');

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
assert(fullAccessSystem.includes('分析绘制电源树模式') && fullAccessSystem.includes('powerbudget-flow'),
	'fullAccess should also allow flowchart proposals');
assert(fullAccessSystem.includes('addComponent') && fullAccessSystem.includes('nodeId')
	&& fullAccessSystem.includes('待检测') && fullAccessSystem.includes('PowerBudgetNodeId'),
	'fullAccess prompt should explain addComponent nodeId binding and pending status');
assert(AI_NODE_DESIGN_PROMPT.includes('未归属') && AI_NODE_DESIGN_PROMPT.includes('认领原图元') && AI_NODE_DESIGN_PROMPT.includes('不会重复放置'),
	'node design prompt should explain adopting unowned existing parts instead of duplicating them');
assert(AI_NODE_DESIGN_PROMPT.includes('上方「可用工具（本轮工具名）」') && AI_NODE_DESIGN_PROMPT.includes('不要因为本轮尚未调用'),
	'node design prompt should explicitly state pin tools are available this turn');
const allToolPrompt = buildAiToolUsePrompt({ deviceSearch: true, webAccess: true, schematicRead: true, datasheetTools: true, delegateDatasheet: true, mcpAccess: true });
assert(allToolPrompt.includes('可用工具（本轮工具名）：searchDevices、deviceInfo、devicePins、instancePins、webSearch'),
	'available-tool index must explicitly enumerate deviceInfo/devicePins/instancePins');
for (const toolName of ['searchDevices', 'deviceInfo', 'devicePins', 'instancePins', 'webSearch', 'searchDatasheet', 'searchPinFunction', 'webFetch',
	'readDatasheet', 'readDatasheetPages', 'searchDatasheetContent', 'readDatasheetFigure', 'getDeviceKnowledge', 'delegateDatasheet',
	'lceda-pro.help', 'lceda-pro.discover', 'lceda-pro.call'])
	assert(allToolPrompt.includes(`- **${toolName}**`), `tool prompt should expose ${toolName} as a top-level bullet`);
const noSchematicTools = buildAiToolUsePrompt({ deviceSearch: true, webAccess: false, schematicRead: false });
assert(!noSchematicTools.includes('- **instancePins**') && noSchematicTools.includes('- **devicePins**'),
	'instancePins bullet must be gated by schematicRead while devicePins stays under deviceSearch');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context: { contextType: 'schematicFlow', flowchart: {}, schematic: {} } });
const analysisOnlySystem = JSON.parse(requests[0].data).messages[0].content;
assert(analysisOnlySystem.includes('schematic.snapshot')
	&& !analysisOnlySystem.includes('power-budget-flow-proposal')
	&& !analysisOnlySystem.includes('## 完全权限模式')
	&& !analysisOnlySystem.includes('"action": "modify"'),
	'legacy read-only schematic context should remain analysis-only');

requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '分析' }], context, mode: 'assistant' });
assert(!JSON.parse(requests[0].data).messages[0].content.includes('power-budget-flow-proposal'), 'assistant mode should stay analysis-only');

// 自定义 Skill：导入后待复检/未启用 → 检测 → 确认 → 仅在完全权限注入。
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
assert(savedSkills[0].enabled === false && savedSkills[0].compatibilityStatus === 'pending'
	&& savedSkills[0].originalContent === savedSkills[0].content, 'new Skill should be pending and disabled by default');
assert(getAiSkills().length === 1 && getAiSkills()[0].content.includes('SEARCH_DEVICE_FOR_BINDING'), 'saved skills should load back');
let pendingConfirmError = '';
try {
	await confirmAiSkill({ id: savedSkills[0].id });
}
catch (error) {
	pendingConfirmError = String((error as any).message || error);
}
assert(pendingConfirmError.includes('待复检'), 'pending Skill must not be confirmed');
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '使用我的 Skill' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const pendingSkillSystem = JSON.parse(requests[0].data).messages[0].content;
assert(!pendingSkillSystem.includes('<imported_skills>') && !pendingSkillSystem.includes('SEARCH_DEVICE_FOR_BINDING'),
	'pending/unconfirmed Skill must not be injected');

responder = async () => ({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({ model: 'mock-check', choices: [{ message: { content: JSON.stringify({
		status: 'compatible',
		summary: '该 Skill 是电源树压降审查流程，与当前预算助手能力兼容。',
		issues: [],
	}) } }] }),
});
requests.length = 0;
const analyzedSkill = await analyzeAiSkill({ id: savedSkills[0].id });
assert(analyzedSkill.compatibilityStatus === 'compatible' && analyzedSkill.enabled === false
	&& analyzedSkill.compatibilitySummary.includes('兼容') && analyzedSkill.compatibilityIssues.length === 0,
	'compatible detection should be stored without enabling the Skill');
const analysisPrompt = JSON.parse(requests[0].data).messages.map((message: any) => message.content).join('\n');
assert(analysisPrompt.includes('Skill 兼容性审查器') && analysisPrompt.includes('power-tree-helper')
	&& analysisPrompt.includes('SEARCH_DEVICE_FOR_BINDING') && analysisPrompt.includes('元件库搜索（searchDevices'),
	'analysis prompt should contain Skill content and the Agent capability brief');
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '使用我的 Skill' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const analyzedSystem = JSON.parse(requests[0].data).messages[0].content;
assert(!analyzedSystem.includes('<imported_skills>'), 'detected but unconfirmed Skill must not be injected');
const confirmedSkill = await confirmAiSkill({ id: savedSkills[0].id });
assert(confirmedSkill.enabled === true && confirmedSkill.compatibilityStatus === 'compatible'
	&& confirmedSkill.confirmationMode === 'compatible', 'confirming a compatible Skill should enable it');
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '使用我的 Skill' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const skillSystem = JSON.parse(requests[0].data).messages[0].content;
assert(skillSystem.includes('用户导入的自定义 Skills') && skillSystem.includes('<imported_skills>')
	&& skillSystem.includes('power-tree-helper') && skillSystem.includes('SEARCH_DEVICE_FOR_BINDING')
	&& skillSystem.includes('仅完全权限模式启用'), 'fullAccess should include confirmed imported skills in system prompt');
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

// 模型以 DSML 标记发起工具调用时，也应执行工具、回填结果并继续对话，而不是直接结束为“未生成原理图”。
let dsmlSearchRound = 0;
responder = async (url: string) => {
	if (!String(url).includes('/chat/completions'))
		return { ok: false, status: 500, text: async () => '' };
	dsmlSearchRound++;
	const content = dsmlSearchRound === 1
		? ['先核对库器件。', '<｜｜DSML｜｜ calls>', '<｜｜DSML｜｜ invoke name="powerbudget-tool-call">',
				'{"tool":"searchDevices","arguments":{"keyword":"TPS55288","limit":3}}</｜｜DSML｜｜ parameter>',
				'</｜｜DSML｜｜ invoke>', '</｜｜DSML｜｜ calls>'].join('\n')
		: '已找到 TPS55288（libraryUuid=lib-ti）。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mock-dsml', choices: [{ message: { content } }] }) };
};
requests.length = 0;
const dsmlChat = await chatWithAi({ messages: [{ role: 'user', content: '帮我查 TPS55288 元件' }], context: { contextType: 'schematicFlow' } });
assert(dsmlChat.content === '已找到 TPS55288（libraryUuid=lib-ti）。' && !dsmlChat.content.includes('DSML'),
	`DSML tool loop should end with a clean final answer: ${dsmlChat.content}`);
assert(dsmlChat.toolTrace?.length === 1 && dsmlChat.toolTrace[0].tool === 'searchDevices' && dsmlChat.toolTrace[0].ok,
	'DSML tool call should be executed and traced');
assert(requests.length === 2 && JSON.parse(requests[1].data).messages.some((message: any) => message.role === 'user'
	&& message.content.includes('TPS55288') && message.content.includes('libraryUuid')), 'DSML tool result should be fed back for the next round');

// 0.10.7：搜索轮数可配置；按轮数截断，留空表示不设上限。
const limitedSearchConfig = await saveAiConfig({
	apiKey: 'sk-test',
	model: 'model-b',
	searchRoundLimits: { deviceSearch: 1, webAccess: null },
});
assert(limitedSearchConfig.searchRoundLimits.deviceSearch === 1 && limitedSearchConfig.searchRoundLimits.webAccess === null,
	'search round limits should be saved; null means unlimited');
let invalidSearchLimitError = '';
try {
	await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', searchRoundLimits: { deviceSearch: 0, webAccess: 3 } });
}
catch (error) {
	invalidSearchLimitError = String((error as any)?.message || error);
}
assert(invalidSearchLimitError.includes('留空'), 'invalid search round limit should be rejected');
const edaForSearchLimit = (globalThis as any).eda;
const originalDeviceSearch = edaForSearchLimit.lib_Device.search;
let deviceSearchInvocations = 0;
edaForSearchLimit.lib_Device.search = async (...args: any[]) => {
	deviceSearchInvocations++;
	return await originalDeviceSearch(...args);
};
let limitedRound = 0;
responder = async () => {
	limitedRound++;
	const content = limitedRound <= 2
		? ['继续查。', '```powerbudget-tool-call', JSON.stringify({ tool: 'searchDevices', arguments: { keyword: 'TPS55288', limit: 2 } }), '```'].join('\n')
		: '按配置只能查一轮，已基于第一次结果回答。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mock-search-limit', choices: [{ message: { content } }] }) };
};
requests.length = 0;
deviceSearchInvocations = 0;
const limitedSearchChat = await chatWithAi({
	messages: [{ role: 'user', content: '查 TPS55288，只允许一轮' }],
	context: { contextType: 'schematicFlow' },
});
assert(limitedSearchChat.content.includes('只能查一轮') && limitedSearchChat.toolTrace?.length === 1
	&& limitedSearchChat.toolTrace[0].tool === 'searchDevices' && deviceSearchInvocations === 1,
	'configured deviceSearch round limit should stop further device searches');
assert(requests.length === 3, 'limited search should make initial, tool follow-up, and budget-final requests');
assert(JSON.parse(requests[0].data).messages[0].content.includes('元件库搜索：1 轮'),
	'system prompt should describe the configured device search round budget');
assert(JSON.parse(requests[2].data).messages.some((message: any) => message.role === 'user'
	&& String(message.content).includes('元件库搜索轮数已达配置上限')), 'budget exhaustion should be explained to the model');

await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', searchRoundLimits: { deviceSearch: null, webAccess: null } });
let unlimitedRound = 0;
responder = async () => {
	unlimitedRound++;
	const content = unlimitedRound <= 4
		? ['再查一轮。', '```powerbudget-tool-call', JSON.stringify({ tool: 'searchDevices', arguments: { keyword: 'TPS55288', limit: 2 } }), '```'].join('\n')
		: '不设上限时可以继续检索并完成回答。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mock-search-unlimited', choices: [{ message: { content } }] }) };
};
requests.length = 0;
deviceSearchInvocations = 0;
const unlimitedSearchChat = await chatWithAi({
	messages: [{ role: 'user', content: '多查几轮 TPS55288' }],
	context: { contextType: 'schematicFlow' },
});
assert(unlimitedSearchChat.content.includes('不设上限') && unlimitedSearchChat.toolTrace?.length === 4
	&& deviceSearchInvocations === 4 && requests.length === 5,
	'unlimited device search should be allowed to exceed the previous default of 3 rounds');
assert(JSON.parse(requests[0].data).messages[0].content.includes('元件库搜索：不设上限'),
	'system prompt should say device search is unlimited');
edaForSearchLimit.lib_Device.search = originalDeviceSearch;
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', searchRoundLimits: { deviceSearch: 15, webAccess: 15 } });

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

// 联网搜索轮数：webSearch 与 webFetch 共享同一类配额；达到上限后不再执行下一轮抓取。
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', searchRoundLimits: { deviceSearch: 3, webAccess: 1 } });
let limitedWebRound = 0;
responder = async (url: string) => {
	if (String(url).includes('bing.com/search'))
		return { ok: true, status: 200, headers: { get: () => 'application/rss+xml' }, text: async () => rss };
	if (!String(url).includes('/chat/completions'))
		return { ok: false, status: 500, text: async () => '' };
	limitedWebRound++;
	const content = limitedWebRound === 1
		? ['先联网搜索。', '```powerbudget-tool-call', JSON.stringify({ tool: 'webSearch', arguments: { query: 'TPS55288 datasheet', maxResults: 2 } }), '```'].join('\n')
		: limitedWebRound === 2
			? ['读取 TI 页面。', '```powerbudget-tool-call', JSON.stringify({ tool: 'webFetch', arguments: { url: 'https://www.ti.com/product/TPS55288' } }), '```'].join('\n')
			: '按配置只允许一轮联网搜索，已基于已有结果回答。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mock-web-limit', choices: [{ message: { content } }] }) };
};
requests.length = 0;
const limitedWebChat = await chatWithAi({
	messages: [{ role: 'user', content: '联网查 TPS55288，只允许一轮' }],
	context: { contextType: 'schematicFlow' },
});
assert(limitedWebChat.content.includes('只允许一轮') && limitedWebChat.toolTrace?.length === 1
	&& limitedWebChat.toolTrace[0].tool === 'webSearch' && limitedWebChat.toolTrace[0].ok,
	'configured webAccess round limit should stop a later webFetch round');
assert(!limitedWebChat.toolTrace.some(trace => trace.tool === 'webFetch'),
	'webFetch should be blocked when webAccess rounds are exhausted');
assert(JSON.parse(requests[0].data).messages[0].content.includes('联网搜索与网页读取：1 轮'),
	'system prompt should describe the configured web search round budget');
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', searchRoundLimits: { deviceSearch: 15, webAccess: 15 } });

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
		{
			role: 'assistant',
			content: '**结论**',
			schematicTarget: {
				projectId: 'project-a',
				boardName: 'A板',
				schematicUuid: 'sch-a',
				schematicName: 'SchematicA',
				pageUuid: 'page-a',
				pageName: 'P1',
			},
		},
	],
};
const historySaved = await saveAiHistory({ projectId: 'project-a', conversations: [conversation] });
assert(historySaved.length === 1 && historySaved[0].messages.length === 2, 'history should be saved');
assert(historySaved[0].contextType === 'schematicFlow', 'history context type should be preserved');
assert(historySaved[0].messages[1].schematicTarget?.pageUuid === 'page-a', 'history message schematic target should be preserved');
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

const maxConversations = Array.from({ length: 25 }, (_, index) => ({
	id: `conv-max-${index}`,
	title: `对话 ${index}`,
	createdAt: '2026-12-16T00:00:00.000Z',
	updatedAt: '2026-12-16T00:00:00.000Z',
	messages: [{ role: 'user', content: 'hello' }],
}));
const maxHistorySaved = await saveAiHistory({ projectId: 'project-max', conversations: maxConversations });
assert(maxHistorySaved.length === 25 && getAiHistory({ projectId: 'project-max' }).length === 25,
	'history should accept exactly 25 conversations');
storage.set('powerBudget.aiHistory.project-overflow', Array.from({ length: 27 }, (_, index) => ({ ...conversation, id: `conv-stored-${index}` })));
assert(getAiHistory({ projectId: 'project-overflow' }).length === 25,
	'reading stored history should cap at the latest 25 conversations');
const tooMany = Array.from({ length: 26 }, (_, index) => ({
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
assert(historyLimitError.includes('25') && historyLimitError.includes('最多保存'), 'history should reject more than 25 conversations');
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
const skillAnalysisReply = (status: string, summary: string, issues: any[] = []) => async () => ({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({
		model: 'skill-check',
		choices: [{ message: { content: JSON.stringify({ status, summary, issues }) } }],
	}),
});
const skillFlowRecords = await saveAiSkills({
	skills: [
		{
			source: 'partial-skill/SKILL.md',
			content: '---\nname: partial-skill\ndescription: 需要人工步骤的 Skill\n---\n# Partial\nPARTIAL_SKILL_TOKEN\nUse unsupported CLI for one optional step.',
		},
		{
			source: 'incompatible-skill/SKILL.md',
			content: '---\nname: incompatible-skill\ndescription: 依赖外部 PCB 工具的 Skill\n---\n# Incompatible\nINCOMPATIBLE_SKILL_TOKEN\nRun the external PCB generator.',
		},
	],
});
assert(skillFlowRecords.length === 2 && skillFlowRecords.every(skill => skill.enabled === false
	&& skill.compatibilityStatus === 'pending' && skill.originalContent === skill.content),
	'imported Skills should default to pending and disabled');
const partialSkillId = skillFlowRecords[0].id;
const incompatibleSkillId = skillFlowRecords[1].id;

// 直接通过 saveAiSkills 伪造检测字段也不能绕过待复检。
const forgedSkill = await saveAiSkills({
	skills: [{ ...skillFlowRecords[0], enabled: true, compatibilityStatus: 'compatible' }, skillFlowRecords[1]],
});
assert(forgedSkill.length === 2 && forgedSkill[0].enabled === false && forgedSkill[0].compatibilityStatus === 'pending',
	'saveAiSkills must not let callers enable a pending Skill by supplying fake detection fields');

// partial：记录问题、确认可启用、允许停用，但检测本身不启用。
responder = skillAnalysisReply('partial', '该 Skill 的大部分分析流程可用，但一个可选步骤依赖外部 CLI，需要人工处理。', [
	{ severity: 'minor', title: '可选步骤依赖外部 CLI', detail: '把该步骤改成手动执行或外部 Agent 完成。' },
]);
const partialChecked = await analyzeAiSkill({ id: partialSkillId });
assert(partialChecked.compatibilityStatus === 'partial' && partialChecked.enabled === false
	&& partialChecked.compatibilityIssues.length === 1 && partialChecked.compatibilityIssues[0].title.includes('CLI')
	&& partialChecked.compatibilitySummary.includes('人工'), 'partial detection should store summary and minor issues without enabling');
const partialConfirmed = await confirmAiSkill({ id: partialSkillId, mode: 'partial' });
assert(partialConfirmed.enabled === true && partialConfirmed.compatibilityStatus === 'partial'
	&& partialConfirmed.confirmationMode === 'partial', 'partial Skill should be confirmable while remaining partial');
const roundtripSkills = await saveAiSkills({ skills: getAiSkills() });
assert(roundtripSkills[0].enabled === true && roundtripSkills[0].compatibilityStatus === 'partial',
	'unchanged Skill content should preserve its detection state on save');
responder = plainReply;
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '使用已确认 Skill' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const partialSkillSystem = JSON.parse(requests[0].data).messages[0].content;
assert(partialSkillSystem.includes('PARTIAL_SKILL_TOKEN') && !partialSkillSystem.includes('INCOMPATIBLE_SKILL_TOKEN'),
	'confirmed partial Skill should be injected while the pending Skill is not');
const partialDisabled = await disableAiSkill({ id: partialSkillId });
assert(partialDisabled.enabled === false && partialDisabled.compatibilityStatus === 'partial',
	'disable should keep detection state but stop injection');
assert(getAiSkills().find(skill => skill.id === partialSkillId)?.enabled === false,
	'disabled state should persist');
await confirmAiSkill({ id: partialSkillId, mode: 'partial' });

// incompatible：普通确认应被拒绝；force 后按 partial 展示并可启用。
responder = skillAnalysisReply('incompatible', '该 Skill 的核心流程依赖外部 PCB 生成器，当前预算助手无法执行。', [
	{ severity: 'blocker', title: '核心步骤依赖 PCB 生成器', detail: '当前 Agent 不能启动本地进程或写入 PCB。' },
]);
const incompatibleChecked = await analyzeAiSkill({ id: incompatibleSkillId });
assert(incompatibleChecked.compatibilityStatus === 'incompatible' && incompatibleChecked.enabled === false
	&& incompatibleChecked.compatibilityIssues.some(issue => issue.severity === 'blocker'),
	'incompatible detection should record a blocker and not enable');
let incompatibleConfirmError = '';
try {
	await confirmAiSkill({ id: incompatibleSkillId });
}
catch (error) {
	incompatibleConfirmError = String((error as any).message || error);
}
assert(incompatibleConfirmError.includes('不兼容'), 'incompatible Skill requires explicit force confirmation');
const incompatibleForced = await confirmAiSkill({ id: incompatibleSkillId, mode: 'force' });
assert(incompatibleForced.enabled === true && incompatibleForced.compatibilityStatus === 'partial'
	&& incompatibleForced.confirmationMode === 'forced' && incompatibleForced.confirmedFromStatus === 'incompatible',
	'forced confirmation should enable the Skill and display it as partial');

// 帮我修改：可能先返回问题（不改内容），回答后返回适配内容（原文保留、待复检、未启用）。
responder = async () => ({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({ model: 'skill-adapter', choices: [{ message: { content: JSON.stringify({
		status: 'needs_input',
		questions: ['外部 PCB 生成步骤可以改为人工步骤吗？'],
	}) } }] }),
});
const adaptAsked = await adaptAiSkill({ id: incompatibleSkillId, instruction: '请适配为可手动完成，保留原目标。' });
assert(adaptAsked.kind === 'questions' && adaptAsked.questions[0].includes('人工'), 'adapter may ask user questions before modifying');
assert(getAiSkills().find(skill => skill.id === incompatibleSkillId)?.content.includes('INCOMPATIBLE_SKILL_TOKEN'),
	'questions should not modify Skill content');
responder = async () => ({
	ok: true,
	status: 200,
	text: async () => JSON.stringify({ model: 'skill-adapter', choices: [{ message: { content: JSON.stringify({
		status: 'adapted',
		summary: '已将外部 PCB 步骤改为人工步骤，保留原有目标与安全要求。',
		content: '# Incompatible Adapter\nADAPTED_SKILL_TOKEN\n外部 PCB 步骤改为用户手动完成。',
	}) } }] }),
});
requests.length = 0;
const adapted = await adaptAiSkill({
	id: incompatibleSkillId,
	instruction: '请适配为可手动完成，保留原目标。',
	clarifications: [{ question: '外部 PCB 生成步骤可以改为人工步骤吗？', answer: '可以改为人工步骤。' }],
});
assert(adapted.kind === 'adapted' && adapted.skill.content.includes('ADAPTED_SKILL_TOKEN')
	&& adapted.skill.originalContent.includes('INCOMPATIBLE_SKILL_TOKEN')
	&& adapted.skill.enabled === false && adapted.skill.compatibilityStatus === 'pending'
	&& adapted.skill.adaptationSummary.includes('人工'), 'adapted Skill should replace content while retaining originals and requiring re-check');
const adaptPrompt = JSON.parse(requests[0].data).messages[1].content;
assert(adaptPrompt.includes('可以改为人工步骤') && adaptPrompt.includes('INCOMPATIBLE_SKILL_TOKEN'),
	'adapt prompt should include user answer and current Skill text');
let adaptedPendingError = '';
try {
	await confirmAiSkill({ id: incompatibleSkillId });
}
catch (error) {
	adaptedPendingError = String((error as any).message || error);
}
assert(adaptedPendingError.includes('待复检'), 'adapted Skill must be re-checked before it can be confirmed');

// 复检适配结果 → 兼容 → 确认 → 注入；随后恢复原文回到待复检。
responder = skillAnalysisReply('compatible', '适配后的 Skill 已只包含当前 Agent 能执行的分析和人工步骤，与能力兼容。');
const adaptedChecked = await analyzeAiSkill({ id: incompatibleSkillId });
assert(adaptedChecked.compatibilityStatus === 'compatible' && adaptedChecked.enabled === false,
	're-check of adapted Skill should become compatible without enabling');
const adaptedConfirmed = await confirmAiSkill({ id: incompatibleSkillId });
assert(adaptedConfirmed.enabled === true, 're-checked and confirmed adapted Skill should enable');
responder = plainReply;
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '使用适配后的 Skill' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
const adaptedSystem = JSON.parse(requests[0].data).messages[0].content;
assert(adaptedSystem.includes('ADAPTED_SKILL_TOKEN') && !adaptedSystem.includes('INCOMPATIBLE_SKILL_TOKEN'),
	'fullAccess should inject the adapted content after confirmation');
const restored = await restoreAiSkillOriginal({ id: incompatibleSkillId });
assert(restored.content.includes('INCOMPATIBLE_SKILL_TOKEN') && restored.enabled === false
	&& restored.compatibilityStatus === 'pending' && restored.originalContent === restored.content,
	'restoring the original should discard the adapted version and require re-check');

// 重新上传覆盖：清空检测/适配状态并回到待复检；随后检测、能力开关变化会使检测过期。
const replaced = await replaceAiSkill({
	id: incompatibleSkillId,
	source: 'fixed-skill/SKILL.md',
	content: '---\nname: fixed-skill\ndescription: 修正后的 Skill\n---\n# Fixed\nREPLACED_SKILL_TOKEN\nOnly analysis steps remain.',
});
assert(replaced.name === 'fixed-skill' && replaced.source === 'fixed-skill/SKILL.md'
	&& replaced.content.includes('REPLACED_SKILL_TOKEN') && replaced.originalContent === replaced.content
	&& replaced.enabled === false && replaced.compatibilityStatus === 'pending' && replaced.compatibilityIssues.length === 0,
	'reupload should replace content and reset detection/adaptation state to pending');
responder = skillAnalysisReply('compatible', '修正后的 Skill 与当前能力兼容。');
const replacedChecked = await analyzeAiSkill({ id: incompatibleSkillId });
const replacedConfirmed = await confirmAiSkill({ id: incompatibleSkillId });
assert(replacedChecked.compatibilityStatus === 'compatible' && replacedConfirmed.enabled === true,
	'reuploaded Skill should become usable after detection and confirmation');
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: { deviceSearch: false } });
const invalidatedSkill = getAiSkills().find(skill => skill.id === incompatibleSkillId);
assert(invalidatedSkill?.enabled === false && invalidatedSkill?.compatibilityStatus === 'pending'
	&& String(invalidatedSkill?.compatibilityError || '').includes('能力开关'),
	'changing capability switches should invalidate detection and disable the Skill until re-check');
responder = plainReply;
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '能力变化后还能用吗' }], context: { contextType: 'fullAccess', snapshot: { components: [] } } });
assert(!JSON.parse(requests[0].data).messages[0].content.includes('REPLACED_SKILL_TOKEN'),
	'stale/invalidated Skill must not be injected');
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: {} });
await saveAiSkills({ skills: [] });

// 0.10.1：嘉立创 MCP HTTP 客户端桥接（仅完全权限可用）、Skill 外部读取与助手被外部问答。
const mcpSaved = await saveAiConfig({
	apiKey: 'sk-test',
	model: 'model-b',
	capabilities: {},
	mcp: { enabled: true, url: 'http://127.0.0.1:3030', token: 'mcp-secret' },
});
assert(mcpSaved.mcp.enabled && mcpSaved.mcp.url === 'http://127.0.0.1:3030'
	&& mcpSaved.mcp.hasToken && !('token' in mcpSaved.mcp), 'MCP config should be public without token');
assert((storage.get('powerBudget.ai') as any).mcp.token === 'mcp-secret', 'MCP token should be stored separately');
responder = plainReply;
requests.length = 0;
await chatWithAi({
	messages: [{ role: 'user', content: '看看 MCP' }],
	context: { contextType: 'fullAccess', project: { projectName: '测试工程' }, flowchart: { nodes: [] } },
});
const mcpSystem = JSON.parse(requests[0].data).messages[0].content;
assert(mcpSystem.includes('lceda-pro.help') && mcpSystem.includes('lceda-pro.call') && mcpSystem.includes('嘉立创 MCP')
	&& mcpSystem.includes('嘉立创 MCP（仅「完全权限」且已配置 HTTP 桥接）：开启')
	&& !mcpSystem.includes('mcp-secret'), 'fullAccess MCP prompt should list MCP tools without leaking token');
requests.length = 0;
await chatWithAi({ messages: [{ role: 'user', content: '普通分析' }], context: { contextType: 'agentFlow', nodes: [] }, mode: 'agent' });
const nonFullMcpSystem = JSON.parse(requests[0].data).messages[0].content;
assert(!nonFullMcpSystem.includes('lceda-pro.help') && !nonFullMcpSystem.includes('lceda-pro.call'),
	'MCP tools must only be offered in fullAccess context');

// MCP tools/call HTTP：help 只读不确认。
let mcpChatRound = 0;
const mcpServerCalls: Array<{ name: string; args: any; headers: any }> = [];
responder = async (url: string, _method: string, data: string, options: any) => {
	if (String(url) === 'http://127.0.0.1:3030/mcp') {
		const rpc = JSON.parse(data);
		mcpServerCalls.push({ name: rpc.params.name, args: rpc.params.arguments, headers: options?.headers });
		const payload = rpc.params.name === 'lceda-pro.help'
			? { name: 'JLCEDA Pro', children: [{ path: 'invoke' }] }
			: { ok: true, path: rpc.params.arguments?.path, value: 1 };
		return {
			ok: true,
			status: 200,
			text: async () => JSON.stringify({
				jsonrpc: '2.0',
				id: rpc.id,
				result: { isError: false, content: [{ type: 'text', text: JSON.stringify(payload) }] },
			}),
		};
	}
	mcpChatRound++;
	const content = mcpChatRound === 1
		? ['先查帮助。', '```powerbudget-tool-call', JSON.stringify({ tool: 'lceda-pro.help', arguments: {} }), '```'].join('\n')
		: '嘉立创 MCP 帮助已返回。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mcp-model', choices: [{ message: { content } }] }) };
};
const mcpHelpChat = await chatWithAi({
	messages: [{ role: 'user', content: '嘉立创 MCP 有哪些命令？' }],
	context: { contextType: 'fullAccess', project: { projectName: '测试工程' }, flowchart: { nodes: [] } },
});
assert(mcpHelpChat.content === '嘉立创 MCP 帮助已返回。' && mcpHelpChat.toolTrace?.[0]?.tool === 'lceda-pro.help'
	&& mcpHelpChat.toolTrace[0].ok && (mcpHelpChat.toolTrace[0].data as any)?.children?.[0]?.path === 'invoke',
	'fullAccess chat should execute lceda-pro.help through MCP HTTP');
assert(mcpServerCalls.length === 1 && mcpServerCalls[0].name === 'lceda-pro.help'
	&& mcpServerCalls[0].headers?.Authorization === 'Bearer mcp-secret',
	'MCP HTTP request should carry tool name and stored bearer token');

// MCP invoke：自动补 session、显示宿主确认、执行并回传结果。
confirmMessages.length = 0;
confirmResult = true;
mcpChatRound = 0;
mcpServerCalls.length = 0;
responder = async (url: string, _method: string, data: string, options: any) => {
	if (String(url) === 'http://127.0.0.1:3030/mcp') {
		const rpc = JSON.parse(data);
		mcpServerCalls.push({ name: rpc.params.name, args: rpc.params.arguments, headers: options?.headers });
		const path = rpc.params.arguments?.path;
		const payload = path === 'session.list'
			? { ok: true, path: 'session.list', data: [{ sessionId: 'sess-mcp-1', status: 'alive', title: '电源预算测试 | 嘉立创EDA' }] }
			: { ok: true, path, value: 1 };
		return {
			ok: true,
			status: 200,
			text: async () => JSON.stringify({
				jsonrpc: '2.0',
				id: rpc.id,
				result: { isError: false, content: [{ type: 'text', text: JSON.stringify(payload) }] },
			}),
		};
	}
	mcpChatRound++;
	const content = mcpChatRound === 1
		? ['执行一下。', '```powerbudget-tool-call', JSON.stringify({ tool: 'lceda-pro.call', arguments: { path: 'invoke', input: { code: 'return 1' } } }), '```'].join('\n')
		: 'MCP 执行完成。';
	return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'mcp-model', choices: [{ message: { content } }] }) };
};
const mcpInvokeChat = await chatWithAi({
	messages: [{ role: 'user', content: '通过 MCP 执行一个操作' }],
	context: { contextType: 'fullAccess', project: { projectName: '电源预算测试' }, flowchart: { nodes: [] } },
});
const mcpInvokeCalls = mcpServerCalls.filter(item => item.args?.path === 'invoke');
assert(mcpInvokeChat.content === 'MCP 执行完成。' && mcpInvokeCalls.length === 1
	&& mcpInvokeCalls[0].args.input.session === 'sess-mcp-1', 'MCP invoke should auto-resolve and inject the EDA session');
assert(confirmMessages.length === 1 && confirmMessages[0].includes('lceda-pro.call') && confirmMessages[0].includes('invoke'),
	'MCP write/control command should require host confirmation');
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: {}, mcp: { enabled: false, url: 'http://127.0.0.1:3030', token: '' } });

// 外部 Agent 通过注册的 external.powerBudget.* 读取 Skill 与调用内置助手。
{
	const expectedNames = ['dispatchEdaTask', 'listSkills', 'getSkill', 'status', 'getFlow', 'applyFlow',
		'generate', 'readSchematicSnapshot', 'applySchematicOperations', 'searchDevices', 'captureSelection', 'askAssistant']
		.map(name => `powerBudget.${name}`).sort();
	const registeredNames = () => [...externalApis.keys()].filter(name => name.startsWith('powerBudget.')).sort();
	function assertRegistered(expected = expectedNames) {
		assert(JSON.stringify(registeredNames()) === JSON.stringify(expected), 'Power Budget must register the complete expected endpoint set');
		assert(expected.every(name => typeof externalApis.get(name)?.call === 'function'), 'every registered endpoint must be callable');
	}
	const host = (globalThis as any).eda;
	const originalApi = host.sys_ExternalApi;
	let registrations = 0;
	let failDispatchOnce = false;
	// 仅此段采用严格宿主：重复注册会失败，注销不存在的接口也会抛错。
	host.sys_ExternalApi = {
		register: (namespace: string, apiName: string, callFn: (...args: any[]) => any, help?: any) => {
			const name = `${namespace}.${apiName}`;
			if (name === 'powerBudget.dispatchEdaTask' && failDispatchOnce) {
				failDispatchOnce = false;
				throw new Error('simulated registration failure');
			}
			if (externalApis.has(name))
				throw new Error(`duplicate external API: ${name}`);
			originalApi.register(namespace, apiName, callFn, help);
			registrations++;
		},
		unregister: (namespace: string, apiName: string) => {
			if (!externalApis.has(`${namespace}.${apiName}`))
				throw new Error('external API is not registered');
			return originalApi.unregister(namespace, apiName);
		},
	};
	try {
		assert(registerPowerBudgetExternalApi(), 'Power Budget external APIs should register despite missing-entry unregister errors');
		assertRegistered();
		// 同版本窗口内重载后注册表清空，全部接口（包括 CLI 回调）必须恢复。
		for (const name of registeredNames())
			externalApis.delete(name);
		assert(registerPowerBudgetExternalApi(), 'Power Budget external APIs must register again after an in-window reload');
		assertRegistered();
		const previousRegistrations = registrations;
		assert(registerPowerBudgetExternalApi(), 'registration must also replace existing endpoints');
		assertRegistered();
		assert(registrations - previousRegistrations === expectedNames.length, 'repeat registration must refresh every endpoint without collisions');
		failDispatchOnce = true;
		assert(registerPowerBudgetExternalApi(), 'one failed endpoint must not block the other registrations');
		assertRegistered(expectedNames.filter(name => name !== 'powerBudget.dispatchEdaTask'));
		assert(!failDispatchOnce, 'the dispatch registration failure must have been exercised');
		assert(registerPowerBudgetExternalApi(), 'registration must retry after partial failure');
		assertRegistered();
	}
	finally {
		host.sys_ExternalApi = originalApi;
	}
}
const externalSkills = await externalApis.get('powerBudget.listSkills')!.call({});
assert(externalSkills.count >= 5 && externalSkills.skills.some((skill: any) => skill.id === 'power-tree-drawing')
	&& externalSkills.skills.some((skill: any) => skill.id === 'power-budget-mcp')
	&& externalSkills.skills.every((skill: any) => !('content' in skill)), 'external listSkills should return metadata for built-in skills');
const externalTreeSkill = await externalApis.get('powerBudget.getSkill')!.call({ id: 'power-tree-drawing' });
assert(externalTreeSkill.content.includes('powerbudget-flow') && externalTreeSkill.content.includes('groundGroups'),
	'external getSkill should return the power-tree drawing protocol');
const externalMcpGuide = await externalApis.get('powerBudget.getSkill')!.call({ id: 'power-budget-mcp' });
assert(externalMcpGuide.content.includes('external.powerBudget.listSkills') && externalMcpGuide.content.includes('askAssistant'),
	'external getSkill should include the MCP usage guide');
responder = plainReply;
requests.length = 0;
const externalAsk = await externalApis.get('powerBudget.askAssistant')!.call({ question: '电源树预算怎么检查？', includeCurrentContext: false });
assert(externalAsk.answer === '已读取当前上下文。' && externalAsk.model === 'cap-model',
	'external askAssistant should return the configured assistant answer');
const externalAskBody = JSON.parse(requests[0].data);
assert(externalAskBody.messages[0].content.includes('完全权限模式')
	&& externalAskBody.messages[1].content === '电源树预算怎么检查？',
	'external askAssistant should run in fullAccess context');

responder = plainReply;
requests.length = 0;
await chatWithAi({
	messages: [
		{ role: 'user', content: '继续' },
		{
			role: 'assistant',
			content: '上一条回复',
			schematicTarget: { projectId: 'project-a', pageUuid: 'page-a', boardName: 'A板' },
		},
	],
	context: { contextType: 'agentFlow', nodes: [] },
	mode: 'agent',
});
const chatWithTargetMetadata = JSON.parse(requests[0].data);
assert(!Object.prototype.hasOwnProperty.call(chatWithTargetMetadata.messages[2], 'schematicTarget'),
	'UI schematicTarget metadata must not be sent to the Chat Completions API');

// 0.11.0：单次对话时限、流式思考过程、暂停生成与历史元数据。
const streamEncoder = new TextEncoder();
const sseFrame = (payload: any) => `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
const unlimitedTimeConfig = await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', conversationTimeLimitMinutes: null });
assert(unlimitedTimeConfig.conversationTimeLimitMinutes === null, 'conversation time limit null should mean unlimited');
let invalidTimeLimitError = '';
try {
	await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', conversationTimeLimitMinutes: 0 });
}
catch (error) {
	invalidTimeLimitError = String((error as any)?.message || error);
}
assert(invalidTimeLimitError.includes('留空'), 'invalid conversation time limit should be rejected');
await saveAiConfig({
	apiKey: 'sk-test',
	model: 'model-b',
	capabilities: {},
	searchRoundLimits: { deviceSearch: 15, webAccess: 15 },
	conversationTimeLimitMinutes: 30,
});

// 流式回答：reasoning_content + content 实时进入进度，结束后返回用时/步骤/思考内容。
const basicStreamId = 'stream-basic-1';
const basicChunks = [
	sseFrame({ model: 'stream-model', choices: [{ delta: { reasoning_content: '先分析电源树。' } }] }),
	sseFrame({ model: 'stream-model', choices: [{ delta: { reasoning_content: '再核对预算。' } }] }),
	sseFrame({ model: 'stream-model', choices: [{ delta: { content: '流式回答' } }] }),
	sseFrame({ model: 'stream-model', choices: [{ delta: { content: '完成。' } }] }),
	sseFrame({ model: 'stream-model', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { total_tokens: 42 } }),
	sseFrame('[DONE]'),
];
let basicReadIndex = 0;
let basicProgressObserved = false;
responder = async () => ({
	ok: true,
	status: 200,
	body: {
		getReader: () => ({
			read: async () => {
				if (basicReadIndex >= basicChunks.length)
					return { done: true };
				if (basicReadIndex > 0) {
					const progress = getAiChatProgress(basicStreamId);
					if (progress?.reasoning.includes('先分析电源树'))
						basicProgressObserved = true;
				}
				return { done: false, value: streamEncoder.encode(basicChunks[basicReadIndex++]) };
			},
			cancel: async () => {},
		}),
	},
});
requests.length = 0;
const basicStreamChat = await chatWithAi({
	messages: [{ role: 'user', content: '流式分析电源树' }],
	context: { contextType: 'agentFlow', nodes: [] },
	mode: 'agent',
	requestId: basicStreamId,
});
assert(basicStreamChat.content === '流式回答完成。' && basicStreamChat.reasoning === '先分析电源树。再核对预算。'
	&& basicStreamChat.stopped !== true && (basicStreamChat.durationMs || 0) >= 0,
	'streaming chat should return accumulated content, reasoning and duration');
assert(Boolean(basicStreamChat.thinkingSteps?.some(step => step.kind === 'reasoning'))
	&& Boolean(basicStreamChat.thinkingSteps?.some(step => step.kind === 'content'))
	&& Boolean(basicStreamChat.thinkingSteps?.some(step => step.kind === 'done')),
	'streaming chat should expose thinking steps for reasoning/content/completion');
assert(basicProgressObserved, 'live progress should expose reasoning while streaming');
const basicProgress = getAiChatProgress(basicStreamId);
assert(basicProgress?.phase === 'done' && basicProgress.content === '流式回答完成。'
	&& basicProgress.reasoning === '先分析电源树。再核对预算。'
	&& basicProgress.steps.some(step => step.kind === 'done'),
	'final progress should retain content, reasoning and steps');
const basicRequestBody = JSON.parse(requests[0].data);
assert(basicRequestBody.stream === true && !('requestId' in basicRequestBody)
	&& basicRequestBody.messages[0].content.includes('## 单次对话时限')
	&& basicRequestBody.messages[0].content.includes('30 分钟'),
	'streaming request should set stream:true, keep requestId out of model messages and describe time limit');

// 流式工具轮：工具调用块跨 SSE 分片仍能被识别，执行后继续流式回答。
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: { deviceSearch: true }, searchRoundLimits: { deviceSearch: 15, webAccess: 15 }, conversationTimeLimitMinutes: 30 });
const streamToolId = 'stream-tool-1';
let streamToolRound = 0;
responder = async () => {
	streamToolRound++;
	const chunks = streamToolRound === 1
		? [
				sseFrame({ choices: [{ delta: { reasoning_content: '需要搜索 TPS55288。' } }] }),
				sseFrame({ choices: [{ delta: { content: '先查元件库。\n```powerbudget-tool-call\n' } }] }),
				sseFrame({ choices: [{ delta: { content: `${JSON.stringify({ tool: 'searchDevices', arguments: { keyword: 'TPS55288', limit: 2 } })}\n\`\`\`` } }] }),
				sseFrame('[DONE]'),
			]
		: [
				sseFrame({ choices: [{ delta: { content: '流式搜索已完成。' } }] }),
				sseFrame('[DONE]'),
			];
	let index = 0;
	return {
		ok: true,
		status: 200,
		body: {
			getReader: () => ({
				read: async () => index < chunks.length ? { done: false, value: streamEncoder.encode(chunks[index++]) } : { done: true },
				cancel: async () => {},
			}),
		},
	};
};
requests.length = 0;
const streamToolChat = await chatWithAi({
	messages: [{ role: 'user', content: '流式查 TPS55288' }],
	context: { contextType: 'agentFlow', nodes: [] },
	mode: 'agent',
	requestId: streamToolId,
});
assert(streamToolChat.content === '流式搜索已完成。' && streamToolChat.toolTrace?.length === 1
	&& streamToolChat.toolTrace[0].tool === 'searchDevices' && streamToolChat.toolTrace[0].ok,
	'streamed tool-call block should execute and continue to final streamed answer');
assert(Boolean(streamToolChat.thinkingSteps?.some(step => step.kind === 'tool'))
	&& Boolean(streamToolChat.thinkingSteps?.some(step => step.kind === 'tool-result'))
	&& streamToolChat.thinkingSteps?.filter(step => step.kind === 'model').length === 2,
	'streaming tool loop should record model/tool/tool-result steps');
assert(requests.length === 2, 'streaming tool loop should make two AI requests');
const streamToolProgress = getAiChatProgress(streamToolId);
assert(streamToolProgress?.phase === 'done' && streamToolProgress.content === '流式搜索已完成。'
	&& streamToolProgress.steps.some(step => step.kind === 'tool-result'), 'tool progress should finish with tool result steps');

// 暂停生成：mid-stream cancel 保留部分内容/思考过程并返回 paused。
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: {}, searchRoundLimits: { deviceSearch: 15, webAccess: 15 }, conversationTimeLimitMinutes: 30 });
const cancelId = 'stream-cancel-1';
let cancelReadCalls = 0;
let cancelReaderCalled = false;
let cancelPendingResolve: ((value: any) => void) | null = null;
let cancelApiResult = false;
responder = async () => ({
	ok: true,
	status: 200,
	body: {
		getReader: () => ({
			read: async () => {
				cancelReadCalls++;
				if (cancelReadCalls === 1)
					return { done: false, value: streamEncoder.encode(sseFrame({ choices: [{ delta: { reasoning_content: '先想步骤。' } }] })) };
				if (cancelReadCalls === 2)
					return { done: false, value: streamEncoder.encode(sseFrame({ choices: [{ delta: { content: '部分回答' } }] })) };
				return await new Promise(resolve => { cancelPendingResolve = resolve; });
			},
			cancel: async () => {
				cancelReaderCalled = true;
				cancelPendingResolve?.({ done: true });
			},
		}),
	},
});
const cancelTimer = setTimeout(() => { cancelApiResult = cancelAiChatGeneration(cancelId); }, 30);
const cancelledChat = await chatWithAi({
	messages: [{ role: 'user', content: '暂停测试' }],
	context: { contextType: 'agentFlow', nodes: [] },
	mode: 'agent',
	requestId: cancelId,
});
clearTimeout(cancelTimer);
assert(cancelApiResult && cancelReaderCalled, 'cancel should find the job and cancel the stream reader');
assert(cancelledChat.stopped === true && cancelledChat.stopReason === 'user' && cancelledChat.content.includes('部分回答')
	&& String(cancelledChat.reasoning || '').includes('先想步骤'), 'pause should preserve partial content and reasoning');
assert(cancelledChat.thinkingSteps?.some(step => step.kind === 'paused'), 'paused result should include paused step');
assert(getAiChatProgress(cancelId)?.phase === 'paused' && getAiChatProgress(cancelId)?.content.includes('部分回答'),
	'cancelled progress should expose paused state and partial content');

// 单次对话时限：默认 30 分钟；设置 1 分钟流式生成时到点停止并保留部分内容。
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: {}, searchRoundLimits: { deviceSearch: 15, webAccess: 15 }, conversationTimeLimitMinutes: 1 });
const realDateNow = Date.now;
const timeLimitId = 'stream-timelimit-1';
let timeLimitReadCalls = 0;
responder = async () => ({
	ok: true,
	status: 200,
	body: {
		getReader: () => ({
			read: async () => {
				timeLimitReadCalls++;
				if (timeLimitReadCalls === 1)
					return { done: false, value: streamEncoder.encode(sseFrame({ choices: [{ delta: { content: '超时前的部分' } }] })) };
				if (timeLimitReadCalls === 2) {
					Date.now = () => realDateNow() + 70000;
					return { done: false, value: streamEncoder.encode(sseFrame({ choices: [{ delta: { content: '仍在输出' } }] })) };
				}
				return { done: true };
			},
			cancel: async () => {},
		}),
	},
});
let timeLimitChat: any;
try {
	timeLimitChat = await chatWithAi({
		messages: [{ role: 'user', content: '时限测试' }],
		context: { contextType: 'agentFlow', nodes: [] },
		mode: 'agent',
		requestId: timeLimitId,
	});
}
finally {
	Date.now = realDateNow;
}
assert(timeLimitChat.stopped === true && timeLimitChat.stopReason === 'time_limit'
	&& timeLimitChat.content.includes('超时前的部分') && (timeLimitChat.durationMs || 0) >= 60000,
	'conversation time limit should stop streaming and retain partial content/duration');
assert(getAiChatProgress(timeLimitId)?.phase === 'time-limit' && getAiChatProgress(timeLimitId)?.status.includes('时限'),
	'time limit progress should expose time-limit phase/status');

// 历史元数据：时长、思考内容、步骤与暂停状态随历史保存，但绝不发送给模型。
const metaHistorySaved = await saveAiHistory({
	projectId: 'history-meta-project',
	conversations: [{
		id: 'conv-meta',
		title: '元数据测试',
		createdAt: '2026-12-19T00:00:00.000Z',
		updatedAt: '2026-12-19T00:01:00.000Z',
		messages: [{
			role: 'assistant',
			content: '历史回复',
			durationMs: 1234,
			reasoning: '历史思考',
			thinkingSteps: [{ at: 10, kind: 'model', text: '第 1 轮' }],
			stopped: true,
			stopReason: 'user',
		}],
	}],
});
const metaHistoryRead = getAiHistory({ projectId: 'history-meta-project' });
assert(metaHistorySaved[0]?.messages[0]?.durationMs === 1234 && metaHistoryRead[0]?.messages[0]?.reasoning === '历史思考'
	&& metaHistoryRead[0]?.messages[0]?.thinkingSteps?.[0]?.text === '第 1 轮' && metaHistoryRead[0]?.messages[0]?.stopped === true,
	'AI history should preserve reply duration/thinking/stopped metadata');
responder = plainReply;
requests.length = 0;
await chatWithAi({
	messages: [
		{ role: 'user', content: '继续' },
		{
			role: 'assistant',
			content: '上一条回复',
			durationMs: 99,
			reasoning: '不能发送的内部思考',
			thinkingSteps: [{ text: '不能发送的步骤' }],
			stopped: true,
			stopReason: 'user',
		},
	],
	context: { contextType: 'agentFlow', nodes: [] },
});
const strippedMetaBody = JSON.parse(requests[0].data);
assert(!Object.prototype.hasOwnProperty.call(strippedMetaBody.messages[2], 'durationMs')
	&& !Object.prototype.hasOwnProperty.call(strippedMetaBody.messages[2], 'reasoning')
	&& !Object.prototype.hasOwnProperty.call(strippedMetaBody.messages[2], 'thinkingSteps')
	&& !Object.prototype.hasOwnProperty.call(strippedMetaBody.messages[2], 'stopped')
	&& !Object.prototype.hasOwnProperty.call(strippedMetaBody.messages[2], 'stopReason'),
	'reply metadata must be stripped before sending messages to the model');
await saveAiConfig({ apiKey: 'sk-test', model: 'model-b', capabilities: {}, searchRoundLimits: { deviceSearch: 15, webAccess: 15 }, conversationTimeLimitMinutes: 30 });

console.log(JSON.stringify({ ok: true, saved, updated, result, failure, unconfigured, historyRead, historyLimitError, historyMissingProjectError }, null, 2));
