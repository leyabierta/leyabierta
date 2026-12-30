/**
 * End-to-end model routing through the real backend callers (no llmFn
 * overrides): the OpenRouter caller must send the model each stage asks for —
 * it no longer forces OPENROUTER_LLM_MODEL on every call. Synthesis (JSON and
 * streaming) goes to OPENROUTER_SYNTHESIS_MODEL with SYNTHESIS_REASONING; the
 * analyzer goes to OPENROUTER_LLM_MODEL with reasoning off and auxiliary calls
 * with minimal for openai/* models. All carry the privacy routing field. No
 * network: global fetch is stubbed.
 */

import { afterEach, describe, expect, it } from "bun:test";
import {
	defaultReasoning,
	noReasoning,
	openRouterProviderField,
} from "../services/openrouter.ts";
import { analyzeQuery } from "../services/rag/analyzer.ts";
import {
	LLM_BACKEND,
	OPENROUTER_LLM_MODEL,
	OPENROUTER_RERANK_LLM_MODEL,
	OPENROUTER_SYNTHESIS_MODEL,
	SYNTHESIS_REASONING,
} from "../services/rag/backends.ts";
import {
	generateDeclinedSuggestions,
	generatePostSynthExtras,
	SYNTHESIS_MODEL,
	SYSTEM_PROMPT_STREAM,
	synthesizeAnswer,
	synthesizeStream,
} from "../services/rag/synthesis.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

const JSON_CONTENT = JSON.stringify({
	checks: "ninguna",
	answer: "Sí [BOE-A-1995-7730, Artículo 38].",
	citations: [],
	declined: false,
	tldr: "Sí.",
	next_questions: [],
	keywords: ["vacaciones"],
	materias: [],
	temporal: false,
	non_legal: false,
	jurisdiction: null,
});

function stub(): Array<Record<string, unknown>> {
	const bodies: Array<Record<string, unknown>> = [];
	globalThis.fetch = (async (_url: string, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		bodies.push(body);
		if (body.stream) {
			return new Response(
				`data: ${JSON.stringify({ choices: [{ delta: { content: '{"checks":"ninguna","answer":"Sí."}' } }] })}\n\ndata: [DONE]\n\n`,
				{ status: 200 },
			);
		}
		return new Response(
			JSON.stringify({
				choices: [{ message: { content: JSON_CONTENT } }],
				usage: { cost: 0, prompt_tokens: 1, completion_tokens: 1 },
			}),
			{ status: 200 },
		);
	}) as unknown as typeof fetch;
	return bodies;
}

describe.if(LLM_BACKEND === "openrouter")("RAG model routing", () => {
	it("every stage defaults to gpt-6-luna", () => {
		expect(SYNTHESIS_MODEL).toBe(OPENROUTER_SYNTHESIS_MODEL);
		if (
			!process.env.OPENROUTER_SYNTHESIS_MODEL &&
			!process.env.OPENROUTER_LLM_MODEL &&
			!process.env.OPENROUTER_RERANK_LLM_MODEL
		) {
			expect(SYNTHESIS_MODEL).toBe("openai/gpt-6-luna");
			expect(OPENROUTER_LLM_MODEL).toBe("openai/gpt-6-luna");
			expect(OPENROUTER_RERANK_LLM_MODEL).toBe("openai/gpt-6-luna");
			expect(SYNTHESIS_REASONING).toEqual({ effort: "none" });
		}
	});

	it("JSON synthesis sends the synthesis model + reasoning", async () => {
		const bodies = stub();
		const r = await synthesizeAnswer({
			apiKey: "k",
			question: "¿vacaciones?",
			evidenceText: "…",
			systemPrompt: "sys",
		});
		expect(r.answer).toContain("Sí");
		expect("checks" in r).toBe(false);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]?.model).toBe(OPENROUTER_SYNTHESIS_MODEL);
		expect(bodies[0]?.reasoning).toEqual(SYNTHESIS_REASONING);
		const format = bodies[0]?.response_format as {
			json_schema: {
				strict: boolean;
				schema: {
					properties: Record<string, unknown>;
					required: string[];
				};
			};
		};
		expect(format.json_schema.strict).toBe(true);
		expect(Object.keys(format.json_schema.schema.properties)[0]).toBe("checks");
		expect(Object.keys(format.json_schema.schema.properties)[1]).toBe("answer");
		expect(format.json_schema.schema.required[0]).toBe("checks");
	});

	it("JSON synthesis fails when the output has checks but no answer", async () => {
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					choices: [{ message: { content: '{"checks":"14 < 24"}' } }],
				}),
				{ status: 200 },
			)) as unknown as typeof fetch;
		const error = await synthesizeAnswer({
			apiKey: "k",
			question: "¿vacaciones?",
			evidenceText: "…",
			systemPrompt: "sys",
		}).catch((e) => e);
		expect(error).toMatchObject({ code: "no_answer" });
	});

	it("streaming synthesis sends the synthesis model + reasoning", async () => {
		const bodies = stub();
		let text = "";
		for await (const ev of synthesizeStream({
			apiKey: "k",
			question: "¿vacaciones?",
			evidenceText: "…",
			systemPrompt: "sys",
		})) {
			if (ev.type === "delta") text += ev.text;
		}
		expect(text).toBe("Sí.");
		expect(bodies[0]?.model).toBe(OPENROUTER_SYNTHESIS_MODEL);
		expect(bodies[0]?.stream).toBe(true);
		expect(bodies[0]?.reasoning).toEqual(SYNTHESIS_REASONING);
	});

	it("streaming synthesis sends the closed checks/answer/declined schema and hides checks", async () => {
		const bodies: Array<Record<string, unknown>> = [];
		globalThis.fetch = (async (_url: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			bodies.push(body);
			const raw = JSON.stringify({
				checks: "14 < 24, dentro",
				answer: "Sí.",
			});
			const cut = Math.floor(raw.length / 2);
			const lines = [raw.slice(0, cut), raw.slice(cut)]
				.map(
					(text) =>
						`data: ${JSON.stringify({
							choices: [{ delta: { content: text } }],
						})}\n\n`,
				)
				.join("");
			return new Response(`${lines}data: [DONE]\n\n`, { status: 200 });
		}) as unknown as typeof fetch;
		let text = "";
		for await (const ev of synthesizeStream({
			apiKey: "k",
			question: "¿vacaciones?",
			evidenceText: "…",
			systemPrompt: "sys",
		})) {
			if (ev.type === "delta") text += ev.text;
		}
		expect(text).toBe("Sí.");
		expect(text).not.toContain("14 < 24");
		expect(bodies[0]?.stream).toBe(true);
		expect(bodies[0]?.plugins).toBeUndefined();
		const format = bodies[0]?.response_format as {
			json_schema: {
				strict: boolean;
				schema: {
					properties: Record<string, unknown>;
					required: string[];
					additionalProperties: boolean;
				};
			};
		};
		expect(format.json_schema.strict).toBe(true);
		expect(Object.keys(format.json_schema.schema.properties)).toEqual([
			"checks",
			"answer",
			"declined",
		]);
		expect(format.json_schema.schema.required).toEqual([
			"checks",
			"answer",
			"declined",
		]);
		expect(format.json_schema.schema.additionalProperties).toBe(false);
	});

	it("analyzer (reasoning off) and auxiliary calls use OPENROUTER_LLM_MODEL and ZDR", async () => {
		const bodies = stub();
		await analyzeQuery("k", "¿Cuántos días de vacaciones tengo?");
		await generatePostSynthExtras({
			apiKey: "k",
			question: "¿vacaciones?",
			answer: "Sí.",
		});
		await generateDeclinedSuggestions({ apiKey: "k", question: "¿precio?" });
		expect(bodies).toHaveLength(3);
		for (const b of bodies) {
			expect(b.model).toBe(OPENROUTER_LLM_MODEL);
			expect(b.provider).toEqual(openRouterProviderField().provider);
		}
		expect(bodies[0]?.reasoning).toEqual(noReasoning(OPENROUTER_LLM_MODEL));
		for (const b of bodies.slice(1)) {
			expect(b.reasoning).toEqual(defaultReasoning(OPENROUTER_LLM_MODEL));
		}
		if (!process.env.OPENROUTER_LLM_MODEL) {
			expect(bodies[0]?.reasoning).toEqual({ effort: "none" });
		}
	});

	it("the analyzer sends no reasoning to a non-openai model", async () => {
		const bodies = stub();
		await analyzeQuery("k", "¿vacaciones?", {
			model: "google/gemini-2.5-flash-lite",
		});
		expect("reasoning" in (bodies[0] ?? {})).toBe(false);
	});
});

describe("streaming prompt", () => {
	it("names no field that the streamed object does not have", () => {
		expect(SYSTEM_PROMPT_STREAM).toContain('"checks"');
		expect(SYSTEM_PROMPT_STREAM).toContain('"declined"');
		expect(SYSTEM_PROMPT_STREAM).not.toMatch(/tldr|next_questions|"citations"/);
		expect(SYSTEM_PROMPT_STREAM).toContain("Esto NO es motivo para declinar.");
	});
});
