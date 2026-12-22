/**
 * 嘉立创 EDA 内置 MCP HTTP 的客户端桥接。
 *
 * 只作为 MCP client 调用本机 `lceda-pro --mcp http`；不实现 MCP server，也不从扩展进程启动子进程。
 * 完整协议/工具发现由嘉立创 CLI 提供，这里只封装 `tools/call` 与可选的 session 自动解析。
 */

export const DEFAULT_AI_MCP_URL = 'http://127.0.0.1:3030';
export type EdaMode = 'prefer' | 'cli' | 'native';

export interface AiMcpConfig {
	mode?: EdaMode;
	routingLab?: boolean;
	enabled: boolean;
	url: string;
	token: string;
}

export interface AiMcpPublicConfig {
	mode?: EdaMode;
	routingLab?: boolean;
	enabled: boolean;
	url: string;
	hasToken: boolean;
}

export interface JlcMcpCallResult {
	ok: boolean;
	data?: unknown;
	text?: string;
	error?: string;
}

function asFlag(value: unknown, fallback: boolean): boolean {
	if (value === undefined || value === null)
		return fallback;
	return value !== false && value !== 'false' && value !== 0;
}

export function normalizeAiMcpConfig(value: unknown, fallback: Partial<AiMcpConfig> = {}): AiMcpConfig {
	let raw = value;
	if (typeof raw === 'string') {
		try {
			raw = JSON.parse(raw);
		}
		catch {
			raw = undefined;
		}
	}
	const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
	const fallbackUrl = String(fallback.url || '').trim();
	const url = String(data.url ?? '').trim() || fallbackUrl || DEFAULT_AI_MCP_URL;
	const mode = data.mode === 'native' || data.mode === 'cli' || data.mode === 'prefer'
		? data.mode
		: data.enabled !== undefined ? (asFlag(data.enabled, false) ? 'prefer' : 'native') : fallback.mode || 'prefer';
	const token = String(data.token ?? '').trim() || (mcpHttpEndpoint(url) === mcpHttpEndpoint(fallbackUrl) ? String(fallback.token || '').trim() : '');
	return {
		mode,
		enabled: mode !== 'native',
		routingLab: data.routingLab === true || (data.routingLab === undefined && fallback.routingLab === true),
		url: url.replace(/\/+$/, '') || DEFAULT_AI_MCP_URL,
		token,
	};
}

export function publicAiMcpConfig(config: AiMcpConfig): AiMcpPublicConfig {
	return {
		enabled: Boolean(config.enabled),
		mode: config.mode || (config.enabled ? 'prefer' : 'native'),
		routingLab: config.routingLab === true,
		url: config.url || DEFAULT_AI_MCP_URL,
		hasToken: Boolean(config.token),
	};
}

/** 将配置地址规范到 MCP Streamable HTTP 端点（默认 /mcp）。 */
export function mcpHttpEndpoint(url: string): string {
	const raw = String(url || '').trim().replace(/\/+$/, '');
	const target = raw || DEFAULT_AI_MCP_URL;
	return /\/mcp$/i.test(target) ? target : `${target}/mcp`;
}

export function isValidAiMcpUrl(url: string): boolean {
	const match = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?(?:\/mcp)?\/?$/i.exec(String(url || '').trim());
	return Boolean(match && (!match[1] || (Number(match[1]) > 0 && Number(match[1]) <= 65535)));
}

let mcpRpcId = 0;

/**
 * 调用嘉立创 MCP 的 tools/call。HTTP 是无状态的，直接 POST JSON-RPC 即可。
 * 不抛出业务错误；返回 `{ok, data, error}` 由上层决定如何回传给模型。
 */
export async function callJlcMcpTool(
	clientUrl: any,
	config: AiMcpConfig,
	toolName: string,
	args: unknown,
	timeoutMs = 180000,
): Promise<JlcMcpCallResult> {
	if (!config?.enabled)
		return { ok: false, error: '嘉立创 MCP 桥接未启用。' };
	if (!clientUrl || typeof clientUrl.request !== 'function')
		return { ok: false, error: '当前 EDA 版本不支持网络请求。' };
	if (!isValidAiMcpUrl(config.url) || !config.token || /[\r\n]/.test(config.token))
		return { ok: false, error: '请使用本机回环地址和有效的嘉立创 CLI Token。' };
	const endpoint = mcpHttpEndpoint(config.url);
	const rpcId = ++mcpRpcId;
	const requestBody = {
		jsonrpc: '2.0',
		id: rpcId,
		method: 'tools/call',
		params: { name: toolName, arguments: args && typeof args === 'object' ? args : {} },
	};
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		'Accept': 'application/json, text/event-stream',
	};
	if (config.token)
		headers.Authorization = `Bearer ${config.token}`;
	let timer: any;
	let response: any;
	let text = '';
	try {
		await Promise.race([
			(async () => {
				response = await clientUrl.request(endpoint, 'POST', JSON.stringify(requestBody), { headers, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
				if (response?.redirected || (response?.url && response.url !== endpoint))
					throw new Error('redirect');
				text = String(await response.text());
			})(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
			}),
		]);
	}
	catch {
		return { ok: false, error: '嘉立创 MCP 请求失败或超时，请检查服务、CORS 和扩展外部交互权限。' };
	}
	finally {
		clearTimeout(timer);
	}
	const status = Number(response?.status) || undefined;
	if (status !== undefined && status >= 400)
		return { ok: false, error: `嘉立创 MCP HTTP ${status}：请检查服务和 Token` };
	let envelope: any = null;
	try {
		const events = text.split(/\r?\n/).filter(line => line.startsWith('data:'));
		envelope = events.length ? events.map(line => JSON.parse(line.slice(5).trim())).find(item => item.id === rpcId) : JSON.parse(text);
	}
	catch {
		return { ok: false, error: '嘉立创 MCP 响应不是有效 JSON' };
	}
	if (envelope?.id !== rpcId || envelope?.jsonrpc !== '2.0')
		return { ok: false, error: '嘉立创 MCP 响应编号或版本不匹配' };
	if (envelope?.error) {
		const rpcError = envelope.error;
		return { ok: false, error: `嘉立创 MCP 错误：${String(rpcError.message || JSON.stringify(rpcError)).slice(0, 800)}` };
	}
	const result = envelope?.result;
	if (!result)
		return { ok: false, error: '嘉立创 MCP 没有返回 result。' };
	const textParts: string[] = [];
	for (const item of (Array.isArray(result.content) ? result.content : [])) {
		if (item && item.type === 'text' && typeof item.text === 'string')
			textParts.push(item.text);
	}
	const contentText = textParts.join('\n').trim();
	let parsed: unknown = contentText;
	if (contentText) {
		try {
			parsed = JSON.parse(contentText);
		}
		catch {
			// 保留原始文本。
		}
	}
	let ok = result.isError !== true;
	let businessError = '';
	if (ok && parsed && typeof parsed === 'object' && (parsed as any).ok === false) {
		ok = false;
		const error = (parsed as any).error;
		businessError = typeof error === 'string' ? error : String(error?.message || JSON.stringify(error || '命令执行失败'));
	}
	return {
		ok,
		data: parsed === undefined ? contentText : parsed,
		text: contentText,
		...(ok ? {} : { error: businessError || contentText || '嘉立创 MCP 工具返回失败' }),
	};
}

function parseSessionList(payload: any): any[] {
	if (Array.isArray(payload?.data))
		return payload.data;
	if (Array.isArray(payload?.value))
		return payload.value;
	if (Array.isArray(payload))
		return payload;
	return [];
}

/**
 * 自动补全 MCP 需要的 session：优先使用调用方传入的 session；
 * 否则调用 session.list，唯一会话直接使用；多会话时按当前工程名匹配，仍无法确定则要求显式指定。
 */
export async function resolveJlcMcpSession(
	clientUrl: any,
	config: AiMcpConfig,
	input?: Record<string, unknown>,
	projectName?: string,
): Promise<string> {
	const given = input?.session;
	if (given !== undefined && given !== null && String(given).trim())
		return String(given);
	const listed = await callJlcMcpTool(clientUrl, config, 'lceda-pro.call', { path: 'session.list', input: {} });
	if (!listed.ok)
		throw new Error(`无法读取嘉立创 EDA 会话列表：${listed.error || 'MCP 返回失败'}`);
	const sessions = parseSessionList(listed.data)
		.filter((item: any) => item && item.sessionId && (!item.status || item.status === 'alive'));
	if (!sessions.length)
		throw new Error('没有可用的嘉立创 EDA 会话；请先打开工程，并确认 lceda-pro session list 中有 alive 会话。');
	const project = String(projectName || '').trim();
	if (project) {
		const matched = sessions.find((item: any) => String(item.title || '').includes(project));
		if (matched)
			return String(matched.sessionId);
	}
	if (sessions.length === 1)
		return String(sessions[0].sessionId);
	const choices = sessions.map((item: any) => String(item.sessionId)).join('、');
	throw new Error(`当前有多个嘉立创 EDA 会话，无法自动选择；请在 lceda-pro.call 的 input.session 中指定（可用：${choices}）。`);
}
