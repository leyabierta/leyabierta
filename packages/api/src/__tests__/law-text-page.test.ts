/**
 * Unit tests for the request-time renderer of `/leyes/:id/texto`.
 *
 * Pure: no DB, no git, no filesystem. The fixture is a tiny law in the shape
 * the pipeline writes (YAML frontmatter + Markdown headings), so the tests
 * exercise the real heading shift/ids from `packages/shared/src/law-text.ts`
 * and the summary matcher, not a mock of them.
 */

import { describe, expect, it } from "bun:test";
import { renderLawTextPage, textoSeoTitle } from "../services/law-text-page.ts";

const ID = "BOE-A-2024-1";
const TITULO = "Ley Orgánica de prueba para el texto completo";
const BOE = `https://www.boe.es/buscar/act.php?id=${ID}`;

const MARKDOWN = `---
titulo: "${TITULO}"
identificador: "${ID}"
rango: "ley_organica"
estado: "vigente"
---

# ${TITULO}

## TÍTULO I. De los derechos

### Artículo 14. Igualdad ante la ley

Los españoles son iguales ante la ley.

### Artículo 15. Derecho a la vida

Todos tienen derecho a la vida.
`;

function render(
	pairs: Array<[string, string, string?]>,
	titulo = TITULO,
): ReturnType<typeof renderLawTextPage> {
	return renderLawTextPage({
		id: ID,
		titulo,
		rango: "ley_organica",
		estado: "vigente",
		markdown: MARKDOWN,
		pairs,
	});
}

const PAIRS: Array<[string, string, string]> = [
	[
		"Artículo 14. Igualdad ante la ley",
		"Todos somos iguales ante la ley.",
		"a14",
	],
];

describe("renderLawTextPage", () => {
	it("injects the summary note right after its article heading", () => {
		const { html } = render(PAIRS);
		// The article heading is an h4 (markdown levels shift down by one) with
		// the predictable id, and the note follows it immediately.
		expect(html).toContain('<h4 id="articulo-14">');
		expect(html).toMatch(
			/<h4 id="articulo-14">[^<]*<\/h4><div class="article-summary" role="note">/,
		);
		const headingEnd = html.indexOf('id="articulo-14"');
		const note = html.indexOf('class="article-summary"');
		expect(note).toBeGreaterThan(headingEnd);
		// The article without a summary gets no note near it: exactly one note.
		expect(html.match(/class="article-summary"/g)).toHaveLength(1);
		expect(html).toContain("Todos somos iguales ante la ley.");
	});

	it("renders the page region with navigation, kicker labels and BOE links", () => {
		const { html } = render(PAIRS);
		expect(html).toContain(`<a href="/leyes/${ID}/" class="back-link">`);
		expect(html).toContain("Texto completo · Ley Orgánica · En vigor");
		expect(html).toContain(`<h1 class="law-title">${TITULO}</h1>`);
		expect(html).toContain(`href="${BOE}" target="_blank" rel="noopener"`);
		expect(html).toContain('id="toc-list"');
		expect(html).toContain('id="toc"');
		expect(html).toContain('<div class="law-content">');
		// TÍTULO I survives as a structural heading.
		expect(html).toContain("TÍTULO I. De los derechos");
	});

	it("describes the AI summaries only when the law has some", () => {
		expect(render(PAIRS).html).toContain("Junto a los artículos que lo tienen");
		const { html } = render([]);
		expect(html).not.toContain("Junto a los artículos que lo tienen");
		expect(html).not.toContain('class="article-summary"');
		// The rest of the page is unchanged.
		expect(html).toContain('id="toc-list"');
		expect(html).toContain(`href="${BOE}"`);
	});

	it("is a region, never a document", () => {
		const { html } = render(PAIRS);
		expect(html).not.toContain("<html");
		expect(html).not.toContain("<style");
		expect(html).not.toContain("<script");
	});

	it("falls back to the raw rank/status key when there is no label", () => {
		const { html } = renderLawTextPage({
			id: ID,
			titulo: TITULO,
			rango: "rango_desconocido",
			estado: "estado_desconocido",
			markdown: MARKDOWN,
			pairs: [],
		});
		expect(html).toContain(
			"Texto completo · rango_desconocido · estado_desconocido",
		);
	});

	it("escapes a raw rank/status fallback instead of emitting it", () => {
		const out = renderLawTextPage({
			id: ID,
			titulo: TITULO,
			rango: '<script>alert("rango")</script>',
			estado: '<img src=x onerror="estado">',
			markdown: MARKDOWN,
			pairs: [],
		});
		expect(out.html).not.toContain("<script>");
		expect(out.html).not.toContain("<img");
		expect(out.html).toContain("&lt;script&gt;");
	});

	it("percent-encodes the law id in the links back to the summary", () => {
		const out = renderLawTextPage({
			id: "BOE A/2024 1",
			titulo: TITULO,
			rango: "ley_organica",
			estado: "vigente",
			markdown: MARKDOWN,
			pairs: [],
		});
		const href = 'href="/leyes/BOE%20A%2F2024%201/"';
		expect(out.html.split(href).length - 1).toBe(3);
	});

	it("keeps the whole article path in hierarchical codes", () => {
		const body = `---
titulo: "Decreto Legislativo"
identificador: "DOGC-f-2008-90017"
rango: "decreto_legislativo"
estado: "vigente"
---

# Decreto Legislativo

### Artículo 3.1-1. Hecho imponible.

Texto.

### Artículo 3.1-3. Exención.

Texto de la exención.
`;
		const { html } = renderLawTextPage({
			id: "DOGC-f-2008-90017",
			titulo: "Decreto Legislativo",
			rango: "decreto_legislativo",
			estado: "vigente",
			markdown: body,
			pairs: [["Artículo 3.1-3. Exención", "Los sujetos pasivos…", "a313"]],
		});
		// Each article keeps its own id: the finding card can compute it, and
		// the old positional suffix is not what decides where a link lands.
		expect(html).toContain('id="articulo-3-1-1"');
		expect(html).toContain('id="articulo-3-1-3"');
		expect(html).not.toContain('id="articulo-3-1"');
		// And the previous id travels along, so a shared #articulo-3-1 still
		// reaches the first article of the series.
		expect(html).toContain('data-legacy-anchor="articulo-3-1"');
		// The AI summary still lands next to its article.
		expect(html).toMatch(
			/<h4 id="articulo-3-1-3"[^>]*>[^<]*<\/h4><div class="article-summary"/,
		);
	});

	it("returns the SEO values the Worker puts in the head", () => {
		const out = render(PAIRS);
		expect(out.ogTitle).toBe(`Texto completo — ${TITULO}`);
		expect(out.description).toBe(
			`Texto consolidado de ${TITULO}, tal como lo publica el BOE, con un resumen en lenguaje sencillo junto a cada artículo.`,
		);
		expect(Array.from(out.seoTitle).length).toBeLessThanOrEqual(70);
	});
});

describe("textoSeoTitle", () => {
	const cp = (s: string) => Array.from(s).length;

	it("keeps a short title whole", () => {
		expect(textoSeoTitle("Código Civil")).toBe("Texto completo — Código Civil");
	});

	it("fits a 300-character title in 70 code points", () => {
		const long = Array.from({ length: 50 }, (_, i) => `palabra${i}`).join(" ");
		expect(cp(long)).toBeGreaterThan(300);
		const title = textoSeoTitle(long);
		expect(cp(title)).toBeLessThanOrEqual(70);
		expect(title.startsWith("Texto completo — ")).toBe(true);
	});

	it("cuts at a word boundary, without ellipsis or trailing punctuation", () => {
		const source = Array.from({ length: 50 }, (_, i) => `palabra${i}`);
		const title = textoSeoTitle(source.join(", "));
		// Every word survives whole and in order: a cut inside a word would leave
		// "palabra1" (from "palabra10") and break the comparison.
		const words = title
			.slice("Texto completo — ".length)
			.split(" ")
			.map((w) => w.replace(/,$/, ""));
		expect(words.length).toBeGreaterThan(1);
		expect(words.length).toBeLessThan(source.length);
		expect(words).toEqual(source.slice(0, words.length));
		expect(title).not.toContain("…");
		expect(title).not.toMatch(/[\s,;:.]$/);
	});

	it("counts code points, not UTF-16 units", () => {
		// Astral characters (emoji) are 2 UTF-16 units but 1 code point each.
		const emoji = Array.from({ length: 100 }, () => "🏛").join("");
		const title = textoSeoTitle(emoji);
		expect(cp(title)).toBeLessThanOrEqual(70);
		expect(title.isWellFormed()).toBe(true);
	});
});
