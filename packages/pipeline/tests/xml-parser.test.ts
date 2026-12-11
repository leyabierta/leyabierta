import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderParagraphs } from "../src/transform/markdown.ts";
import {
	extractReforms,
	getBlockAtDate,
	parseTextXml,
} from "../src/transform/xml-parser.ts";

const FIXTURES_DIR = join(import.meta.dir, "fixtures");

function loadFixture(name: string): Uint8Array {
	return readFileSync(join(FIXTURES_DIR, name));
}

describe("parseTextXml", () => {
	const xml = loadFixture("constitucion-sample.xml");
	const blocks = parseTextXml(xml);

	test("parses all blocks from the Constitution", () => {
		expect(blocks.length).toBe(17);
	});

	test("extracts block attributes", () => {
		const art1 = blocks.find((b) => b.id === "a1");
		expect(art1).toBeDefined();
		expect(art1!.type).toBe("precepto");
		expect(art1!.title).toBe("Artículo 1");
	});

	test("parses version dates from YYYYMMDD format", () => {
		const art1 = blocks.find((b) => b.id === "a1")!;
		expect(art1.versions).toHaveLength(1);
		expect(art1.versions[0]!.publishedAt).toBe("1978-12-29");
	});

	test("parses multiple versions of an article", () => {
		const art13 = blocks.find((b) => b.id === "a13")!;
		expect(art13.versions).toHaveLength(2);
		expect(art13.versions[0]!.publishedAt).toBe("1978-12-29");
		expect(art13.versions[1]!.publishedAt).toBe("1992-08-28");
	});

	test("extracts paragraphs with css classes", () => {
		const art1 = blocks.find((b) => b.id === "a1")!;
		const paragraphs = art1.versions[0]!.paragraphs;
		expect(paragraphs[0]!.cssClass).toBe("articulo");
		expect(paragraphs[0]!.text).toBe("Artículo 1");
		expect(paragraphs[1]!.cssClass).toBe("parrafo");
	});

	test("skips footnotes (nota_pie)", () => {
		const art13 = blocks.find((b) => b.id === "a13")!;
		const v2 = art13.versions[1]!;
		const classes = v2.paragraphs.map((p) => p.cssClass);
		expect(classes).not.toContain("nota_pie");
	});
});

describe("extractReforms", () => {
	const xml = loadFixture("constitucion-sample.xml");
	const blocks = parseTextXml(xml);
	const reforms = extractReforms(blocks);

	test("extracts 4 reforms chronologically", () => {
		expect(reforms).toHaveLength(4);
		expect(reforms.map((r) => r.date)).toEqual([
			"1978-12-29",
			"1992-08-28",
			"2011-09-27",
			"2024-02-17",
		]);
	});

	test("tracks affected block IDs", () => {
		const reform1992 = reforms.find((r) => r.date === "1992-08-28")!;
		expect(reform1992.affectedBlockIds).toContain("a13");
	});

	test("first reform affects all original blocks", () => {
		const first = reforms[0]!;
		expect(first.affectedBlockIds.length).toBeGreaterThan(10);
	});
});

describe("getBlockAtDate", () => {
	const xml = loadFixture("constitucion-sample.xml");
	const blocks = parseTextXml(xml);
	const art13 = blocks.find((b) => b.id === "a13")!;

	test("returns original version before reform", () => {
		const version = getBlockAtDate(art13, "1990-01-01");
		expect(version).toBeDefined();
		expect(version!.publishedAt).toBe("1978-12-29");
		expect(
			version!.paragraphs.some((p) => p.text.includes("sufragio activo en")),
		).toBe(true);
	});

	test("returns reformed version after reform date", () => {
		const version = getBlockAtDate(art13, "2000-01-01");
		expect(version).toBeDefined();
		expect(version!.publishedAt).toBe("1992-08-28");
		expect(
			version!.paragraphs.some((p) =>
				p.text.includes("sufragio activo y pasivo"),
			),
		).toBe(true);
	});

	test("returns undefined before any version exists", () => {
		const version = getBlockAtDate(art13, "1970-01-01");
		expect(version).toBeUndefined();
	});
});

describe("normalizeWhitespace via <br><br>", () => {
	// Regression test for review finding on PR #67: the previous regex
	// `/\s*\n\s*/g` collapsed `\n\n` to `\n`, because `\s` matches `\n`. A
	// paragraph with two consecutive <br> elements produces "...\n\n..." inside
	// renderInlineNodes; downstream code (reforma.astro diff renderer) splits
	// on `\n\n` so the collapse silently merged paragraph breaks.
	const xml = new TextEncoder().encode(`<?xml version="1.0" encoding="utf-8"?>
<response>
  <data>
    <texto>
      <bloque id="a1" tipo="precepto" titulo="Artículo 1">
        <version id_norma="BOE-A-TEST" fecha_publicacion="20240101" fecha_vigencia="20240101">
          <p class="parrafo">First line.<br/><br/>Second line.</p>
        </version>
      </bloque>
    </texto>
  </data>
</response>`);

	test("preserves \\n\\n produced by consecutive <br> elements", () => {
		const blocks = parseTextXml(xml);
		const text = blocks[0]!.versions[0]!.paragraphs[0]!.text;
		expect(text).toBe("First line.\n\nSecond line.");
	});
});

describe("amending blockquote (sangrado)", () => {
	// BOE-A-2026-20385: "Se modifica el artículo 10 … que queda redactado como
	// sigue:" followed by the new text in <blockquote class="sangrado">. Dropping
	// it left the article (and its AI summary) with no substance at all.
	const xml = new TextEncoder().encode(`<?xml version="1.0" encoding="utf-8"?>
<response>
  <data>
    <texto>
      <bloque id="au" tipo="precepto" titulo="Artículo único">
        <version id_norma="BOE-A-TEST" fecha_publicacion="20261001" fecha_vigencia="20261002">
          <p class="articulo">Artículo único. Modificación de la Ley 29/1994.</p>
          <p class="parrafo">Se modifica el artículo 10, que queda redactado como sigue:</p>
          <blockquote class="sangrado">
            <p class="articulo">«Artículo 10. Prórroga del contrato.</p>
            <p class="parrafo_2">1. El contrato se prorrogará por plazos de cinco años.</p>
            <p class="parrafo">Se declara aplicable a los contratos vigentes.»</p>
            <table><tr><td>Plazo</td><td>5 años</td></tr></table>
            <blockquote><p class="nota_pie">Nota editorial interior.</p></blockquote>
          </blockquote>
          <blockquote class="soloTexto"><p class="parrafo">Téngase en cuenta que…</p></blockquote>
          <blockquote><p class="nota_pie">Se modifica por el art. 1.</p></blockquote>
        </version>
      </bloque>
    </texto>
  </data>
</response>`);
	const paragraphs = parseTextXml(xml)[0]!.versions[0]!.paragraphs;

	test("keeps the quoted text, as quotes, and drops editorial blockquotes", () => {
		expect(paragraphs).toEqual([
			{
				cssClass: "articulo",
				text: "Artículo único. Modificación de la Ley 29/1994.",
			},
			{
				cssClass: "parrafo",
				text: "Se modifica el artículo 10, que queda redactado como sigue:",
			},
			{ cssClass: "sangrado", text: "«Artículo 10. Prórroga del contrato." },
			{
				cssClass: "sangrado",
				text: "1. El contrato se prorrogará por plazos de cinco años.",
			},
			// Editorial-prefix filter must not eat quoted legal text.
			{
				cssClass: "sangrado",
				text: "Se declara aplicable a los contratos vigentes.»",
			},
			{ cssClass: "__table", text: "| Plazo | 5 años |\n| --- | --- |" },
		]);
	});

	test("the quoted article heading is not a heading of this law", () => {
		const md = renderParagraphs(paragraphs);
		expect(md).toContain("> «Artículo 10. Prórroga del contrato.");
		expect(md.match(/^##### /gm)).toHaveLength(1);
	});
});

describe("caducado blocks (fecha_caducidad)", () => {
	// Regression test for the duplicate-numbering findings the site showed on
	// BOE-A-2003-1813: the BOE keeps the pre-renumbering articulado in the XML
	// with `fecha_caducidad`, and the parser used to import it as current.
	const xml = new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
<response>
  <data>
    <texto>
      <bloque id="a1-13" tipo="precepto" titulo="Artículo 18">
        <version fecha_publicacion="20201123" id_norma="BOE-A-2020-15882" fecha_vigencia="20201124">
          <p class="articulo">Artículo 18. De la elaboración.</p>
        </version>
      </bloque>
      <bloque id="a1-10" tipo="precepto" fecha_caducidad="20201123" titulo="Artículo 18">
        <version fecha_publicacion="20021228" id_norma="BOE-A-2003-1813" fecha_vigencia="20021229">
          <p class="articulo">Artículo 18. Del ejercicio de las profesiones colegiadas.</p>
        </version>
      </bloque>
    </texto>
  </data>
</response>`);
	const blocks = parseTextXml(xml);
	const current = blocks.find((b) => b.id === "a1-13")!;
	const caducado = blocks.find((b) => b.id === "a1-10")!;

	test("reads fecha_caducidad as expiresAt", () => {
		expect(caducado.expiresAt).toBe("2020-11-23");
	});

	test("leaves blocks without fecha_caducidad without expiresAt", () => {
		expect(current.expiresAt).toBeUndefined();
	});

	test("the caducado block still renders before its expiry date", () => {
		const version = getBlockAtDate(caducado, "2020-11-22");
		expect(version?.publishedAt).toBe("2002-12-28");
	});

	test("the caducado block is gone at and after its expiry date", () => {
		expect(getBlockAtDate(caducado, "2020-11-23")).toBeUndefined();
		expect(getBlockAtDate(caducado, "2026-01-01")).toBeUndefined();
	});
});
