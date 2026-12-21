const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 8;
const MAX_RETRIES = 3;

export function normalizeAiConcurrency(value: unknown): number {
	const count = Number(value);
	return Number.isInteger(count) && count >= 1 && count <= MAX_CONCURRENCY ? count : DEFAULT_CONCURRENCY;
}

export class AiRateLimitError extends Error {
	constructor(readonly retryAfterMs = 0) {
		super('模型服务暂时限制请求频率或并发。');
	}
}

/** 只重试明确的临时限流。余额、永久额度与身份错误不能通过重试恢复。 */
export function classifyAiRateLimit(status: number | undefined, detail: string, retryAfter?: string | null): AiRateLimitError | undefined {
	if (status === 401 || status === 403 || status === 404)
		return undefined;
	if (/insufficient[_ -]?quota|(?:billing|hard|daily|monthly)[_ -]?(?:limit|quota)|insufficient balance|余额不足|欠费|配额耗尽/i.test(detail))
		return undefined;
	if (status !== 429 && !/concurren(?:cy|t)[_ -]+(?:limit|requests)|too many (?:requests|concurrent)|rate[_ -]limit(?:ed|[_ -]exceeded)?|并发(?:数|量)?[已超达]*限制|请求过于频繁/i.test(detail))
		return undefined;
	const value = retryAfter?.trim();
	const ms = !value ? 0 : /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
	return new AiRateLimitError(Number.isFinite(ms) ? Math.max(0, ms) : 0);
}

interface RequestOptions<T> {
	limit: number;
	deadlineAt: number | null;
	cancelled?: () => boolean;
	progress?: (text: string) => void;
	beforeAttempt?: () => Promise<void>;
	attempt: () => Promise<T>;
}

/** 单个扩展实例内，共享文本模型槽位。重试延迟不占槽；服务限流时暂降至一个探测请求。 */
export function createAiRequestQueue() {
	const pending: Array<(first: boolean) => boolean> = [];
	let active = 0;
	let coolUntil = 0;
	let throttled = false;
	let healthy = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function pump() {
		if (timer !== undefined)
			clearTimeout(timer);
		timer = undefined;
		// 仅队首可获槽位；活跃的尝试（包括读取响应）结束前不释放。
		for (let i = 0; i < pending.length;) {
			if (pending[i](i === 0))
				pending.splice(i, 1);
			else
				i++;
		}
		if (pending.length)
			timer = setTimeout(pump, 100);
	}

	return async function run<T>(options: RequestOptions<T>): Promise<T> {
		const check = () => {
			if (options.cancelled?.())
				throw new Error('AI 请求已暂停');
			if (options.deadlineAt !== null && Date.now() >= options.deadlineAt)
				throw new Error('AI 请求已达到时限');
		};
		for (let attempt = 0; ; attempt++) {
			check();
			if (!attempt && (pending.length || active >= (throttled ? 1 : options.limit) || coolUntil > Date.now()))
				options.progress?.('模型请求正在排队…');
			await new Promise<void>((resolve, reject) => {
				pending.push((first) => {
					try {
						check();
					}
					catch (error) {
						reject(error);
						return true;
					}
					if (!first || active >= (throttled ? 1 : options.limit) || coolUntil > Date.now())
						return false;
					active++;
					resolve();
					return true;
				});
				pump();
			});
			try {
				check();
				await options.beforeAttempt?.();
				check();
				options.progress?.('正在等待模型响应…');
				const result = await options.attempt();
				if (throttled && Date.now() >= coolUntil && ++healthy >= 3)
					throttled = false;
				return result;
			}
			catch (error) {
				if (!(error instanceof AiRateLimitError))
					throw error;
				const delay = Math.max(error.retryAfterMs, 1000 * 2 ** attempt + Math.floor(Math.random() * 250));
				coolUntil = Math.max(coolUntil, Date.now() + delay);
				throttled = true;
				healthy = 0;
				check();
				if (attempt >= MAX_RETRIES || (options.deadlineAt !== null && coolUntil >= options.deadlineAt))
					throw new Error('模型服务仍在限流（并发或频率限制）。请稍后再试，或在配置中降低「本地模型并发」；该设置不会提高服务商额度。');
				options.progress?.(`模型服务限流，${Math.ceil(delay / 1000)} 秒后可重试（${attempt + 1}/${MAX_RETRIES}，须等待队列）…`);
			}
			finally {
				active--;
				pump();
			}
		}
	};
}

export const runQueuedAiRequest = createAiRequestQueue();
