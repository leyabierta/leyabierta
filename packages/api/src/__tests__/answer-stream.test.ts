/**
 * The reader of the streamed `{"checks","answer","declined"}` object: checks
 * must never leak, declined comes only from its field, and a piece may end
 * anywhere.
 */

import { describe, expect, it } from "bun:test";
import type { StreamDelta, StreamDone } from "../services/openrouter.ts";
import {
	answerReader,
	answerStream,
	type DeclineReason,
} from "../services/rag/answer-stream.ts";

const read = (pieces: string[]) => pieces.map(answerReader()).join("");

const DONE: StreamDone = { type: "done", tokensIn: 1, tokensOut: 2, cost: 0 };

async function events(texts: string[]) {
	const out: Array<
		StreamDelta | (StreamDone & { declineReason?: DeclineReason })
	> = [];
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
	return next.declineReason();
}

describe("answerReader", () => {
	const raw = String.raw`{"checks":"no \"answer\":\"no\" 14 < 24 \\","answer":"S\u00ed.\n\nTienes\u2026 \"answer\":\"no\" \uD83D\uDE00 😀 \\","declined":"no"}`;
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
		const cases: Array<[string, DeclineReason | undefined]> = [
			['{"checks":"x","answer":"No.","declined":"not_legal"}', "not_legal"],
			['{"checks":"x","answer":"No.","declined":"not_found"}', "not_found"],
			['{"checks":"x","answer":"No.","declined":"no"}', undefined],
			['{"checks":"x","answer":"No."}', undefined],
			['{"checks":"x","answer":"No.","declined":"not_leg', undefined],
			['{"checks":"x","answer":"No.","declined":"not_legal"', undefined],
			[
				'```json\n{\n  "checks": "x",\n  "answer": "No.",\n  "declined": "not_legal"\n}\n```',
				"not_legal",
			],
			[
				'{"checks":"\\"declined\\":\\"not_legal\\"}","answer":"No."}',
				undefined,
			],
			[
				'{"checks":"x","answer":"Dice \\"declined\\":\\"not_legal\\"}","declined":"no"}',
				undefined,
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
			{ ...DONE, declineReason: undefined },
		]);
	});

	it("passes the reason on the final event", async () => {
		expect(
			await events([
				'{"checks":"ninguna","answer":"No puedo ayudarte.',
				'","declined":"not_legal"}',
			]),
		).toEqual([
			{ type: "delta", text: "No puedo ayudarte." },
			{ ...DONE, declineReason: "not_legal" },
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
