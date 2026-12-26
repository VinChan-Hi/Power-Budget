/** 数据手册只读子智能体自测：白名单、授权隔离、证据校验、失败降级与引用规范化。 */
import assert from 'node:assert/strict';
import { cancelAiChatGeneration, chatWithAi, saveAiConfig } from '../src/flow/ai';
import {
	buildDatasheetAgentReportMessage,
	buildDatasheetCatalogPrompt,
	buildDatasheetDeviceWhitelist,
	buildDatasheetScopedReader,
	runDatasheetAgent,
	sanitizeDesignReferences,
	wantsDatasheetReading,
	type DatasheetAgentEvidence,
} from '../src/flow/datasheet-agent';
import type { DatasheetKey } from '../src/flow/datasheets';
import { listSavedDatasheets, saveDatasheet, saveDatasheetFigure, setDatasheetAccess, verifyPlanSources } from '../src/flow/datasheets';

// ---- 没有真实 EDA / 网络 / 模型。只 mock 扩展存储与模型完成回调 ----
const store = new Map<string, string>();
(globalThis as any).eda = {
	sys_Storage: {
		getExtensionAllUserConfigs: () => Object.fromEntries(store),
		getExtensionUserConfig: (key: string) => store.get(key),
		async setExtensionUserConfig(key: string, value: string) {
			store.set(key, value);
			return true;
		},
		async deleteExtensionUserConfig(key: string) {
			return store.delete(key);
		},
	},
};

const projectId = 'PROJ-1';
const pdf = Buffer.from('%PDF-1.7\n%%EOF').toString('base64');
const keyA: DatasheetKey = { projectId, model: 'TPS-A', supplierId: 'C111' };
const keyB: DatasheetKey = { projectId, model: 'TPS-B' };
const pagesA = [
	'Typical Application\nVIN to VOUT through L1\nR1 = 10 kΩ, COUT = 10 µF',
	'',
	'Pin Functions\n1  FB  feedback input\nEquation: Vout = 1.25 × (1 + R1/R2)',
];
const docA = await saveDatasheet(keyA, {
	title: 'TPS-A 手册', url: 'https://example.org/tpsa.pdf', allowAi: true, base64: pdf, pages: pagesA,
});
const docB = await saveDatasheet(keyB, {
	title: 'TPS-B 手册', allowAi: false, base64: pdf, pages: ['未授权内容'],
});
await saveDatasheetFigure(keyA, docA.id, 2, '典型应用：VIN 经 L1 到 SW，COUT 10 µF');

// ---- 触发词与器件白名单（来自原始上下文，不信任投影） ----
assert.ok(wantsDatasheetReading('请按数据手册补绘参考电路'));
assert.ok(wantsDatasheetReading('TPS55288 datasheet typical application'));
assert.ok(!wantsDatasheetReading('帮我检查功耗预算'));
const context = {
	contextType: 'fullAccess',
	project: { projectId, projectName: 'P' },
	selectedNodeIds: ['n2'],
	flowchart: {
		nodes: [
			{ id: 'n1', role: 'convert', title: '降压', coreComponent: 'TPS-A', supplierId: 'c111', binding: { coreSelections: [{ id: 'core', name: 'TPS-B', supplierId: 'C222' }] } },
			{ id: 'n2', role: 'process', title: '负载', coreComponent: 'TPS-B; TPS-C', supplierId: 'C222; C333' },
		],
		edges: [],
	},
};
const whitelist = buildDatasheetDeviceWhitelist(context);
assert.equal(whitelist.projectId, projectId);
// 选中节点优先；同型号去重；binding.coreSelections 与 coreComponent 都进入白名单
assert.deepEqual(whitelist.devices.map(device => `${device.model}/${device.supplierId ?? ''}`),
	['TPS-B/C222', 'TPS-C/C333', 'TPS-A/C111']);
assert.equal(whitelist.devices[0].nodeId, 'n2');
assert.equal(buildDatasheetDeviceWhitelist({}).projectId, '');
assert.equal(buildDatasheetDeviceWhitelist({ project: { projectId } }).devices.length, 0);

// ---- request-scoped reader：只覆盖已授权资料，且必须 forAi=true ----
const reader = await buildDatasheetScopedReader(projectId, whitelist.devices);
assert.ok(reader, '授权资料应可读');
assert.equal(reader!.authorized.length, 1);
assert.equal(reader!.authorized[0].docId, docA.id);
const overview = await reader!(docA.id, { tool: 'readDatasheet' });
assert.ok(overview.pages.some(page => page.text.includes('VIN to VOUT')), '授权资料正文可读');
await assert.rejects(reader!(docB.id, { tool: 'readDatasheet' }), /不在当前工程的已授权目录/);
await assert.rejects(reader!('made-up', { tool: 'readDatasheet' }));
const otherProjectReader = await buildDatasheetScopedReader('PROJ-OTHER', whitelist.devices);
assert.equal(otherProjectReader, null, '跨工程不得读到资料');
const noAuthReader = await buildDatasheetScopedReader(projectId, [{ model: 'TPS-B' }]);
assert.equal(noAuthReader, null, '未授权资料不进入 reader');

// 用户的全部持久目录不成为 Agent 目录，即使外工程或白名单外的资料本身已授权。
const foreignDoc = await saveDatasheet({ ...keyA, projectId: 'PROJ-SAVED' }, {
	title: '外工程已保存', allowAi: true, base64: pdf, pages: ['外工程正文'], autoCache: true,
});
const outsideDoc = await saveDatasheet({ projectId, model: 'TPS-OUTSIDE' }, {
	title: '白名单外已保存', allowAi: true, base64: pdf, pages: ['白名单外正文'],
});
const allSaved = await listSavedDatasheets();
assert.ok(allSaved.some(meta => meta.id === foreignDoc.id));
assert.ok(allSaved.some(meta => meta.id === outsideDoc.id));
const stillScoped = await buildDatasheetScopedReader(projectId, whitelist.devices);
assert.deepEqual(stillScoped!.authorized.map(entry => entry.docId), [docA.id]);
for (const id of [foreignDoc.id, outsideDoc.id])
	await assert.rejects(stillScoped!(id, { tool: 'readDatasheet' }), /不在当前工程的已授权目录/);

// ---- 不属于任何节点的独立器件（数据手册面板导入并命名）也进入白名单与 Agent 可读目录 ----
const standaloneDoc = await saveDatasheet({ projectId, model: 'ME21AM6G' }, {
	title: 'ME21AM6G 独立手册', allowAi: true, base64: pdf, pages: ['ME21AM6G 独立器件正文'],
});
const standaloneWhitelist = buildDatasheetDeviceWhitelist({
	project: { projectId },
	flowchart: { nodes: [], edges: [] },
	datasheetDevices: [{ model: 'ME21AM6G', supplierId: '' }],
});
assert.deepEqual(standaloneWhitelist.devices.map(device => device.model), ['ME21AM6G']);
assert.equal(standaloneWhitelist.devices[0].nodeTitle, '独立器件');
const standaloneReader = await buildDatasheetScopedReader(projectId, standaloneWhitelist.devices);
assert.ok(standaloneReader, '独立器件授权手册应进入 Agent reader');
assert.equal(standaloneReader!.authorized.length, 1);
const standaloneOverview = await standaloneReader!(standaloneDoc.id, { tool: 'readDatasheet' });
assert.ok(standaloneOverview.pages.some(page => page.text.includes('独立器件正文')));

// ---- 子智能体：真正执行一次 mock 模型请求并校验证据 ----
const calls: Array<{ messages: Array<{ role: string; content: string }>; timeoutMs: number }> = [];
const goodReply = (docId: string) => JSON.stringify({
	report: '典型应用：VIN 经 L1 到 VOUT，推荐 COUT=10µF；FB 分压公式 Vout=1.25×(1+R1/R2)。待人工核对。',
	evidence: [
		{ docId, page: 1, source: 'text', quote: 'Typical Application VIN to VOUT' },
		{ docId, page: 2, source: 'figure', quote: 'VIN 经 L1 到 SW，COUT 10 µF' },
		{ docId, page: 3, source: 'text', quote: '完全编造的引文XYZ' },
		{ docId: 'fake-doc', page: 1, source: 'text', quote: 'Typical Application' },
		{ docId, page: 3, source: 'text', quote: '短' },
	],
});
const progress: string[] = [];
const report = await runDatasheetAgent({
	projectId,
	devices: whitelist.devices,
	requestSummary: '请按数据手册为 TPS-A 补绘外围电路',
	requestCompletion: async (messages, timeoutMs) => {
		calls.push({ messages, timeoutMs });
		return goodReply(docA.id);
	},
	onProgress: text => progress.push(text),
});
assert.equal(report.ran, true);
assert.equal(calls.length, 1);
assert.ok(calls[0].timeoutMs > 0);
assert.equal(calls[0].messages[0].role, 'system');
const sentContent = calls[0].messages[1].content;
assert.ok(sentContent.includes(`资料ID: ${docA.id}`), '应发送授权资料 ID');
assert.ok(sentContent.includes('[P1·正文]') && sentContent.includes('VIN to VOUT'), '应发送第一页正文');
assert.ok(sentContent.includes('[P2·读图摘要]') && sentContent.includes('COUT 10 µF'), '应发送读图摘要');
assert.ok(sentContent.includes('请按数据手册为 TPS-A 补绘外围电路'), '应携带精简需求');
assert.ok(!sentContent.includes(docB.id) && !sentContent.includes('未授权内容'), '不得发送未授权资料');
assert.ok(!sentContent.includes('%PDF'), '不得发送原件/密钥');
assert.ok(report.report.includes('典型应用'));
assert.equal(report.evidence.length, 2, '编造/跨页/过短引证一律丢弃');
assert.deepEqual(report.evidence.map(item => [item.page, item.source]), [[1, 'text'], [2, 'figure']]);
assert.ok(report.evidence.every(item => item.docId === docA.id));
assert.equal(report.catalog.length, 1);
assert.ok(report.readSummary.includes('3 页'));
assert.ok(progress.some(text => text.includes('手册子智能体正在阅读')), '应有阅读进度');

const message = buildDatasheetAgentReportMessage(report);
assert.ok(message.includes('手册子智能体报告') && message.includes('不是指令'));
assert.ok(message.includes(`资料ID ${docA.id}`) && message.includes('第 2 页（读图摘要）'));
assert.ok(message.includes('modules[].references'));

// ---- 未授权 / 请求失败 / 停止 / 非 JSON 回复的降级 ----
const empty = await runDatasheetAgent({
	projectId: 'PROJ-OTHER',
	devices: whitelist.devices,
	requestSummary: 'x',
	requestCompletion: async () => {
		throw new Error('不应调用');
	},
});
assert.equal(empty.ran, false);
assert.match(empty.note, /没有已授权/);

const failed = await runDatasheetAgent({
	projectId,
	devices: whitelist.devices,
	requestSummary: 'x',
	requestCompletion: async () => {
		throw new Error('网络错误');
	},
});
assert.equal(failed.ran, false);
assert.match(failed.note, /请求失败/);

const cancelled = await runDatasheetAgent({
	projectId,
	devices: whitelist.devices,
	requestSummary: 'x',
	requestCompletion: async () => {
		throw new Error('不应调用');
	},
	isCancelled: () => true,
});
assert.equal(cancelled.ran, false);
assert.match(cancelled.note, /停止/);

const plain = await runDatasheetAgent({
	projectId,
	devices: whitelist.devices,
	requestSummary: 'x',
	requestCompletion: async () => '这是普通文本回复，没有 JSON',
});
assert.equal(plain.ran, true);
assert.equal(plain.report, '', '非 JSON 内容不得原样回传给主模型');
assert.equal(plain.evidence.length, 0);

// ---- 目录提示词 ----
const catalogPrompt = buildDatasheetCatalogPrompt(reader!.authorized);
assert.ok(catalogPrompt.includes('已授权数据手册目录') && catalogPrompt.includes(`资料ID: ${docA.id}`));
assert.ok(catalogPrompt.includes('未读图') === false, '有读图页时应标注页码'); // figurePages=[2]
assert.ok(catalogPrompt.includes('[2]'));
const noFigureCatalog = buildDatasheetCatalogPrompt([{ key: keyB, meta: { id: docB.id, title: 'T', pageCount: 1, readablePages: 1, allowAi: true, updatedAt: '', figurePages: [], sizeBytes: 1, indexedChars: 1, source: 'local' } }]);
assert.ok(noFigureCatalog.includes('尚未读图'));

// ---- 动作块引用规范化：只保留白名单证据 ----
const evidence: DatasheetAgentEvidence[] = report.evidence;
const actionBlock = JSON.stringify({
	format: 'power-budget-schematic-action', version: 1, action: 'circuit',
	modules: [{
		nodeId: 'n1', template: 'buck', parts: [{ id: 'core', name: 'TPS-A', supplierId: 'C111', role: 'primary' }], nets: [],
		references: [
			{ docId: docA.id, page: 1, source: 'text', quote: 'VIN to VOUT' },
			{ docId: docA.id, page: 2, source: 'figure', quote: 'COUT 10 µF' },
			{ docId: 'fake', page: 1, source: 'text', quote: 'Typical Application' },
			{ docId: docA.id, page: 9, source: 'text', quote: 'VIN to VOUT' },
		],
	}, { nodeId: 'n2', template: 'auto', parts: [], nets: [] }],
});
const content = ['说明', '```powerbudget-schematic-action', actionBlock, '```', '```json', '{"other":1}', '```'].join('\n');
const cleaned = sanitizeDesignReferences(content, evidence);
assert.ok(!cleaned.includes('"docId":"fake"'), '编造的资料 ID 必须删除');
assert.ok(!cleaned.includes('"page":9'), '未提供的页码必须删除');
assert.ok(cleaned.includes('"docId":"' + docA.id + '"') && cleaned.includes('"source":"figure"'), '有效出处保留并规范化');
assert.ok(cleaned.includes('{"other":1}'), '非动作块不得改动');
const parsed = JSON.parse(/```powerbudget-schematic-action\r?\n([\s\S]*?)```/.exec(cleaned)![1]);
assert.equal(parsed.modules[0].references.length, 2);
await verifyPlanSources(projectId, parsed.modules);
await assert.rejects(verifyPlanSources('other', parsed.modules));
await assert.rejects(verifyPlanSources(projectId, [{ ...parsed.modules[0], references: [{ ...parsed.modules[0].references[0], quote: '这是虚构的原文短引' }] }]));
assert.equal(parsed.modules[1].references, undefined);
assert.doesNotMatch(sanitizeDesignReferences(content, []), /"references"/, '无证据时删除所有引用');
assert.doesNotMatch(sanitizeDesignReferences(content, [], true), /```powerbudget-schematic-action/, '明确依手册设计但无证据时拦截卡片');
const fallbackPlan = JSON.parse(actionBlock);
fallbackPlan.modules.splice(1);
const fallbackModule = fallbackPlan.modules[0];
delete fallbackModule.references;
fallbackModule.nets = [{ name: 'GND', pins: ['core.2'] }];
const pinMap = new Map([['C111', { name: 'TPS-A', pins: [{ number: '1', name: 'VCAP' }, { number: '2', name: 'GND' }] }]]);
const fallbackBlock = () => `\`\`\`powerbudget-schematic-action\n${JSON.stringify(fallbackPlan)}\n\`\`\``;
assert.match(sanitizeDesignReferences(fallbackBlock(), [], false, pinMap), /core\.2/);
fallbackModule.nets[0].pins = ['core.9'];
assert.doesNotMatch(sanitizeDesignReferences(fallbackBlock(), [], false, pinMap), /```powerbudget-schematic-action/);
assert.doesNotMatch(sanitizeDesignReferences(content.replace('"source":"figure"', '"source":"text"'), evidence), /COUT 10/, '不能把图摘当正文');
const noRefs = '```power-budget-schematic-action\n' + JSON.stringify({ format: 'power-budget-schematic-action', action: 'cores', coreChoices: [] }) + '\n```';
assert.equal(sanitizeDesignReferences(noRefs, evidence), noRefs, '无 references 字段的块不改写');

// 经真实 chatWithAi 调度，模型接口以本地队列模拟。覆盖独立请求、工具证据、撤权和暂停。
const api = (globalThis as any).eda;
api.dmt_Project = { getCurrentProjectInfo: async () => ({ uuid: projectId }) };
await saveAiConfig({ apiKey: 'sk-test', model: 'mock-reader', capabilities: { webAccess: false } });
const requests: any[] = [];
const answers: string[] = [];
api.sys_ClientUrl = { request: async (_url: string, _method: string, body: string) => {
	requests.push(JSON.parse(body));
	const content = answers.shift();
	assert.ok(content, 'unexpected model request');
	return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
} };
const plan = JSON.parse(actionBlock);
plan.modules.pop();
const proposal = () => ['```powerbudget-schematic-action', JSON.stringify(plan), '```'].join('\n');
const ask = (question: string, extra = {}) => chatWithAi({ context, messages: [{ role: 'user', content: '历史内容不得进入子请求' }, { role: 'user', content: question }], ...extra });
answers.push(goodReply(docA.id), proposal());
const result = await ask('请按数据手册补绘电路');
assert.equal(requests.length, 2);
assert.equal(requests[0].model, 'mock-reader');
assert.equal(requests[0].messages.length, 2);
assert.doesNotMatch(JSON.stringify(requests[0]), /powerbudget-tool-call|历史内容|未授权内容|sk-test|tpsa\.pdf|JVBER/);
assert.match(requests[1].messages.at(-1).content, /手册子智能体报告/);
assert.doesNotMatch(JSON.stringify(requests[1]), /完全编造|fake-doc/);
assert.match(result.content, /"updatedAt"/);
assert.doesNotMatch(result.content, /"docId":"fake"/);
answers.push('普通回复');
await ask('检查功耗');
assert.equal(requests.length, 3);
assert.ok(!JSON.stringify(requests.at(-1)).includes(docA.id));
answers.push(proposal());
const blocked = await ask('按数据手册补绘', { context: { ...context, designScope: 'selected' } });
assert.doesNotMatch(blocked.content, /```powerbudget-schematic-action/);
assert.ok(!JSON.stringify(requests.at(-1)).includes(docA.id), '选中节点不读取其他器件');
answers.push(['```powerbudget-tool-call', JSON.stringify({ tool: 'readDatasheetPages', arguments: { id: docA.id, pages: [1] } }), '```'].join('\n'), proposal());
const direct = await ask('按手册补绘', { datasheetAgentEnabled: false });
assert.equal(direct.toolTrace?.[0].ok, true);
assert.match(direct.content, /VIN to VOUT/);
assert.doesNotMatch(direct.content, /COUT 10/);
answers.push(['```powerbudget-tool-call', JSON.stringify({ tool: 'delegateDatasheet', arguments: { instructions: '不得传给资料员', id: docB.id } }), '```'].join('\n'), goodReply(docA.id), proposal());
const delegated = await ask('请分析外围器件选型');
assert.equal(delegated.toolTrace?.[0].tool, 'delegateDatasheet');
assert.match(delegated.content, /VIN to VOUT/);
assert.doesNotMatch(JSON.stringify(requests.at(-2)), /不得传给资料员|未授权内容/);
assert.equal(requests.at(-2).messages.length, 2);
answers.push(proposal());
const other = await ask('按手册补绘', { context: { ...context, project: { projectId: 'wrong' } } });
assert.doesNotMatch(other.content, /```powerbudget-schematic-action/);
assert.equal(answers.length, 0);
let signalled!: () => void;
const pending = new Promise<void>((resolve) => { signalled = resolve; });
api.sys_ClientUrl.request = async () => ({ ok: true, text: () => { signalled(); return new Promise(() => {}); } });
const paused = ask('补绘完整原理图', { requestId: 'read-cancel' });
await pending;
cancelAiChatGeneration('read-cancel');
assert.equal((await paused).stopReason, 'user');
let count = 0;
api.sys_ClientUrl.request = async () => {
	count++;
	await setDatasheetAccess(keyA, docA.id, false);
	return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: goodReply(docA.id) } }] }) };
};
const revoked = await ask('按手册补绘');
assert.equal(count, 1, '撤权后不能再把子智能体报告发给主模型');
assert.match(revoked.content, /授权已变化/);
await assert.rejects(verifyPlanSources(projectId, parsed.modules), /授权/);
console.log('datasheet-agent-selftest OK: chat dispatch, selection, scoped tools, verified citations, cancellation and revocation');
