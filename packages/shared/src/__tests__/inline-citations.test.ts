import { describe, expect, test } from "bun:test";
import { parseInlineCitations } from "../inline-citations.ts";

const read = (text: string) =>
	parseInlineCitations(text).map((c) =>
		c.refs.map((r) => `${r.normId} ${r.article}`),
	);

describe("parseInlineCitations", () => {
	test.each([
		["[BOE-A-2000-323, Artículo 394.2]", ["BOE-A-2000-323 Artículo 394.2"]],
		["[BOE-A-1889-4763, Art 1964]", ["BOE-A-1889-4763 Artículo 1964"]],
		["[BOE-A-1889-4763, art. 1964]", ["BOE-A-1889-4763 Artículo 1964"]],
		[
			"[BOE-A-1985-14880, Artículo ochenta y ocho]",
			["BOE-A-1985-14880 Artículo ochenta y ocho"],
		],
		[
			"[BOE-A-2000-323, Artículos 556 y 518]",
			["BOE-A-2000-323 Artículo 556", "BOE-A-2000-323 Artículo 518"],
		],
		[
			"[BOE-A-2000-323, Artículos 1, 2 bis y 3.1]",
			[
				"BOE-A-2000-323 Artículo 1",
				"BOE-A-2000-323 Artículo 2 bis",
				"BOE-A-2000-323 Artículo 3.1",
			],
		],
		[
			"[BOE-A-2000-323, Artículo 245.5; BOE-A-2025-76, Artículo 9.2.b]",
			["BOE-A-2000-323 Artículo 245.5", "BOE-A-2025-76 Artículo 9.2.b"],
		],
		[
			"[BOE-A-2000-323, Artículo 245.1; Artículo 244.1]",
			["BOE-A-2000-323 Artículo 245.1", "BOE-A-2000-323 Artículo 244.1"],
		],
		[
			"[BOE-A-2000-323, Artículo 245 bis.1-3]",
			["BOE-A-2000-323 Artículo 245 bis.1-3"],
		],
		// "apartado 2 y 3" is not a list of articles.
		[
			"[BOE-A-2000-323, Artículo 5, apartado 2 y 3]",
			["BOE-A-2000-323 Artículo 5, apartado 2 y 3"],
		],
		[
			"[BOE-A-2020-4859, Disposición adicional primera]",
			["BOE-A-2020-4859 Disposición adicional primera"],
		],
		[
			"[DOCM-q-2023-90063, Artículo 166.4]",
			["DOCM-q-2023-90063 Artículo 166.4"],
		],
	])("%s", (text, refs) => {
		expect(read(text)).toEqual([refs]);
	});

	test("reports where each bracket is and ignores other brackets", () => {
		const text = "Sí [nota] [BOE-A-2000-323, Artículo 2]. Fin.";
		const [c, ...rest] = parseInlineCitations(text);
		expect(rest).toEqual([]);
		expect(text.slice(c!.index, c!.index + c!.length)).toBe(
			"[BOE-A-2000-323, Artículo 2]",
		);
	});
});
