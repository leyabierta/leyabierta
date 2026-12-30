/**
 * Default OpenRouter chat model and reasoning rule, shared by the API (query
 * analyzer, auxiliary calls, LLM rerank, synthesis) and the daily cron.
 *
 * The model must have a Zero-Data-Retention endpoint: every request demands
 * one (see openrouter-privacy.ts), and a model without it gets a 404.
 */
export const DEFAULT_CHAT_MODEL = "openai/gpt-6-luna";

/**
 * Reasoning field for a model: openai/* with minimal effort, nothing
 * otherwise. gpt-6-luna reasons at "medium" when the field is omitted, and
 * reasoning tokens count against max_tokens, which would truncate the short
 * JSON answers of these calls.
 */
export function defaultReasoning(
	model: string,
): { effort: "minimal" } | undefined {
	return model.startsWith("openai/") ? { effort: "minimal" } : undefined;
}

/**
 * Reasoning off, for calls a citizen waits on. Even "minimal" spends hundreds
 * of tokens on gpt-6-luna, seconds of waiting. A model that cannot turn it off
 * answers 400. Nothing for the models `defaultReasoning` leaves alone.
 */
export function noReasoning(model: string): { effort: "none" } | undefined {
	return defaultReasoning(model) && { effort: "none" };
}
