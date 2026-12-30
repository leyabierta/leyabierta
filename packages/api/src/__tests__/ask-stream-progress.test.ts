/**
 * askStream passes each progress step on as it happens instead of holding it
 * until the next 10 s keepalive. Retrieval is replaced: no network, no index.
 */

import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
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
