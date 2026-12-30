import { describe, expect, test } from "bun:test";
import { previousTurn, type Turn } from "../components/AskChat.tsx";
import { streamingText } from "../lib/citations";

const turn = (
	question: string,
	response: Partial<NonNullable<Turn["response"]>> | null = {},
	extra: Partial<Turn> = {},
): Turn => ({
	id: question,
	question,
	error: null,
	response: response && {
		answer: "…",
		citations: [],
		declined: false,
		meta: {
			articlesRetrieved: 1,
			temporalEnriched: false,
			latencyMs: 1,
			model: "m",
		},
		...response,
	},
	...extra,
});
const unfinished = {
	meta: {
		articlesRetrieved: 0,
		temporalEnriched: false,
		latencyMs: 0,
		model: "",
	},
};

describe("what a follow-up carries", () => {
	test("nothing when the conversation starts", () => {
		expect(previousTurn([])).toBeUndefined();
	});

	test("the last question and its short answer, not the long one", () => {
		expect(
			previousTurn([
				turn("primera", { tldr: "Sí." }),
				turn("segunda", { tldr: "No." }),
			]),
		).toEqual({ question: "segunda", answer: "No." });
	});

	test("the complete question when the last one was a follow-up too", () => {
		expect(
			previousTurn([
				turn("¿Y yo?", {}, { interpretedQuestion: "¿Y si soy yo?" }),
			]),
		).toEqual({ question: "¿Y si soy yo?", answer: undefined });
	});

	test("skips turns that failed or were cut", () => {
		expect(
			previousTurn([
				turn("buena", { tldr: "Sí." }),
				turn("fallida", null, { error: "Ha ocurrido un error." }),
				turn("cortada", unfinished),
			])?.question,
		).toBe("buena");
	});

	test("never exceeds what the API accepts", () => {
		const previous = previousTurn([
			turn("a".repeat(2000), { tldr: "b".repeat(2000) }),
		]);
		expect(previous?.question).toHaveLength(1000);
		expect(previous?.answer).toHaveLength(500);
	});
});

describe("an answer while it is being written", () => {
	const ANSWER = `**Sí.** Tienes **un mes** [BOE-A-2000-323, Artículos 556 y 518].

## Plazos

1. Uno [BOE-A-2000-323, Artículo 394.2; BOE-A-1889-4763, Art 1964].
- **Dos**: *ojo*.`;

	test("shows the articles instead of the codes", () => {
		expect(streamingText(ANSWER)).toContain(
			"**un mes** Artículo 556, Artículo 518.",
		);
	});

	test("never shows a code or a loose mark, wherever it is cut", () => {
		for (let i = 0; i <= ANSWER.length; i++) {
			const shown = streamingText(ANSWER.slice(0, i));
			expect(shown).not.toMatch(/\[|BOE-/);
			// Bold and italics are always closed.
			expect((shown.match(/\*\*/g) ?? []).length % 2).toBe(0);
			expect((shown.match(/\*/g) ?? []).length % 2).toBe(0);
			expect(shown).not.toMatch(/(^|\n)\s*(?:[-*#]+|\d+\.?)$/);
		}
	});

	test("keeps text without marks as it is", () => {
		expect(streamingText("Son 30 días")).toBe("Son 30 días");
	});
});
