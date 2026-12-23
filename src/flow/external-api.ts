/**
 * Power Budget 对外（外部 Agent / 嘉立创 MCP）可调用接口。
 *
 * 外部 Agent 不经过内置助手上下文，直接通过 lceda-pro 的 MCP：
 *   lceda-pro.call → path:"invoke" → external.powerBudget.*
 * 这里仅注册能力与 Skill 读取入口；写入前由调用方负责向用户确认。
 */
import extensionConfig from '../../extension.json' with { type: 'json' };
import powerBudgetMcpSkillSource from '../../Skill/power-budget-mcp/SKILL.md';
import { AI_AGENT_DRAWING_PROMPT } from './agent-prompt';
import { chatWithAi, getAiCapabilities, getUsableAiSkills } from './ai';
import { getBuiltinAiSkills } from './builtin-skills';
import { dispatchCliEdaTask } from './eda-dispatch';
import {
	applyFlowGraph,
	applySchematicOperations,
	captureSelection,
	generateFromFlow,
	getContext,
	getStoredFlow,
	readSchematicSnapshot,
	readStoredGraph,
	searchDevices,
	status,
} from './engine';

export interface PowerBudgetExternalSkill {
	id: string;
	name: string;
	description: string;
	source: string;
	kind: 'builtin' | 'custom';
	chars: number;
	content?: string;
	compatibilityStatus?: string;
}

function stripFrontmatter(raw: string): string {
	return String(raw || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}

function allExternalSkills(includeContent = false): PowerBudgetExternalSkill[] {
	const mcpGuide = stripFrontmatter(powerBudgetMcpSkillSource);
	const builtin: PowerBudgetExternalSkill[] = [
		{
			id: 'power-tree-drawing',
			name: '绘制电源树（Agent 绘图协议）',
			description: 'Power Budget 的电源树建模规范、完整绘图协议、LDO 压差与走线规则。',
			source: 'src/flow/agent-prompt.ts（AI_AGENT_DRAWING_PROMPT）',
			kind: 'builtin',
			chars: AI_AGENT_DRAWING_PROMPT.length,
			content: AI_AGENT_DRAWING_PROMPT,
		},
		...getBuiltinAiSkills().map(skill => ({
			id: skill.id,
			name: skill.name,
			description: skill.description,
			source: skill.source,
			kind: 'builtin' as const,
			chars: skill.content.length,
			content: skill.content,
		})),
		{
			id: 'power-budget-mcp',
			name: 'Power Budget MCP 调用指南',
			description: '外部 Agent 通过嘉立创 MCP 读取技能并调用 Power Budget external API 的说明。',
			source: 'Skill/power-budget-mcp/SKILL.md',
			kind: 'builtin',
			chars: mcpGuide.length,
			content: mcpGuide,
		},
	];
	const custom: PowerBudgetExternalSkill[] = getUsableAiSkills(getAiCapabilities()).map(skill => ({
		id: skill.id,
		name: skill.name,
		description: skill.description,
		source: skill.source,
		kind: 'custom' as const,
		chars: skill.chars,
		content: skill.content,
		compatibilityStatus: skill.compatibilityStatus,
	}));
	const skills = [...builtin, ...custom];
	return skills.map((skill) => {
		const { content, ...meta } = skill;
		return includeContent ? skill : meta;
	});
}

function externalListSkills(input?: unknown): { count: number; skills: PowerBudgetExternalSkill[] } {
	const data = input && typeof input === 'object' ? input as Record<string, unknown> : {};
	const skills = allExternalSkills(data.includeContent === true);
	return { count: skills.length, skills };
}

function externalGetSkill(input?: unknown): PowerBudgetExternalSkill {
	const lookup = typeof input === 'string' ? input.trim() : String((input as any)?.id ?? (input as any)?.name ?? (input as any)?.source ?? '').trim();
	if (!lookup)
		throw new Error('getSkill 需要 id（可用 listSkills 查看）。');
	const skills = allExternalSkills(true);
	const found = skills.find(skill => skill.id === lookup)
		|| skills.find(skill => skill.name === lookup)
		|| skills.find(skill => skill.source === lookup);
	if (!found)
		throw new Error(`找不到 Skill「${lookup}」；可用 ID：${skills.map(skill => skill.id).join('、')}`);
	return found;
}

async function externalApplyFlow(input?: unknown): Promise<unknown> {
	let data: Record<string, unknown> = {};
	if (input && typeof input === 'object' && !Array.isArray(input))
		data = input as Record<string, unknown>;
	const graph = (data.graph && typeof data.graph === 'object' ? data.graph : data) as any;
	if (!graph || !Array.isArray(graph.nodes))
		throw new Error('applyFlow 需要 {graph, mode?, removeNodes?} 或完整 FlowGraph（nodes/edges）。');
	const options: { mode?: 'replace' | 'merge'; removeNodes?: string[] } = {};
	if (data.mode !== undefined)
		options.mode = String(data.mode).trim() === 'merge' ? 'merge' : 'replace';
	if (Array.isArray(data.removeNodes))
		options.removeNodes = data.removeNodes.map(String);
	return await applyFlowGraph(graph, options);
}

async function externalGenerate(input?: unknown): Promise<unknown> {
	let graph: any;
	if (input && typeof input === 'object' && !Array.isArray(input)) {
		const data = input as Record<string, any>;
		if (data.graph && typeof data.graph === 'object')
			graph = data.graph;
		else if (Array.isArray(data.nodes))
			graph = data;
	}
	const context = await getContext();
	const target = graph ?? await readStoredGraph(context.projectId);
	if (!target || !Array.isArray(target.nodes) || !target.nodes.length)
		throw new Error('没有可生成的流程图：先 applyFlow 保存，或传入 graph。');
	return await generateFromFlow(target, context);
}

async function externalApplySchematicOperations(input?: unknown): Promise<unknown> {
	let operations: unknown[] = [];
	if (Array.isArray(input))
		operations = input;
	else if (input && typeof input === 'object' && Array.isArray((input as any).operations))
		operations = (input as any).operations;
	if (!operations.length)
		throw new Error('applySchematicOperations 需要 {operations:[...]}。');
	return await applySchematicOperations(operations);
}

async function externalSearchDevices(input?: unknown): Promise<unknown> {
	let keyword = '';
	let limit = 20;
	if (typeof input === 'string') {
		keyword = input.trim();
	}
	else if (input && typeof input === 'object') {
		const data = input as Record<string, unknown>;
		keyword = String(data.keyword ?? data.query ?? '').trim();
		limit = Math.max(1, Math.min(20, Math.round(Number(data.limit) || 20)));
	}
	if (!keyword)
		throw new Error('searchDevices 需要 {keyword, limit?}。');
	return await searchDevices(keyword, limit);
}

/**
 * 外部 Agent 调用内置助手问答。
 * 自动按 fullAccess 上下文运行；默认附带当前流程图与原理图快照（如果可读）。
 * 需要扩展里已配置 Chat Completions API；不会创建历史对话，也不会自动执行返回内容里的动作块。
 */
async function externalAskAssistant(input?: unknown): Promise<{ answer: string; model: string; usage?: unknown }> {
	let question = '';
	let suppliedContext: Record<string, unknown> | null = null;
	let includeCurrentContext = true;
	if (typeof input === 'string') {
		question = input.trim();
	}
	else if (input && typeof input === 'object') {
		const data = input as Record<string, any>;
		question = String(data.question ?? data.prompt ?? '').trim();
		if (data.context && typeof data.context === 'object' && !Array.isArray(data.context))
			suppliedContext = data.context as Record<string, unknown>;
		if (data.includeCurrentContext === false)
			includeCurrentContext = false;
	}
	if (!question)
		throw new Error('askAssistant 需要 {question}。');
	if (question.length > 12000)
		throw new Error('askAssistant 的 question 最多 12000 字符。');
	const context: Record<string, any> = { ...(suppliedContext || {}), contextType: 'fullAccess' };
	if (includeCurrentContext && !suppliedContext) {
		try {
			const ctx = await getContext();
			context.project = {
				projectId: ctx.projectId,
				projectName: ctx.projectName,
				schematicUuid: ctx.schematicUuid,
				schematicName: ctx.schematicName,
				pageUuid: ctx.pageUuid,
				pageName: ctx.pageName,
			};
			context.flowchartTitle = ctx.projectName;
		}
		catch {
			// 没有打开工程时仍允许做通用问答。
		}
		try {
			const stored = await getStoredFlow();
			const graph: any = stored?.graph;
			if (graph && Array.isArray(graph.nodes)) {
				context.flowchart = {
					nodeCount: graph.nodes.length,
					edgeCount: Array.isArray(graph.edges) ? graph.edges.length : 0,
					budget: graph.budget,
					nodes: graph.nodes,
					edges: graph.edges,
				};
				if (!context.flowchartTitle && graph.title)
					context.flowchartTitle = graph.title;
			}
		}
		catch {
			// 读取流程图失败不影响问答。
		}
		try {
			const snapshot = await readSchematicSnapshot();
			context.schematic = { snapshot };
		}
		catch {
			// 当前没有原理图或图页时省略快照。
		}
	}
	let result: { content: string; model: string; usage?: unknown };
	try {
		result = await chatWithAi({
			excludeDatasheets: true, // 外部调用者可自行提交上下文，不由此获得本地手册权限。
			messages: [{ role: 'user', content: question }],
			context,
			mode: 'agent',
		});
	}
	catch (error) {
		throw new Error(`内置预算助手调用失败：${String((error as any)?.message || error)}`);
	}
	return {
		answer: result.content,
		model: result.model,
		...(result.usage === undefined ? {} : { usage: result.usage }),
	};
}

interface ExternalApiDefinition {
	name: string;
	title: string;
	description: string;
	params?: Array<{ name: string; type?: string; description?: string; required?: boolean }>;
	returns?: { type?: string; description?: string };
	call: (...args: any[]) => any;
}

const EXTERNAL_API_DEFINITIONS: ExternalApiDefinition[] = [
	{
		name: 'dispatchEdaTask',
		title: '执行当前插件已授权的单次 EDA 任务',
		description: '仅供内置 CLI 执行器回调，按一次性票据领取已锁定目标的任务；不接受代码、模型命令或任意方法名。',
		params: [{ name: 'ticket', type: 'string', description: '本次执行的临时票据', required: true }],
		returns: { type: 'Promise<{accepted:boolean}>', description: '仅表示已领取；实际结果由发起端等待回读' },
		call: dispatchCliEdaTask,
	},
	{
		name: 'listSkills',
		title: '列出 Power Budget 技能',
		description: '返回内置技能与已确认且检测有效的自定义 Skill 元数据。可传 {includeContent:true} 一并返回正文。',
		params: [{ name: 'includeContent', type: 'boolean', description: '是否包含 Skill 正文（默认 false）' }],
		returns: { type: 'Promise<{count, skills}>', description: 'Skill 列表' },
		call: externalListSkills,
	},
	{
		name: 'getSkill',
		title: '读取 Power Budget 技能',
		description: '按 id / name / source 读取一份 Skill 的完整 Markdown 正文。例如 id="power-tree-drawing"。',
		params: [{ name: 'id', type: 'string', description: 'Skill ID，可用 listSkills 查询', required: true }],
		returns: { type: 'Promise<PowerBudgetExternalSkill>', description: '含 content 的 Skill' },
		call: externalGetSkill,
	},
	{
		name: 'status',
		title: '读取当前上下文',
		description: '返回当前工程、原理图上下文与流程图规模。',
		returns: { type: 'Promise<{context,nodeCount,bindingCount}>', description: '当前上下文状态' },
		call: () => status(),
	},
	{
		name: 'getFlow',
		title: '读取流程图',
		description: '读取当前工程已保存的流程图与修订号，供外部 Agent 继续分析/剪枝。',
		returns: { type: 'Promise<{graph?,revision}>', description: '流程图与修订号' },
		call: () => getStoredFlow(),
	},
	{
		name: 'applyFlow',
		title: '写入流程图',
		description: '写入/覆盖/合并流程图。参数 {graph, mode?:"replace"|"merge", removeNodes?:string[]}；写入前调用方需向用户确认。',
		params: [
			{ name: 'graph', type: 'FlowGraph', description: '完整 FlowGraph', required: true },
			{ name: 'mode', type: 'string', description: 'replace 或 merge（默认 replace）' },
			{ name: 'removeNodes', type: 'string[]', description: 'merge 时可剪枝的节点 id' },
		],
		returns: { type: 'Promise<{revision,nodes,edges,added,updated,removed}>', description: '写入结果' },
		call: externalApplyFlow,
	},
	{
		name: 'generate',
		title: '生成原理图',
		description: '按传入/已保存的流程图生成到当前原理图页。参数 {graph?}；写入前调用方需向用户确认。',
		params: [{ name: 'graph', type: 'FlowGraph', description: '可选；不传时使用已保存的流程图' }],
		returns: { type: 'Promise<GenerateResult>', description: '生成结果' },
		call: externalGenerate,
	},
	{
		name: 'readSchematicSnapshot',
		title: '读取原理图快照',
		description: '读取当前原理图页快照：器件、引脚/网络、导线、网络标记、图框与安全区。',
		returns: { type: 'Promise<SchematicSnapshot>', description: '原理图快照' },
		call: () => readSchematicSnapshot(),
	},
	{
		name: 'applySchematicOperations',
		title: '修改原理图',
		description: '用同一 operations 协议修改当前原理图。参数 {operations:[...]}；写入前调用方需向用户确认。',
		params: [{ name: 'operations', type: 'unknown[]', description: '原理图操作列表', required: true }],
		returns: { type: 'Promise<SchematicOperationsResult>', description: '逐项执行结果' },
		call: externalApplySchematicOperations,
	},
	{
		name: 'searchDevices',
		title: '检索元件库',
		description: '按关键词查询嘉立创元件库，返回真实 libraryUuid/symbolUuid 等。参数 {keyword, limit?}。',
		params: [
			{ name: 'keyword', type: 'string', description: '型号或关键词', required: true },
			{ name: 'limit', type: 'number', description: '返回数量，1–20（默认 20）' },
		],
		returns: { type: 'Promise<DeviceSummary[]>', description: '候选器件' },
		call: externalSearchDevices,
	},
	{
		name: 'captureSelection',
		title: '读取原理图选区',
		description: '读取当前激活原理图页的选区与图元信息。',
		returns: { type: 'Promise<unknown>', description: '当前选区' },
		call: () => captureSelection(),
	},
	{
		name: 'askAssistant',
		title: '调用内置预算助手问答',
		description: '把问题交给扩展中已配置 API 的内置预算助手，自动按「完全权限」上下文回答。参数 {question, context?, includeCurrentContext?}；未配置 API 时失败。',
		params: [
			{ name: 'question', type: 'string', description: '要询问的问题', required: true },
			{ name: 'context', type: 'object', description: '可选的上下文 JSON（不传时自动带上当前流程图/原理图快照）' },
			{ name: 'includeCurrentContext', type: 'boolean', description: '默认 true；传 false 可不附带当前工程上下文' },
		],
		returns: { type: 'Promise<{answer,model,usage?}>', description: '助手回答' },
		call: externalAskAssistant,
	},
];

const EXTERNAL_API_MARK = '__powerBudgetExternalApiVersion';

/** 在扩展激活时注册 external.powerBudget.*，供 lceda-pro MCP 的 invoke 代码调用。 */
export function registerPowerBudgetExternalApi(): boolean {
	const extApi = (eda as any)?.sys_ExternalApi;
	if (!extApi || typeof extApi.register !== 'function')
		return false;
	try {
		if ((globalThis as any)[EXTERNAL_API_MARK] === extensionConfig.version)
			return true;
	}
	catch {
		// 继续注册。
	}
	for (const api of EXTERNAL_API_DEFINITIONS) {
		try {
			if (typeof extApi.unregister === 'function')
				extApi.unregister('powerBudget', api.name);
		}
		catch {
			// 旧接口不存在时忽略。
		}
	}
	let registered = 0;
	for (const api of EXTERNAL_API_DEFINITIONS) {
		try {
			extApi.register('powerBudget', api.name, api.call, {
				title: api.title,
				description: api.description,
				...(api.params ? { params: api.params } : {}),
				...(api.returns ? { returns: api.returns } : {}),
				example: `await external.powerBudget.${api.name}(${api.params?.length ? 'args' : ''})`,
			});
			registered++;
		}
		catch (error) {
			// 单个接口冲突不应阻止其他接口注册。
			console.warn(`[power-budget] 注册 external.powerBudget.${api.name} 失败：${String((error as Error)?.message || error)}`);
		}
	}
	try {
		if (registered > 0)
			(globalThis as any)[EXTERNAL_API_MARK] = extensionConfig.version;
	}
	catch {
		// 忽略全局标记失败。
	}
	return registered > 0;
}
