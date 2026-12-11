/**
 * `/leyes/:id/texto/` — the full consolidated text of a law, rendered at
 * request time by the API.
 *
 * One route for all ~12k laws instead of one static page per law (the Workers
 * Free plan caps a deploy at 20,000 assets, which is what made these pages
 * impossible to ship as static HTML). The Cloudflare Worker in front of this
 * endpoint only supplies the shell — `<html>`, `<head>`, CSS, the TOC script —
 * and wraps this region; everything heavy (Markdown → HTML, sanitizing,
 * injecting ~1,000+ article summaries for the big codes) happens here in Bun.
 *
 * This module is a pure function of its inputs: no DB, no git, no filesystem,
 * no env. The heading/id rules and the summary matcher come from
 * `packages/shared/src/`, shared with the web build, so a link into the text
 * (a Q&A citation, "Artículo por artículo") always lands on the same anchor.
 */

import { bakeArticleSummaries } from "../../../shared/src/article-summaries.ts";
import { escapeHtml } from "../../../shared/src/escape.ts";
import {
	boeUrl,
	RANK_LABELS,
	STATUS_LABELS,
} from "../../../shared/src/law-labels.ts";
import { lawBody, renderLawHtml } from "../../../shared/src/law-text.ts";

export interface LawTextPageInput {
	id: string;
	titulo: string;
	rango: string;
	estado: string;
	/** Whole law `.md` file, YAML frontmatter included (`lawBody` strips it). */
	markdown: string;
	/** `[heading, summary, blockId]` in document order, as the API emits it. */
	pairs: Array<[string, string, string?]>;
}

export interface LawTextPageOutput {
	/** The region only: the web shell adds `<html>`, CSS and scripts. */
	html: string;
	seoTitle: string;
	ogTitle: string;
	description: string;
}

/** Prefix of the `<title>`; the rest is a word-boundary cut of the law title. */
const TEXTO_SEO_PREFIX = "Texto completo — ";
/** Whole `<title>` budget, in Unicode code points (what Bing reports on). */
const TEXTO_SEO_MAX = 70;

/** Trailing punctuation/spaces removed after cutting at a word boundary. */
const TRAILING_NOISE = /[\s,;:.]+$/u;

/**
 * `<title>` for the text page: `Texto completo — <law title>`, cut at a word
 * boundary to fit 70 code points. No ellipsis — a truncated title with
 * "…" reads worse in a browser tab than a clean shorter phrase.
 *
 * Counts code points (`Array.from`), not UTF-16 units: law titles carry
 * accented and occasionally astral characters, and `.length` would cut them
 * short (or split a surrogate pair).
 */
export function textoSeoTitle(titulo: string): string {
	const budget = TEXTO_SEO_MAX - Array.from(TEXTO_SEO_PREFIX).length;
	const chars = Array.from(titulo.trim());
	if (chars.length <= budget) {
		return TEXTO_SEO_PREFIX + chars.join("").replace(TRAILING_NOISE, "");
	}
	let cut = chars.slice(0, budget).join("");
	// Drop the word the cut landed in the middle of; a single word longer than
	// the whole budget has no boundary to cut at, so it is cut hard.
	const boundary = /\s+\S*$/u.exec(cut);
	if (boundary && boundary.index > 0) cut = cut.slice(0, boundary.index);
	cut = cut.replace(TRAILING_NOISE, "");
	return TEXTO_SEO_PREFIX + cut;
}

/**
 * Render the page region for one law.
 *
 * `html` is deliberately not a document: no `<style>`, no `<script>`, no
 * `<html>`. The Worker owns those (it also fills `#toc-list` from the
 * rendered headings), so the same region renders identically under the web
 * shell in any runtime.
 */
export function renderLawTextPage(input: LawTextPageInput): LawTextPageOutput {
	const { id, titulo, rango, estado, markdown, pairs } = input;
	const content = bakeArticleSummaries(renderLawHtml(lawBody(markdown)), pairs);
	const summaryCount = pairs.filter(([, s]) => s).length;
	const boe = boeUrl(id);
	const title = escapeHtml(titulo);
	// `id` is the URL parameter, already matched against a real law by the route;
	// it goes into hrefs percent-encoded and into text escaped, like every other
	// value that reaches this markup.
	const lawPath = `/leyes/${encodeURIComponent(id)}/`;

	const html = `<a href="${lawPath}" class="back-link">&larr; Resumen de la ley</a>

<div class="law-header">
	<div class="law-kicker">Texto completo · ${escapeHtml(RANK_LABELS[rango] ?? rango)} · ${escapeHtml(STATUS_LABELS[estado] ?? estado)}</div>
	<h1 class="law-title">${title}</h1>
</div>

<div class="text-intro">
	<p>Texto consolidado tal como lo publica el BOE, que es la versión oficial.${summaryCount > 0 ? ` Junto a los artículos que lo tienen verás un resumen en lenguaje sencillo, generado con IA, que no es asesoramiento jurídico (<a href="/sobre/#resumenes-ia">cómo se hacen</a>).` : ""}</p>
	<div class="text-intro-actions">
		<a href="${lawPath}" class="btn-primary">Ver el resumen de la ley</a>
		<a href="${boe}" target="_blank" rel="noopener" class="btn-outline">Ver en el BOE</a>
	</div>
</div>

<div class="texto-layout">
	<nav class="toc" id="toc" aria-label="Índice del texto">
		<div class="toc-header">Índice</div>
		<div class="toc-list" id="toc-list"></div>
	</nav>
	<div class="law-content">${content}</div>
</div>

<p class="text-footer">
	Fuente: Agencia Estatal BOE (<a href="${boe}" target="_blank" rel="noopener">texto oficial</a>).
	<a href="${lawPath}">Volver al resumen de la ley</a>.
</p>`;

	return {
		html,
		seoTitle: textoSeoTitle(titulo),
		ogTitle: `Texto completo — ${titulo}`,
		// Not clamped: the Worker trims it to the meta budget it needs, and a
		// truncated descriptor here would lose the law title anyway.
		description: `Texto consolidado de ${titulo}, tal como lo publica el BOE, con un resumen en lenguaje sencillo junto a cada artículo.`,
	};
}
