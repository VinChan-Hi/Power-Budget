/**
 * 预算助手主线程能力：OpenAI 兼容 Chat Completions 接口与本地配置。
 *
 * API Key 只保存在扩展用户配置中，不返回给 iframe；所有模型请求在本文件内发起。
 * EDA 扩展上下文禁用了全局 fetch，这里必须使用 sys_ClientUrl.request。
 */
import { AI_AGENT_DRAWING_PROMPT, AI_FULL_ACCESS_PROMPT } from './agent-prompt';

const AI_CONFIG_KEY = 'powerBudget.ai';
// 历史按 EDA 工程 UUID 分键保存；旧版 powerBudget.aiHistory 未记录工程归属，本版本不再读取，避免跨工程串历史。
const AI_HISTORY_KEY_PREFIX = 'powerBudget.aiHistory.';
const AI_HISTORY_MAX_CONVERSATIONS = 30;
const AI_HISTORY_MAX_MESSAGES = 100;
const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';
const AI_TIMEOUT_MS = 120000;

interface StoredAiConfig {
	baseUrl?: string;
	apiKey?: string;
	model?: string;
}

export interface AiPublicConfig {
	baseUrl: string;
	model: string;
	hasApiKey: boolean;
	configured: boolean;
}

export interface AiUserProfile {
	displayName: string;
	offline: boolean;
}

export interface AiChatMessage {
	role: 'user' | 'assistant';
	content: string;
}

export interface AiChatParams {
	messages?: Array<{ role?: string; content?: unknown }>;
	context?: unknown;
	/** agent 为 Agent 绘图模式；其余为普通分析对话 */
	mode?: string;
}

export interface AiConversationMessage {
	role: 'user' | 'assistant';
	content: string;
}

export interface AiConversationRecord {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	contextType?: string;
	messages: AiConversationMessage[];
}

const AI_SYSTEM_PROMPT = `你是「预算助手」（POWER BUDGET AI），运行在嘉立创 EDA 专业版的「电源预算」扩展中。

你的任务：
- 根据用户提供的上下文（流程图、原理图、原理图和流程图的组合，或 Agent 绘图上下文），帮助分析电源树、检查整机功耗预算、解释节点和连线关系，并给出可执行的电源设计建议。
- 引用节点时优先使用用户能看懂的节点标题（必要时补充节点 ID）；计算时写明假设、公式和单位。
- 如果上下文缺少参数，请明确说明缺少什么，不要凭空编造数值。
- 上下文 JSON 的 contextType/contextLabel 表示上下文类型：agentFlow 是「分析与绘电源树」，包含完整流程图和 7 个内置案例的精简参考数据 referenceCases，并给出绘图建模规范与 powerbudget-flow 输出协议；schematicFlow 是「电源分析」，同时包含 flowchart（完整流程图）和 schematic（当前原理图选区、该页绑定节点，以及当前原理图页快照 schematic.snapshot：器件、引脚/网络、导线、网络标记），用于阅读和分析；fullAccess 是「完全权限」，同时包含上述 flowchart、schematic（含 snapshot）与 referenceCases，并允许输出 powerbudget-flow 与 powerbudget-schematic-action。
- 可以使用 Markdown（标题、列表、表格、引用、代码块等）组织回答，界面会渲染这些格式。

当前能力边界：
- 普通对话提供上下文分析；在「分析与绘电源树」或「完全权限」模式下，你可以参考内置案例 referenceCases，并输出供扩展校验和用户确认的 powerbudget-flow 流程图方案（应用后修改的是扩展内的流程图，不是直接写文件）。「电源分析」只提供原理图和流程图的阅读、分析能力。
- 只有在「完全权限」模式下，你才可以通过 powerbudget-schematic-action 请求生成或修改当前原理图：action="generate" 把当前流程图的已绑定器件生成到当前原理图页；action="modify" 按 operations 增删改器件、导线与网络标记。两者都由用户确认后经 Source API 执行。你仍不能生成或修改 PCB，也没有可调用嘉立创 CLI/SKILL 的工具。不要声称已经执行了尚未获得确认的操作；用户要求超出范围的操作时，请说明限制并给出建议。

请使用中文回答，除非用户使用其他语言。`;

// 扩展主线程通过模块作用域注入 eda，不能改成 globalThis.eda（那里是 undefined）
const E = () => eda as any;

function readStoredConfig(): StoredAiConfig {
	try {
		const raw = E()?.sys_Storage?.getExtensionUserConfig?.(AI_CONFIG_KEY);
		if (raw && typeof raw === 'object')
			return raw as StoredAiConfig;
		if (typeof raw === 'string') {
			const parsed = JSON.parse(raw);
			return parsed && typeof parsed === 'object' ? parsed as StoredAiConfig : {};
		}
	}
	catch {
		// 读取配置失败时按未配置处理
	}
	return {};
}

function normalizeBaseUrl(value: unknown): string {
	const base = String(value ?? '').trim() || DEFAULT_BASE_URL;
	if (!/^https?:\/\//i.test(base))
		throw new Error('API 地址需要以 http:// 或 https:// 开头');
	if (/\s/.test(base))
		throw new Error('API 地址不能包含空白字符');
	return base.replace(/\/+$/, '');
}

function publicConfig(stored: StoredAiConfig): AiPublicConfig {
	let baseUrl = DEFAULT_BASE_URL;
	try {
		baseUrl = normalizeBaseUrl(stored.baseUrl);
	}
	catch {
		baseUrl = DEFAULT_BASE_URL;
	}
	const model = String(stored.model || '').trim() || DEFAULT_MODEL;
	const hasApiKey = Boolean(String(stored.apiKey || '').trim());
	return {
		baseUrl,
		model,
		hasApiKey,
		configured: Boolean(model && hasApiKey),
	};
}

export function getAiConfig(): AiPublicConfig {
	return publicConfig(readStoredConfig());
}

export function getAiUserProfile(): AiUserProfile {
	const environment = E()?.sys_Environment;
	let offline = false;
	try {
		offline = Boolean(environment?.isOfflineMode?.());
	}
	catch {
		offline = false;
	}
	if (offline)
		return { displayName: '用户', offline: true };
	let info: any = null;
	try {
		info = environment?.getUserInfo?.();
	}
	catch {
		info = null;
	}
	const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
	return {
		displayName: clean(info?.nickname) || clean(info?.username) || '用户',
		offline: false,
	};
}

export async function saveAiConfig(params: { baseUrl?: unknown; apiKey?: unknown; model?: unknown } = {}): Promise<AiPublicConfig> {
	const existing = readStoredConfig();
	const baseUrl = normalizeBaseUrl(params.baseUrl ?? existing.baseUrl);
	const model = String(params.model ?? existing.model ?? '').trim() || DEFAULT_MODEL;
	const providedKey = String(params.apiKey ?? '').trim().replace(/^Bearer\s+/i, '');
	const apiKey = providedKey || String(existing.apiKey || '').trim();
	if (!apiKey)
		throw new Error('请填写 API Key');
	if (/[\r\n]/.test(apiKey) || /[\r\n]/.test(model))
		throw new Error('配置内容不能包含换行');
	const next: StoredAiConfig = { baseUrl, model, apiKey };
	try {
		const ok = await E().sys_Storage.setExtensionUserConfig(AI_CONFIG_KEY, next);
		if (ok === false)
			throw new Error('写入扩展配置失败');
	}
	catch (error) {
		throw new Error(`保存配置失败：${String((error as any)?.message || error)}`);
	}
	return publicConfig(next);
}

function normalizeConversationList(input: unknown): AiConversationRecord[] {
	let raw = input;
	if (typeof raw === 'string') {
		try {
			raw = JSON.parse(raw);
		}
		catch {
			return [];
		}
	}
	if (!Array.isArray(raw))
		return [];
	const records: AiConversationRecord[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object')
			continue;
		const data = item as any;
		const id = String(data.id ?? '').trim();
		if (!id || records.some(record => record.id === id))
			continue;
		const messages = normalizeMessages(data.messages).slice(-AI_HISTORY_MAX_MESSAGES);
		if (!messages.length)
			continue;
		const createdAt = typeof data.createdAt === 'string' && !Number.isNaN(Date.parse(data.createdAt))
			? data.createdAt
			: new Date().toISOString();
		const updatedAt = typeof data.updatedAt === 'string' && !Number.isNaN(Date.parse(data.updatedAt))
			? data.updatedAt
			: createdAt;
		const contextType = typeof data.contextType === 'string' ? data.contextType.trim() : '';
		records.push({
			id,
			title: String(data.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名对话',
			createdAt,
			updatedAt,
			...(contextType ? { contextType } : {}),
			messages,
		});
	}
	return records;
}

function historyStorageKey(projectId: string): string {
	return `${AI_HISTORY_KEY_PREFIX}${projectId}`;
}

export function getAiHistory(params: { projectId?: unknown } = {}): AiConversationRecord[] {
	const projectId = String(params.projectId ?? '').trim();
	if (!projectId)
		return [];
	try {
		const raw = E()?.sys_Storage?.getExtensionUserConfig?.(historyStorageKey(projectId));
		return normalizeConversationList(raw).slice(0, AI_HISTORY_MAX_CONVERSATIONS);
	}
	catch {
		return [];
	}
}

export async function saveAiHistory(params: { projectId?: unknown; conversations?: unknown } = {}): Promise<AiConversationRecord[]> {
	const projectId = String(params.projectId ?? '').trim();
	if (!projectId)
		throw new Error('缺少工程标识，无法保存历史对话');
	if (!Array.isArray(params.conversations))
		throw new Error('历史对话数据无效');
	const records = normalizeConversationList(params.conversations);
	if (records.length > AI_HISTORY_MAX_CONVERSATIONS)
		throw new Error(`历史对话最多保存 ${AI_HISTORY_MAX_CONVERSATIONS} 条，请先删除旧对话`);
	try {
		const ok = await E().sys_Storage.setExtensionUserConfig(historyStorageKey(projectId), records);
		if (ok === false)
			throw new Error('写入扩展配置失败');
	}
	catch (error) {
		throw new Error(`保存历史对话失败：${String((error as any)?.message || error)}`);
	}
	return records;
}

function chatCompletionsUrl(baseUrl: string): string {
	const base = baseUrl.trim().replace(/\/+$/, '');
	if (/\/chat\/completions(?:[?#]|$)/i.test(base))
		return base;
	const queryIndex = base.search(/[?#]/);
	const path = (queryIndex >= 0 ? base.slice(0, queryIndex) : base).replace(/\/+$/, '');
	const suffix = queryIndex >= 0 ? base.slice(queryIndex) : '';
	return `${path}/chat/completions${suffix}`;
}

function normalizeMessages(input: unknown): AiChatMessage[] {
	if (!Array.isArray(input))
		return [];
	const messages: AiChatMessage[] = [];
	for (const item of input) {
		if (!item || typeof item !== 'object')
			continue;
		const role = (item as any).role;
		const content = (item as any).content;
		if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string' || !content.trim())
			continue;
		messages.push({ role, content });
	}
	return messages;
}

function extractErrorMessage(text: string, fallback: string): string {
	if (!text)
		return fallback;
	try {
		const data = JSON.parse(text);
		const message = data?.error?.message ?? data?.message ?? data?.error;
		if (typeof message === 'string' && message.trim())
			return message.trim();
	}
	catch {
		// 非 JSON 错误响应
	}
	return text.slice(0, 500) || fallback;
}

function extractContent(data: any): string {
	const choice = data?.choices?.[0];
	const content = choice?.message?.content ?? choice?.text;
	if (typeof content === 'string')
		return content.trim();
	if (Array.isArray(content)) {
		return content
			.map(part => typeof part === 'string' ? part : String(part?.text ?? part?.content ?? ''))
			.join('')
			.trim();
	}
	return '';
}

export async function chatWithAi(params: AiChatParams = {}): Promise<{ content: string; model: string; usage?: unknown }> {
	const stored = readStoredConfig();
	const config = publicConfig(stored);
	if (!config.configured)
		throw new Error('使用预算助手前请先配置 API');
	const messages = normalizeMessages(params.messages);
	if (!messages.length)
		throw new Error('请输入要发送的内容');
	const clientUrl = E()?.sys_ClientUrl;
	if (!clientUrl || typeof clientUrl.request !== 'function')
		throw new Error('当前 EDA 版本不支持网络请求');

	let contextText = '';
	if (params.context !== undefined) {
		try {
			contextText = JSON.stringify(params.context);
		}
		catch {
			contextText = '';
		}
	}
	const requestedContextType = String((params.context as any)?.contextType || '').trim();
	const fullAccessMode = requestedContextType === 'fullAccess' || Boolean((params.context as any)?.fullAccess);
	const agentMode = params.mode === 'agent' || requestedContextType === 'agentFlow'
		|| requestedContextType === 'fullAccess' || Boolean((params.context as any)?.agentMode);
	const systemParts = [AI_SYSTEM_PROMPT];
	if (agentMode)
		systemParts.push(AI_AGENT_DRAWING_PROMPT);
	if (fullAccessMode)
		systemParts.push(AI_FULL_ACCESS_PROMPT);
	if (contextText)
		systemParts.push(`## 当前上下文（JSON）\n${contextText}`);
	const systemContent = systemParts.join('\n\n');
	const requestBody = {
		model: config.model,
		messages: [{ role: 'system', content: systemContent }, ...messages],
	};
	const endpoint = chatCompletionsUrl(config.baseUrl);
	const apiKey = String(stored.apiKey || '').trim();

	let timer: any;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error('请求超时（120 秒）')), AI_TIMEOUT_MS);
	});
	let response: any;
	try {
		response = await Promise.race([
			clientUrl.request(endpoint, 'POST', JSON.stringify(requestBody), {
				headers: {
					'Content-Type': 'application/json',
					'Accept': 'application/json',
					'Authorization': `Bearer ${apiKey}`,
				},
			}),
			timeout,
		]);
	}
	catch (error) {
		const message = String((error as any)?.message || error);
		throw new Error(`AI 请求失败：${message}。请检查 API 地址、网络及扩展的外部交互权限；目标 API 需要允许跨域（CORS）。`);
	}
	finally {
		clearTimeout(timer);
	}

	let text = '';
	try {
		text = await response.text();
	}
	catch (error) {
		throw new Error(`读取 AI 响应失败：${String((error as any)?.message || error)}`);
	}
	let data: any = null;
	try {
		data = text ? JSON.parse(text) : null;
	}
	catch {
		data = null;
	}
	const status = Number(response?.status) || undefined;
	const ok = response?.ok === true || (response?.ok === undefined && status !== undefined && status >= 200 && status < 300);
	if (!ok || (data && !Array.isArray(data.choices) && data.error)) {
		const detail = extractErrorMessage(text, status ? `HTTP ${status}` : '未知错误');
		throw new Error(`AI 接口返回错误${status ? `（${status}）` : ''}：${detail}`);
	}
	if (!data)
		throw new Error('AI 接口返回了非 JSON 内容，请检查 API 地址是否正确');
	const content = extractContent(data);
	if (!content)
		throw new Error('AI 接口没有返回文本内容');
	return {
		content,
		model: typeof data.model === 'string' && data.model ? data.model : config.model,
		usage: data.usage,
	};
}
