import { objectValue } from "../shared/jsonValues.js";
import type { PiStats } from "../shared/protocol.js";

/** 流式期间只跟踪 token；收到新的会话快照后清零。 */
export interface UsageParts {
	tokens: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
	};
}

export function zeroUsageParts(): UsageParts {
	return { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}

export function isEmptyUsageParts({ tokens }: UsageParts): boolean {
	return (
		tokens.input === 0 &&
		tokens.output === 0 &&
		tokens.cacheRead === 0 &&
		tokens.cacheWrite === 0
	);
}

/** 与 pi 的 `calculateContextTokens` 同口径：一次调用的全部 token。 */
export function usagePartsTotal({ tokens }: UsageParts): number {
	return tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
}

export function addUsageParts(base: UsageParts, extra: UsageParts): UsageParts {
	return {
		tokens: {
			input: base.tokens.input + extra.tokens.input,
			output: base.tokens.output + extra.tokens.output,
			cacheRead: base.tokens.cacheRead + extra.tokens.cacheRead,
			cacheWrite: base.tokens.cacheWrite + extra.tokens.cacheWrite,
		},
	};
}

/** pi 将普通输入、缓存读取和写入分开上报。按会话输入量加权，不计输出。 */
export function cacheHitRate(tokens: PiStats["tokens"]): number | undefined {
	if (!tokens) return undefined;
	const { input, cacheRead, cacheWrite = 0 } = tokens;
	if (input === undefined || cacheRead === undefined || input < 0 || cacheRead < 0 || cacheWrite < 0)
		return undefined;
	const totalInput = input + cacheRead + cacheWrite;
	return Number.isFinite(totalInput) && totalInput > 0 ? cacheRead / totalInput : undefined;
}

/** 结构不符时沿用已有值，而不是把 footer 打回零。 */
export function parseUsageParts(value: unknown): UsageParts | undefined {
	const { input, output, cacheRead, cacheWrite } = objectValue(value);
	if (
		typeof input !== "number" || !Number.isFinite(input) ||
		typeof output !== "number" || !Number.isFinite(output) ||
		typeof cacheRead !== "number" || !Number.isFinite(cacheRead) ||
		typeof cacheWrite !== "number" || !Number.isFinite(cacheWrite)
	)
		return undefined;
	return { tokens: { input, output, cacheRead, cacheWrite } };
}

/**
 * 流式用量状态机：跟随 pi 的事件流累积，并在 snapshot 之上合成展示值。
 * 每个方法对应一个事件，返回是否有变化（调用方据此决定是否重绘 footer）。
 */
export class StreamingUsageTracker {
	private finished = zeroUsageParts();
	private active: UsageParts | undefined;
	/** context 只取最近一次有效调用，工具执行期间沿用上一次的值。 */
	private latestAccepted: UsageParts | undefined;

	public reset(): void {
		this.finished = zeroUsageParts();
		this.active = undefined;
		this.latestAccepted = undefined;
	}

	public startAgentRun(): void {
		this.reset();
	}

	public beginCall(): void {
		this.active = undefined;
	}

	/** message_update 上报的是当次调用的累计值，不是增量。 */
	public applyUpdate(value: unknown): boolean {
		const usage = parseUsageParts(value);
		if (!usage) return false;
		this.active = usage;
		return true;
	}

	public commitCall(value: unknown, stopReason: string): boolean {
		const usage = parseUsageParts(value);
		if (!usage) return false;
		this.finished = addUsageParts(this.finished, usage);
		this.active = undefined;
		// pi 统计 session 总量时不看 stopReason，但 context 只认有效调用。
		if (
			stopReason !== "aborted" &&
			stopReason !== "error" &&
			usagePartsTotal(usage) > 0
		) {
			this.latestAccepted = usage;
		}
		return true;
	}

	/** 工具用量只进 session 累计，不做 context 基准。 */
	public addToolUsage(value: unknown): boolean {
		const usage = parseUsageParts(value);
		if (!usage) return false;
		this.finished = addUsageParts(this.finished, usage);
		return true;
	}

	public hasLiveUsage(): boolean {
		return this.active !== undefined || !isEmptyUsageParts(this.finished);
	}

	public displayStats(stats: PiStats | undefined): PiStats | undefined {
		if (!stats || !this.hasLiveUsage()) return stats;
		const combined = this.active ? addUsageParts(this.finished, this.active) : this.finished;
		const baseTokens = stats.tokens;
		const input = (baseTokens?.input ?? 0) + combined.tokens.input;
		const output = (baseTokens?.output ?? 0) + combined.tokens.output;
		const cacheRead = (baseTokens?.cacheRead ?? 0) + combined.tokens.cacheRead;
		const cacheWrite = (baseTokens?.cacheWrite ?? 0) + combined.tokens.cacheWrite;
		return {
			...stats,
			contextUsage: this.liveContextUsage(stats) ?? stats.contextUsage,
			tokens: {
				input,
				output,
				cacheRead,
				cacheWrite,
				total: input + output + cacheRead + cacheWrite,
			},
		};
	}

	/** 全零 usage 不采信，避免 provider 未报数时把 context 显示成 0%。 */
	private liveContextUsage(stats: PiStats): PiStats["contextUsage"] {
		const contextWindow = stats.contextUsage?.contextWindow;
		if (typeof contextWindow !== "number" || contextWindow <= 0) return undefined;
		const usage = [this.active, this.latestAccepted].find(
			(candidate) => candidate !== undefined && usagePartsTotal(candidate) > 0,
		);
		if (!usage) return undefined;
		const tokens = usagePartsTotal(usage);
		return { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
	}
}
