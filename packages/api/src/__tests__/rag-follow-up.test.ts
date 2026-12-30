/**
 * A follow-up ("¿Y si es temporal?") must be searched and answered as a
 * complete question, stay stored as it was typed, and still be answered when
 * the rewrite fails. No network: global fetch is stubbed.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createSchema } from "@leyabierta/pipeline";
import { Elysia } from "elysia";
import { askRoutes } from "../routes/ask.ts";
import { aiStagesHealth, resetAiHealth } from "../services/ai-health.ts";
import { understandFollowUp } from "../services/rag/follow-up.ts";
import { type AskRequest, RagPipeline } from "../services/rag/pipeline.ts";

const TYPED = "¿Y si es temporal?";
const FULL = "¿Cuánto preaviso debo dar si mi contrato es temporal?";
const PREVIOUS = {
	question: "¿Cuánto preaviso debo dar para dejar mi trabajo?",
	answer: "El que diga tu convenio.",
};

const realFetch = globalThis.fetch;
let sent: string[] = [];
let warn: ReturnType<typeof spyOn>;
let error: ReturnType<typeof spyOn>;

beforeEach(() => {
	sent = [];
	resetAiHealth();
	warn = spyOn(console, "warn").mockImplementation(() => {});
	error = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	globalThis.fetch = realFetch;
	warn.mockRestore();
	error.mockRestore();
	resetAiHealth();
});

function modelReplies(pregunta: string, status = 200) {
	globalThis.fetch = (async (_url: string, init?: RequestInit) => {
		sent.push(String(init?.body));
		const call = {
			function: { name: "completar", arguments: JSON.stringify({ pregunta }) },
		};
		return new Response(
			JSON.stringify(
				status === 200
					? { choices: [{ message: { tool_calls: [call] } }] }
					: { error: { message: `refused: ${TYPED}` } },
			),
			{ status },
		);
	}) as unknown as typeof fetch;
}

describe("understandFollowUp", () => {
	test("completes the question with the previous turn", async () => {
		modelReplies(FULL);
		const { question } = await understandFollowUp("k", TYPED, PREVIOUS);
		expect(question).toBe(FULL);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain(PREVIOUS.question);
		expect(sent[0]).toContain(PREVIOUS.answer);
		// Same privacy routing as every other call with a citizen's question.
		expect(JSON.parse(sent[0]!).provider).toMatchObject({
			zdr: true,
			data_collection: "deny",
		});
	});

	test("the first question of a conversation costs no call", async () => {
		modelReplies(FULL);
		const { question } = await understandFollowUp("k", TYPED, undefined);
		expect(question).toBe(TYPED);
		expect(sent).toHaveLength(0);
	});

	test("an empty or endless rewrite is ignored", async () => {
		for (const bad of ["", "a".repeat(1001)]) {
			modelReplies(bad);
			expect((await understandFollowUp("k", TYPED, PREVIOUS)).question).toBe(
				TYPED,
			);
		}
	});

	test("a rewrite that only fixes the spelling is not another question", async () => {
		modelReplies("¿Cuántos días de vacaciones tengo?");
		const typed = "cuantos dias de vacaciones tengo";
		const { question } = await understandFollowUp("k", typed, PREVIOUS);
		expect(question).toBe(typed);
	});

	test("a refused call leaves the question as typed, visible and unlogged", async () => {
		modelReplies("", 404);
		const { question } = await understandFollowUp("k", TYPED, PREVIOUS);
		expect(question).toBe(TYPED);
		expect(aiStagesHealth().follow_up).toMatchObject({
			degraded: true,
			last_error: "http_404",
		});
		const logged = [...warn.mock.calls, ...error.mock.calls].flat().join("\n");
		expect(logged).not.toContain("temporal");
		expect(logged).not.toContain("preaviso");
	});
});

describe("a follow-up through the API", () => {
	function app() {
		const db = new Database(":memory:");
		createSchema(db);
		const pipeline = new RagPipeline(db, "k");
		const searched: AskRequest[] = [];
		Object.assign(pipeline, {
			retrieve: async (request: AskRequest) => {
				searched.push(request);
				return {
					type: "early",
					reason: "no_articles",
					bestScore: 0,
					cost: { analyze: 0, embedding: 0 },
					tokens: { analyzeIn: 0, analyzeOut: 0, embedding: 0 },
				};
			},
		});
		const routes = new Elysia().use(askRoutes(pipeline));
		const post = (path: string, body: unknown) =>
			routes.handle(
				new Request(`http://localhost${path}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				}),
			);
		const stored = () =>
			db
				.query<{ question: string }, []>("SELECT question FROM ask_log")
				.all()
				.map((r) => r.question);
		return { post, searched, stored };
	}

	for (const path of ["/v1/ask", "/v1/ask/stream"]) {
		test(`${path} searches the complete question and stores the typed one`, async () => {
			modelReplies(FULL);
			const { post, searched, stored } = app();
			const res = await post(path, { question: TYPED, previous: PREVIOUS });
			const body = await res.text();
			expect(searched[0]?.question).toBe(FULL);
			expect(body).toContain(`"interpretedQuestion":"${FULL}"`);
			expect(stored()).toEqual([TYPED]);
		});

		test(`${path} without a previous turn works as before`, async () => {
			modelReplies(FULL);
			const { post, searched } = app();
			const res = await post(path, { question: TYPED });
			expect(await res.text()).not.toContain("interpretedQuestion");
			expect(searched[0]?.question).toBe(TYPED);
			expect(sent).toHaveLength(0);
		});

		test(`${path} rejects a previous turn that is too long`, async () => {
			const { post, searched } = app();
			const res = await post(path, {
				question: TYPED,
				previous: { question: "a".repeat(1001) },
			});
			expect(res.status).toBeGreaterThanOrEqual(400);
			expect(searched).toHaveLength(0);
		});
	}
});
