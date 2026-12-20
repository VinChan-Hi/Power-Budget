import { aiSkillCapabilityKey, buildAiSkillAdaptMessages, buildAiSkillAnalysisMessages } from '../src/flow/ai-skill-compat';
import { inferSkillScope, inspectSkillRules, selectSkillRules } from '../src/flow/skill-rules';

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

const full = { contextType: 'fullAccess' };
const legacy = '# Power Tree Helper\nWhen reviewing, calculate the LDO voltage drop and use SEARCH_DEVICE_FOR_BINDING.';
for (const source of [legacy, '# Partial\nPARTIAL_SKILL_TOKEN\nUse unsupported CLI for one optional step.', '# 旧规则\n\n- 给出推导过程。\n  - 说明依据。'])
	assert(selectSkillRules(source, '使用我的 Skill', full) === source, 'ordinary old skills retain the complete original Markdown');
assert(selectSkillRules('# Incompatible Adapter\nADAPTED_SKILL_TOKEN\n外部 PCB 步骤改为用户手动完成。', '使用适配后的 Skill', full).includes('ADAPTED_SKILL_TOKEN'), 'a manual-only note should not erase the rest of an adapted skill');
assert(inferSkillScope('继续', { ...full, designScope: 'selected' }) === 'schematic', 'selected node');
assert(inferSkillScope('评审电源树', full) === 'review', 'review precedes domain');
assert(inferSkillScope('从电源树生成原理图', full) === 'schematic', 'the requested output is a schematic');
for (const subject of ['当前整棵电源树', '选中节点']) {
	assert(inferSkillScope(`请为${subject}推荐核心器件候选，按节点提供选型卡供我选择后放置。`, full) === 'schematic', 'core selection button');
	assert(inferSkillScope(`请为${subject}补绘完整原理图，复用已确认器件，按节点划区绑定；先核对引脚和设计条件。检查器件选型。`, full) === 'schematic', 'circuit design button');
}
assert(inferSkillScope('检查电源树并进行核心器件选型', full) === 'schematic', 'core selection with preflight');
assert(inferSkillScope('只核对原理图，不要补绘', full) === 'review', 'read-only constraint');
assert(inferSkillScope('继续', { contextType: 'agentFlow' }) === 'flow', 'flow workspace');
assert(inferSkillScope('继续', { contextType: 'schematicFlow' }) === 'review', 'read-only workspace');
assert(inferSkillScope('继续', { ...full, skillScope: 'review' }) === 'review', 'explicit scene');

const skill = [
	'# 设计规范',
	'## 流程图',
	'FLOW_ONLY 分支需预留电流裕量。',
	'## 只读审查',
	'REVIEW_ONLY 核对输入电压与器件额定值。',
	'自动修复并写入 BAD_WRITE',
	'```powerbudget-schematic-action',
	'{"action":"modify", "operations": ["BAD_ACTION"]}',
	'```',
	'## 原理图',
	'SCH_ONLY 输入保护布局用 protection 模板。',
	'Buck-Boost 布局模板，颜色 #0077ee，字号 16。',
	'避免套用 buck 模板。',
	'template = unsupportedTpl',
	'见 [详表](references/sub/说明 示例.md)。',
	'## PCB',
	'45° 布线、禁 T 型。',
	'### 线长',
	'P_ONLY 约束另见 `rules/base.md`。',
	'<!-- pb-skill-reference: references/sub/说明 示例.md -->',
	'REF_S 参见 [子项](./next.md#details)，以及 `../../rules/missing.yml`。',
	'执行 scripts/private.py BAD_SCRIPT',
	'<!-- pb-skill-reference: references/sub/next.md -->',
	'REF_NESTED 返回 [主表](说明 示例.md)。',
	'<!-- pb-skill-reference: rules/base.md -->',
	'P_NESTED 采用禁布区。',
].join('\r\n');

const scan = inspectSkillRules(skill);
for (const category of ['pcb', 'flow', 'review', 'schematic', 'style', 'template', 'script', 'reference', 'missing'])
	assert(scan.items.some(item => item.category === category && item.label && item.detail), `inspection: ${category}`);
assert(scan.references.length === 3 && scan.missing.join(',') === 'rules/missing.yml', `nested links, spaces, anchors and cycles: ${scan.missing}`);
assert(scan.templates.join(',') === 'protection,buckboost', `only compatible templates: ${scan.templates}`);
assert(scan.scripts.some(item => item.includes('scripts/private.py')), 'private attachment is non-executable');
assert(selectSkillRules(skill, '天气如何', full) === '', 'unrelated request should not inject a skill');
assert(selectSkillRules('## PCB\n转弯用 45 度', '补绘原理图', full) === '', 'board-only skill must not reach schematics');
const sch = selectSkillRules(skill, '补绘原理图', full);
for (const token of ['SCH_ONLY', 'REF_S', 'REF_NESTED', '样式仅作建议', 'modules[].template：protection、buckboost', '用户可改选'])
	assert(sch.includes(token), `schematic: ${token}`);
assert(!/FLOW_ONLY|REVIEW_ONLY|P_ONLY|P_NESTED|45°|禁 T 型|BAD_|private\.py|unsupportedTpl/.test(sch), 'no board rules, actions, private scripts, unrecognized templates or unrelated attachments');
const pcb = selectSkillRules(skill, '分析 PCB 布线', full);
assert(pcb.includes('P_NESTED') && pcb.includes('45°') && !pcb.includes('SCH_ONLY'), 'board rules limited to explicit board requests');
const flow = selectSkillRules(skill, '设计电源树', { contextType: 'agentFlow' });
assert(flow.includes('FLOW_ONLY') && !/BAD_|REVIEW_ONLY|SCH_ONLY|P_ONLY|REF_S/.test(flow), 'flow rules remain separate');
const review = selectSkillRules(skill, '评审原理图', { contextType: 'schematicFlow' });
assert(review.includes('REVIEW_ONLY') && !/BAD_|FLOW_ONLY|SCH_ONLY|P_ONLY|REF_S/.test(review), 'review cannot trigger writes or attach other scenes');

const caps = { deviceSearch: true, webAccess: false, schematicRead: true, schematicGenerate: true, schematicModify: false };
const key = aiSkillCapabilityKey(caps);
assert(key.includes('0.15.0') && key !== aiSkillCapabilityKey(caps, true) && key !== aiSkillCapabilityKey({ ...caps, webAccess: true }), 'version and capability changes invalidate the check');
const source = { scope: 'review' as const, name: 'test', content: skill };
for (const messages of [buildAiSkillAnalysisMessages(source, caps), buildAiSkillAdaptMessages({ skill: source, capabilities: caps })]) {
	const prompt = messages.map(m => m.content).join('\n');
	for (const token of ['使用场景：review', '缺少依赖', '元件库搜索（searchDevices', 'coreChoices', 'nodeTask', 'devicePins', '用户授权', 'delegateDatasheet', 'modules[].references', '原理图检查', 'DRC', 'protection', 'buckboost', 'kind:"return"', '负极和地无需核心件', '已关闭', '用户确认'])
		assert(prompt.includes(token), `capability brief: ${token}`);
}

console.log('skill-rules self-test passed');
