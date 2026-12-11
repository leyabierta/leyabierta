import { describe, expect, test } from "bun:test";
import { jsonToNorm } from "../src/transform/json-cache.ts";
import { renderNormAtDate } from "../src/transform/markdown.ts";
import { extractReforms } from "../src/transform/xml-parser.ts";

/** Minimal cache file: one live block and the block it replaced. */
function makeRaw() {
	return {
		metadata: {
			title: "Ley de Pruebas",
			shortTitle: "Ley 1/2020",
			id: "BOE-A-2020-1",
			country: "es",
			rank: "ley",
			published: "2020-01-01",
			updated: "2021-06-01",
			status: "vigente",
			department: "Jefatura del Estado",
			source: "https://www.boe.es/eli/es/l/2020/01/01/1",
		},
		articles: [
			{
				blockId: "a1-2",
				blockType: "precepto",
				title: "Artículo 1",
				position: 0,
				expiresAt: null,
				versions: [
					{ date: "2021-06-01", sourceId: "BOE-A-2021-9", text: "Artículo 1." },
				],
				currentText: "Artículo 1.",
			},
			{
				blockId: "a1",
				blockType: "precepto",
				title: "Artículo 1",
				position: 1,
				expiresAt: "2021-06-01",
				versions: [
					{ date: "2020-01-01", sourceId: "BOE-A-2020-1", text: "Artículo 1." },
				],
				currentText: "Artículo 1.",
			},
		],
		reforms: [
			{ date: "2020-01-01", sourceId: "BOE-A-2020-1", affectedBlocks: ["a1"] },
			{
				date: "2021-06-01",
				sourceId: "BOE-A-2021-9",
				affectedBlocks: ["a1-2"],
			},
		],
	};
}

describe("jsonToNorm", () => {
	test("keeps expiresAt so a rebuild reproduces the removal", () => {
		const norm = jsonToNorm(makeRaw());
		expect(norm.blocks.find((b) => b.id === "a1")?.expiresAt).toBe(
			"2021-06-01",
		);
		expect(norm.blocks.find((b) => b.id === "a1-2")?.expiresAt).toBeUndefined();
	});

	test("a reform does not list the blocks it retired", () => {
		const reforms = extractReforms(jsonToNorm(makeRaw()).blocks);
		const r2021 = reforms.find((r) => r.date === "2021-06-01");
		expect(r2021?.affectedBlockIds).toEqual(["a1-2"]);
		// `a1` caducó: tampoco aparece en la reforma que lo introdujo, porque el
		// id ya no existe en el texto. Es lo mismo que hace la base al ingerir.
		const r2020 = reforms.find((r) => r.date === "2020-01-01");
		expect(r2020?.affectedBlockIds).toEqual([]);
	});

	test("the caducado block is rendered before its date and not after", () => {
		const norm = jsonToNorm(makeRaw());
		const before = renderNormAtDate(norm.metadata, norm.blocks, "2020-06-01");
		const after = renderNormAtDate(norm.metadata, norm.blocks, "2022-01-01");
		// One heading on each side: before it is the old article 1, after the
		// new one. The duplicated heading is what the site showed.
		expect(before.match(/^##### Artículo 1/gm)).toHaveLength(1);
		expect(after.match(/^##### Artículo 1/gm)).toHaveLength(1);
		expect(after).toContain("articulos: 1\n");
	});
});
