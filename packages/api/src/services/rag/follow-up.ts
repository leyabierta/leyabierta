/**
 * Follow-up questions: "¿Y si el piso es de antes de 2015?" cannot be searched
 * or answered on its own. The model rewrites it as a complete question with
 * what it needs from the previous turn, and the rest of the pipeline works with
 * that one as if the person had typed it.
 *
 * Only the previous question and its short answer are used, never the whole
 * conversation: less text leaves the server and it is enough.
 */

import { recordAiError, recordAiSuccess } from "../ai-health.ts";
import { callOpenRouter, noReasoning, OpenRouterError } from "../openrouter.ts";
import { fold } from "./article-number.ts";
import { OPENROUTER_LLM_MODEL } from "./backends.ts";

const TIMEOUT_MS = 6_000;
/** Same limit as a question typed by a person. */
export const MAX_QUESTION_CHARS = 1_000;
export const MAX_PREVIOUS_ANSWER_CHARS = 500;

export interface PreviousTurn {
	question: string;
	/** Short answer it got. */
	answer?: string;
}

export interface UnderstoodQuestion {
	question: string;
	cost: number;
	tokensIn: number;
	tokensOut: number;
}

const PROMPT = `Una persona pregunta sobre legislación española y ahora escribe otra pregunta. Llama a la herramienta con esa pregunta escrita de forma que se entienda sin leer la anterior.
- Si depende de la anterior, añade solo lo que le falta: el tema, la situación y la comunidad autónoma si se dijo.
- Si ya se entiende sola o cambia de tema, devuélvela tal cual, sin añadir nada.
- No la respondas, no añadas datos que la persona no haya dado y no cites leyes que no haya nombrado.
- Consérvala en primera persona y con sus palabras.`;

const words = (text: string) =>
	(fold(text).match(/[\p{Letter}\p{Number}]+/gu) ?? []).join(" ");

/** Never throws: if the call fails, the question is used as it was typed. */
export async function understandFollowUp(
	apiKey: string,
	question: string,
	previous: PreviousTurn | undefined,
): Promise<UnderstoodQuestion> {
	const asTyped = { question, cost: 0, tokensIn: 0, tokensOut: 0 };
	if (!apiKey || !previous) return asTyped;
	try {
		const { data, cost, tokensIn, tokensOut } = await callOpenRouter<{
			pregunta?: unknown;
		}>(apiKey, {
			model: OPENROUTER_LLM_MODEL,
			messages: [
				{ role: "system", content: PROMPT },
				{
					role: "user",
					content: [
						`PREGUNTA ANTERIOR:\n${previous.question}`,
						previous.answer &&
							`RESPUESTA CORTA QUE RECIBIÓ:\n${previous.answer}`,
						`PREGUNTA NUEVA:\n${question}`,
					]
						.filter(Boolean)
						.join("\n\n"),
				},
			],
			temperature: 0,
			maxTokens: 400,
			reasoning: noReasoning(OPENROUTER_LLM_MODEL),
			timeoutMs: TIMEOUT_MS,
			maxRetries: 0,
			asTool: true,
			jsonSchema: {
				name: "completar",
				schema: {
					type: "object",
					additionalProperties: false,
					required: ["pregunta"],
					properties: { pregunta: { type: "string" } },
				},
			},
		});
		recordAiSuccess("follow_up");
		const full = typeof data.pregunta === "string" ? data.pregunta.trim() : "";
		// Added accents or question marks are not a different question.
		const usable =
			full.length >= 3 &&
			full.length <= MAX_QUESTION_CHARS &&
			words(full) !== words(question);
		return { question: usable ? full : question, cost, tokensIn, tokensOut };
	} catch (err) {
		// The code only: the message may quote the question.
		const code = err instanceof OpenRouterError ? err.code : "unknown";
		console.warn(`[rag] follow-up used as typed (${code})`);
		recordAiError("follow_up", code, OPENROUTER_LLM_MODEL);
		return asTyped;
	}
}
