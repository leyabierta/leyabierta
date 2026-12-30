/**
 * A refused analyzer or rerank request (4xx except 429) must be visible in the
 * status service, while answers keep being served degraded. No network: global
 * fetch is stubbed.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createSchema } from "@leyabierta/pipeline";
import {
	aiStagesHealth,
	recordAiError,
	resetAiHealth,
} from "../services/ai-health.ts";
import { analyzeQuery } from "../services/rag/analyzer.ts";
import { LLM_BACKEND } from "../services/rag/backends.ts";
import { llmRerank } from "../services/rag/llm-rerank.ts";
import { StatusService } from "../services/status.ts";

const QUESTION = "¿Me pueden despedir por estar de baja?";
const candidates = [1, 2, 3].map((i) => ({
	key: `n:a${i}`,
	title: `Artículo ${i}`,
	text: "texto",
}));

const realFetch = globalThis.fetch;
const realBackoff = process.env.OPENROUTER_BACKOFF_MS;
let logged: string[] = [];
let spies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
	resetAiHealth();
	process.env.OPENROUTER_BACKOFF_MS = "0";
	logged = [];
	const capture = (...args: unknown[]) => {
		logged.push(args.join(" "));
	};
	spies = [
		spyOn(console, "error").mockImplementation(capture),
		spyOn(console, "warn").mockImplementation(capture),
	];
});

afterEach(() => {
	globalThis.fetch = realFetch;
	if (realBackoff === undefined)
		Reflect.deleteProperty(process.env, "OPENROUTER_BACKOFF_MS");
	else process.env.OPENROUTER_BACKOFF_MS = realBackoff;
	for (const spy of spies) spy.mockRestore();
	resetAiHealth();
});

function respond(status: number, content = "{}") {
	globalThis.fetch = (async () =>
		new Response(
			status === 200
				? JSON.stringify({ choices: [{ message: { content } }] })
				: '{"error":{"message":"No endpoints found matching your data policy"}}',
			{ status },
		)) as unknown as typeof fetch;
}

const rerank = () =>
	llmRerank("k", QUESTION, candidates, 2, { retryDelayMs: 0 });

describe.if(LLM_BACKEND === "openrouter")("refused AI requests", () => {
	it("analyzer: a 404 degrades the answer and shows in the status service", async () => {
		respond(404);
		const { query } = await analyzeQuery("k", QUESTION);
		expect(query.keywords).toContain("despedir");

		const db = new Database(":memory:");
		createSchema(db);
		const status = new StatusService(db, "/nonexistent").getStatus();
		db.close();
		expect(status.ai_stages.analyzer).toMatchObject({
			degraded: true,
			client_errors: 1,
			last_error: "http_404",
		});
		expect(status.ai_stages.analyzer.last_error_at).not.toBeNull();
		expect(status.ai_stages.rerank.degraded).toBe(false);
		expect(JSON.stringify(status.ai_stages)).not.toContain("despedir");
		expect(logged.join("\n")).toContain("[ai-health] analyzer");
		expect(logged.join("\n")).not.toContain("despedir");
	});

	it("rerank: a 404 keeps the search order and is recorded; success clears it", async () => {
		respond(404);
		const failed = await rerank();
		expect(failed.backend).toBe("llm-rerank-failed");
		expect(failed.results.map((r) => r.key)).toEqual(["n:a1", "n:a2"]);
		expect(aiStagesHealth().rerank).toMatchObject({
			degraded: true,
			client_errors: 1,
			last_error: "http_404",
		});

		respond(200, '{"ranked":[{"id":3},{"id":1}]}');
		await rerank();
		expect(aiStagesHealth().rerank).toMatchObject({
			degraded: false,
			client_errors: 1,
		});
	});

	it("429 and 5xx are not recorded", async () => {
		for (const status of [429, 502]) {
			respond(status);
			await analyzeQuery("k", QUESTION);
			await rerank();
		}
		recordAiError("analyzer", "json_parse", "m");
		expect(aiStagesHealth().analyzer.client_errors).toBe(0);
		expect(aiStagesHealth().rerank.client_errors).toBe(0);
	});
});

describe("logs", () => {
	it("a failed analysis logs its code, never words of the question", async () => {
		const realFetch = globalThis.fetch;
		const realWarn = console.warn;
		const lines: string[] = [];
		console.warn = (...args: unknown[]) => lines.push(args.join(" "));
		globalThis.fetch = (async () =>
			Response.json({
				choices: [{ message: { content: '{"keywords": ["divorcio de Ana' } }],
			})) as unknown as typeof fetch;
		try {
			await analyzeQuery("k", "¿Puedo pedir el divorcio de Ana?");
		} finally {
			globalThis.fetch = realFetch;
			console.warn = realWarn;
		}
		expect(lines.join("\n")).toContain("json_parse");
		expect(lines.join("\n")).not.toContain("Ana");
	});
});
