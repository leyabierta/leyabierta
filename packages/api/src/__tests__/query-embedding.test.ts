/**
 * The query embedding is on the path of a waiting citizen: stalled attempts are
 * retried at once and refusals show up in the AI health. No network.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { aiStagesHealth, resetAiHealth } from "../services/ai-health.ts";
import { embedQuery } from "../services/rag/embeddings.ts";

const realFetch = globalThis.fetch;
const realKey = process.env.OPENROUTER_API_KEY;
let errors: { mockRestore: () => void };

beforeEach(() => {
	resetAiHealth();
	process.env.OPENROUTER_API_KEY = "test";
	errors = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	globalThis.fetch = realFetch;
	if (realKey === undefined)
		Reflect.deleteProperty(process.env, "OPENROUTER_API_KEY");
	else process.env.OPENROUTER_API_KEY = realKey;
	errors.mockRestore();
	resetAiHealth();
});

const ok = () => Response.json({ data: [{ embedding: [1, 2] }] });
const timeout = () => new DOMException("timed out", "TimeoutError");

function respond(...steps: Array<() => Response>) {
	let calls = 0;
	globalThis.fetch = (async () => {
		const step = steps[Math.min(calls, steps.length - 1)]!;
		calls++;
		return step();
	}) as unknown as typeof fetch;
	return () => calls;
}

const embed = () => embedQuery("k", "qwen3-nan", "¿fianza?");

describe("embedQuery", () => {
	it("retries a timeout without an extra wait", async () => {
		const calls = respond(() => {
			throw timeout();
		}, ok);
		const start = performance.now();
		expect([...(await embed()).embedding]).toEqual([1, 2]);
		expect(calls()).toBe(2);
		expect(performance.now() - start).toBeLessThan(500);
	});

	it("retries when the body stalls after the headers", async () => {
		const calls = respond(
			() =>
				new Response(new ReadableStream({ start: (c) => c.error(timeout()) })),
			ok,
		);
		expect((await embed()).embedding).toHaveLength(2);
		expect(calls()).toBe(2);
	});

	it("gives up after three attempts", async () => {
		const calls = respond(() => {
			throw timeout();
		});
		expect(embed()).rejects.toThrow("timed out");
		await embed().catch(() => {});
		expect(calls()).toBe(6);
	});

	it("a refusal is not retried and is recorded until the next success", async () => {
		const calls = respond(() => new Response("no endpoints", { status: 404 }));
		await embed().catch(() => {});
		expect(calls()).toBe(1);
		expect(aiStagesHealth().embedding).toMatchObject({
			degraded: true,
			last_error: "http_404",
		});
		respond(ok);
		await embed();
		expect(aiStagesHealth().embedding.degraded).toBe(false);
	});
});
