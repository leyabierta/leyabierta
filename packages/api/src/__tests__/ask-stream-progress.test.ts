/**
 * askStream passes each progress step on as it happens instead of holding it
 * until the next 10 s keepalive. Retrieval is replaced: no network, no index.
 */

import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { createSchema } from "@leyabierta/pipeline";
import { RagPipeline } from "../services/rag/pipeline.ts";

function pipelineWith(retrieve: unknown) {
	const log = spyOn(console, "log").mockImplementation(() => {});
	const db = new Database(":memory:");
	createSchema(db);
	const pipeline = new RagPipeline(db, "k", "/nonexistent", {
		generateForBlock: async () => null,
	} as never);
	log.mockRestore();
	(pipeline as unknown as { retrieve: unknown }).retrieve = retrieve;
	return pipeline;
}

const early = {
	type: "early",
	reason: "no_articles",
	bestScore: 0,
	cost: { analyze: 0, embedding: 0 },
	tokens: { analyzeIn: 0, analyzeOut: 0, embedding: 0 },
};

test("progress arrives while retrieval is still running", async () => {
	let finished = false;
	const pipeline = pipelineWith(
		async (_r: unknown, _t: unknown, onProgress: (p: unknown) => void) => {
			await Bun.sleep(5);
			onProgress({ step: "retrieving" });
			await Bun.sleep(50);
			onProgress({ step: "ranking" });
			finished = true;
			return early;
		},
	);
	const seen: string[] = [];
	for await (const e of pipeline.askStream({ question: "¿fianza?" })) {
		if (e.type !== "progress") {
			seen.push(e.type);
			continue;
		}
		seen.push(e.step);
		if (e.step === "retrieving") expect(finished).toBe(false);
	}
	expect(seen).toEqual(["analyzing", "retrieving", "ranking", "chunk", "done"]);
});

test("a retrieval failure reaches the caller", async () => {
	const pipeline = pipelineWith(async () => {
		throw new Error("boom");
	});
	const drain = async () => {
		for await (const _ of pipeline.askStream({ question: "¿fianza?" })) {
			// drain
		}
	};
	expect(drain()).rejects.toThrow("boom");
});

const article = {
	normId: "BOE-A-1994-26003",
	blockId: "a11",
	blockTitle: "Artículo 11",
	normTitle: "Ley de Arrendamientos Urbanos",
	rank: "ley",
	sourceUrl: "https://www.boe.es/eli/es/l/1994/11/24/29",
	publishedAt: "1994-11-25",
	updatedAt: "2023-05-25",
	status: "vigente",
	text: "El arrendatario podrá desistir una vez transcurridos seis meses.",
	score: 1,
};
const ok = {
	type: "ok",
	articles: [article],
	support: [],
	key: [],
	allFusedArticles: [article],
	useTemporal: false,
	bestScore: 0.7,
	analyzed: {
		keywords: [],
		materias: [],
		temporal: false,
		nonLegal: false,
		jurisdiction: null,
	},
	cost: { analyze: 0, embedding: 0, rerank: 0 },
	tokens: { analyzeIn: 0, analyzeOut: 0, embedding: 0 },
};
const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

function streamDeclined(raw: string) {
	let aux = 0;
	globalThis.fetch = (async (_u: string, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		if (!body.stream) {
			aux++;
			return new Response(
				JSON.stringify({
					choices: [
						{
							message: {
								content: JSON.stringify({
									tldr: "Corta.",
									next_questions: ["¿Y si...?"],
								}),
							},
						},
					],
					usage: { cost: 0, prompt_tokens: 1, completion_tokens: 1 },
				}),
				{ status: 200 },
			);
		}
		return new Response(
			`data: ${JSON.stringify({ choices: [{ delta: { content: raw } }] })}\n\ndata: [DONE]\n\n`,
			{ status: 200 },
		);
	}) as unknown as typeof fetch;
	return () => aux;
}

async function run(raw: string) {
	const aux = streamDeclined(raw);
	const log = spyOn(console, "log").mockImplementation(() => {});
	const db = new Database(":memory:");
	createSchema(db);
	const pipeline = new RagPipeline(db, "k", "/nonexistent", {
		generateForBlock: async () => null,
	} as never);
	log.mockRestore();
	(pipeline as unknown as { retrieve: unknown }).retrieve = async () => ok;
	let text = "";
	let done: Record<string, unknown> | undefined;
	for await (const e of pipeline.askStream({ question: "¿pregunta?" })) {
		if (e.type === "chunk") text += e.text;
		else if (e.type === "done") done = e as unknown as Record<string, unknown>;
	}
	const row = db.query("SELECT declined, answer FROM ask_log").get() as {
		declined: number;
		answer: string;
	};
	db.close();
	return { text, done, row, aux: aux() };
}

test("declined comes from the field, and skips post-synthesis extras", async () => {
	const raw = JSON.stringify({
		checks: "ninguna",
		answer: "No puedo ayudarte con recetas.",
		declined: "not_legal",
	});
	const { text, done, row, aux } = await run(raw);
	expect(text).toBe("No puedo ayudarte con recetas.");
	expect(done?.declined).toBe(true);
	expect(done?.declineReason).toBe("not_legal");
	expect(done?.tldr).toBe("");
	expect(done?.nextQuestions).toEqual([]);
	expect(row).toEqual({ declined: 1, answer: text });
	expect(aux).toBe(0);
});

test("an answer with the old phrases is not declined when the field says false", async () => {
	const answer =
		"No he encontrado legislación sobre X, pero la ley de alquileres sí lo regula.";
	const raw = JSON.stringify({ checks: "ninguna", answer, declined: "no" });
	const { text, done, row, aux } = await run(raw);
	expect(text).toBe(answer);
	expect(done?.declined).toBe(false);
	expect(row.declined).toBe(0);
	expect(aux).toBe(1);
});

test("a missing or cut declined field is false and keeps the answer", async () => {
	for (const raw of [
		JSON.stringify({ checks: "ninguna", answer: "Sí." }),
		'{"checks":"ninguna","answer":"Sí.","declined":"not_f',
	]) {
		const { text, done, row } = await run(raw);
		expect(text).toBe("Sí.");
		expect(done?.declined).toBe(false);
		expect(row.declined).toBe(0);
	}
});

test("a question stopped before the answer says why", async () => {
	for (const [reason, expected] of [
		["no_articles", "not_found"],
		["low_confidence", "not_found"],
	]) {
		const pipeline = pipelineWith(async () => ({ ...early, reason }));
		for await (const e of pipeline.askStream({ question: "¿fianza?" })) {
			if (e.type === "done") expect(e.declineReason).toBe(expected as never);
		}
	}
	const raw = JSON.stringify({ suggested_questions: [] });
	streamDeclined(raw);
	const pipeline = pipelineWith(async () => ({
		...early,
		reason: "non_legal",
	}));
	const events = await Array.fromAsync(
		pipeline.askStream({ question: "¿paella?" }),
	);
	expect(events.at(-1)).toMatchObject({
		declined: true,
		declineReason: "not_legal",
	});
});

test("a declined question without a text gets the fixed one, not an error", async () => {
	const { text, done, row } = await run(
		'{"checks":"ninguna","answer":"","declined":"not_found"}',
	);
	expect(text).toContain("ningún artículo responde a tu pregunta");
	expect(done?.declineReason).toBe("not_found");
	expect(row).toEqual({ declined: 1, answer: text });
	expect(run('{"checks":"x","answer":"","declined":"no"}')).rejects.toThrow();
});
