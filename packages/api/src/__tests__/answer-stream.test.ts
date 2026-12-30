/**
 * The reader of the streamed `{"checks","answer"}` object: checks must never
 * leak, and a piece may end anywhere.
 */

import { describe, expect, it } from "bun:test";
import type { StreamDelta, StreamDone } from "../services/openrouter.ts";
import { answerReader, answerStream } from "../services/rag/answer-stream.ts";

const read = (pieces: string[]) => pieces.map(answerReader()).join("");

const DONE: StreamDone = { type: "done", tokensIn: 1, tokensOut: 2, cost: 0 };

async function events(texts: string[]) {
	const out: Array<StreamDelta | StreamDone> = [];
	const input = (async function* () {
		for (const text of texts) yield { type: "delta" as const, text };
		yield DONE;
	})();
	for await (const event of answerStream(input)) out.push(event);
	return out;
}

describe("answerReader", () => {
	const raw = String.raw`{"checks":"no \"answer\":\"no\" 14 < 24 \\","answer":"S\u00ed.\n\nTienes\u2026 \"answer\":\"no\" \uD83D\uDE00 😀 \\"}`;
	const expected = 'Sí.\n\nTienes… "answer":"no" 😀 😀 \\';

	it("gives the answer and never the checks, cut at any position", () => {
		for (let i = 0; i <= raw.length; i++) {
			expect(read([raw.slice(0, i), raw.slice(i)])).toBe(expected);
		}
		expect(read(raw.split(""))).toBe(expected);
	});

	it("gives each piece as soon as it arrives", () => {
		const next = answerReader();
		expect(next('{"checks":"14 < 24')).toBe("");
		expect(next('","answer":"Ho')).toBe("Ho");
		expect(next("la\\")).toBe("la");
		expect(next('n"}')).toBe("\n");
		expect(next(" ")).toBe("");
	});

	it("allows spaces and line breaks between the fields", () => {
		expect(read(['{ "checks" : "x" ,\n "answer" : "Hola" }'])).toBe("Hola");
	});

	it("skips what a model writes around the object", () => {
		const wrapped = '```json\n{"checks":"secreto","answer":"Hola"}\n```';
		expect(read(wrapped.split(""))).toBe("Hola");
	});
});

describe("answerStream", () => {
	it("keeps the final event", async () => {
		expect(await events(['{"checks":"x","answer":"Ho', 'la"}'])).toEqual([
			{ type: "delta", text: "Ho" },
			{ type: "delta", text: "la" },
			DONE,
		]);
	});

	it("fails without an answer, and does not say what there was", async () => {
		for (const text of ['{"checks":"secreto"}', '{"checks":"secr', "secreto"]) {
			const error = await events([text]).catch((e) => e);
			expect(error).toBeInstanceOf(Error);
			expect(String(error)).not.toContain("secr");
		}
	});
});
