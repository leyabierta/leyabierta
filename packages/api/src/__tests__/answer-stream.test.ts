/**
 * The reader of the streamed `{"checks","answer","declined"}` object: checks
 * must never leak, declined comes only from its field, and a piece may end
 * anywhere.
 */

import { describe, expect, it } from "bun:test";
import type { StreamDelta, StreamDone } from "../services/openrouter.ts";
import { answerReader, answerStream } from "../services/rag/answer-stream.ts";

const read = (pieces: string[]) => pieces.map(answerReader()).join("");

const DONE: StreamDone = { type: "done", tokensIn: 1, tokensOut: 2, cost: 0 };

async function events(texts: string[]) {
	const out: Array<StreamDelta | (StreamDone & { declined: boolean })> = [];
	const input = (async function* () {
		for (const text of texts) yield { type: "delta" as const, text };
		yield DONE;
	})();
	for await (const event of answerStream(input)) out.push(event);
	return out;
}

function declinedOf(raw: string, cut: number) {
	const next = answerReader();
	next(raw.slice(0, cut));
	next(raw.slice(cut));
	return next.declined();
}

describe("answerReader", () => {
	const raw = String.raw`{"checks":"no \"answer\":\"no\" 14 < 24 \\","answer":"S\u00ed.\n\nTienes\u2026 \"answer\":\"no\" \uD83D\uDE00 😀 \\","declined":false}`;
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

	it("reads declined from its field only, cut at any position", () => {
		const cases: Array<[string, boolean]> = [
			['{"checks":"x","answer":"No.","declined":true}', true],
			['{"checks":"x","answer":"No.","declined":false}', false],
			['{"checks":"x","answer":"No."}', false],
			['{"checks":"x","answer":"No.","declined":tr', false],
			['{"checks":"x","answer":"No.","declined":true', false],
			['{"checks":"x","answer":"No.","declined":true}\n```', true],
			[
				'{\n  "checks": "ninguna",\n  "answer": "No.",\n  "declined": true\n}',
				true,
			],
			['{"checks":"\\"declined\\":true","answer":"No."}', false],
			[
				'{"checks":"x","answer":"El texto \\"declined\\":true no importa.","declined":false}',
				false,
			],
		];
		for (const [raw, expected] of cases) {
			expect(declinedOf(raw, raw.length)).toBe(expected);
			for (let i = 0; i <= raw.length; i++) {
				expect(declinedOf(raw, i)).toBe(expected);
			}
		}
	});
});

describe("answerStream", () => {
	it("keeps the final event", async () => {
		expect(await events(['{"checks":"x","answer":"Ho', 'la"}'])).toEqual([
			{ type: "delta", text: "Ho" },
			{ type: "delta", text: "la" },
			{ ...DONE, declined: false },
		]);
	});

	it("passes declined on the final event", async () => {
		expect(
			await events([
				'{"checks":"ninguna","answer":"No puedo ayudarte.',
				'","declined":true}',
			]),
		).toEqual([
			{ type: "delta", text: "No puedo ayudarte." },
			{ ...DONE, declined: true },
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
