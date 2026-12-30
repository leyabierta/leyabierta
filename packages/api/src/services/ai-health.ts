/**
 * In-memory health of the AI stages that degrade silently: when the query
 * analyzer, its embedding or the rerank fails, citizens still get an answer, only a worse one.
 * A 4xx other than 429 (no endpoint matches the privacy policy, bad key, out of
 * credit) will not fix itself, so it is logged and exposed by GET /v1/status.
 *
 * Holds codes and timestamps only, never question text. Resets on restart.
 */

export type AiStage =
	"analyzer" | "embedding" | "follow_up" | "proposals" | "rerank";

export interface AiStageHealth {
	/** True from a refused request until the next successful one. */
	degraded: boolean;
	/** Refused requests since the process started. */
	client_errors: number;
	/** Code of the last refusal, e.g. "http_404". */
	last_error: string | null;
	last_error_at: string | null;
}

const healthy = (): AiStageHealth => ({
	degraded: false,
	client_errors: 0,
	last_error: null,
	last_error_at: null,
});

const stages: Record<AiStage, AiStageHealth> = {
	analyzer: healthy(),
	embedding: healthy(),
	follow_up: healthy(),
	proposals: healthy(),
	rerank: healthy(),
};

export function recordAiSuccess(stage: AiStage): void {
	stages[stage].degraded = false;
}

/** Records `code` if it is a refusal (http_4xx except 429); ignores the rest. */
export function recordAiError(
	stage: AiStage,
	code: string,
	model: string,
): void {
	if (!/^http_4\d\d$/.test(code) || code === "http_429") return;
	const health = stages[stage];
	health.degraded = true;
	health.client_errors++;
	health.last_error = code;
	health.last_error_at = new Date().toISOString();
	console.error(
		`[ai-health] ${stage} request refused (${code}, model ${model}): serving degraded answers`,
	);
}

export function aiStagesHealth(): Record<AiStage, AiStageHealth> {
	return {
		analyzer: { ...stages.analyzer },
		embedding: { ...stages.embedding },
		follow_up: { ...stages.follow_up },
		proposals: { ...stages.proposals },
		rerank: { ...stages.rerank },
	};
}

/** Tests only. */
export function resetAiHealth(): void {
	stages.analyzer = healthy();
	stages.embedding = healthy();
	stages.follow_up = healthy();
	stages.proposals = healthy();
	stages.rerank = healthy();
}
