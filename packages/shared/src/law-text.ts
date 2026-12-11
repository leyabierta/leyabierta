/**
 * Render a law's Markdown body to HTML for the law pages.
 *
 * Lives in packages/shared because two different runtimes need identical
 * output:
 * - the web build (`/leyes/[id]/` reads the article anchors to link its
 *   "Artículo por artículo" list into the text page),
 * - the API, which renders the full text of `/leyes/[id]/texto/` at request
 *   time (`services/law-text-page.ts`).
 * Both must produce identical heading ids, so the heading/id logic lives here
 * and nowhere else.
 */

import MarkdownIt from "markdown-it";
import sanitizeHtml from "sanitize-html";
import {
	legacyArticleDesignation,
	parseArticleDesignation,
} from "./article-designation.ts";

/**
 * Predictable id for an article heading: "Artículo 90. ..." → "articulo-90",
 * "Artículo 1 bis" → "articulo-1-bis", "Artículo 3.1-3" → "articulo-3-1-3".
 *
 * The full numeric path matters: with only the first segment, every article in
 * a code's 3.1 series collided on `articulo-3-1` and the renderer's positional
 * suffix (`-2`, `-3`…) decided the id, which the finding cards and the Q&A
 * citations cannot reproduce. The parser is shared with the API anchor and the
 * reference linter (packages/shared/src/article-designation.ts).
 */
export function articleAnchor(text: string): string | null {
	const designation = parseArticleDesignation(text);
	return designation ? `articulo-${designation.path}` : null;
}

function slugify(text: string): string {
	return text
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60);
}

/**
 * Id que tendr\u00e1 un encabezado en la p\u00e1gina de texto: el de art\u00edculo cuando lo
 * es, y el slug del t\u00edtulo en otro caso. Es la misma regla que usa el
 * renderizador, para que enlazar un bloque desde un hallazgo no invente un
 * ancla distinta.
 */
export function headingAnchor(text: string): string | null {
	return articleAnchor(text) ?? slugify(text) ?? null;
}

interface RenderEnv {
	usedIds: Map<string, number>;
	/** Ids de la regla anterior, para no romper enlaces ya compartidos. */
	usedLegacyIds: Map<string, number>;
}

// Shift all heading levels down by 1 (h1→h2, h2→h3, etc.) so the page has a
// single H1 — the law title rendered in the page header.
const md = new MarkdownIt();
md.renderer.rules.heading_open = (
	tokens,
	idx,
	options,
	env: RenderEnv,
	self,
) => {
	const token = tokens[idx]!;
	const origLevel = Number(token.tag.slice(1));
	token.tag = `h${Math.min(origLevel + 1, 6)}`;
	// Ids for linking. Articles get predictable ids ("articulo-90"); other
	// headings (titles, chapters, disposiciones) get slugified ids. Repeated
	// ids get a numeric suffix ("primera", "primera-2", ...) so every heading
	// is addressable; the first occurrence keeps the bare id, as before.
	if (origLevel >= 2) {
		const text = tokens[idx + 1]?.content;
		if (text) {
			const base = headingAnchor(text);
			if (base) {
				const seen = env.usedIds.get(base) ?? 0;
				env.usedIds.set(base, seen + 1);
				const id = seen === 0 ? base : `${base}-${seen + 1}`;
				token.attrSet("id", id);
				const legacy = legacyArticleDesignation(text);
				if (legacy) {
					const legacySeen = env.usedLegacyIds.get(legacy) ?? 0;
					env.usedLegacyIds.set(legacy, legacySeen + 1);
					const legacyId =
						legacySeen === 0 ? legacy : `${legacy}-${legacySeen + 1}`;
					if (legacyId !== id) token.attrSet("data-legacy-anchor", legacyId);
				}
			}
		}
	}
	return self.renderToken(tokens, idx, options);
};
md.renderer.rules.heading_close = (tokens, idx, options, _env, self) => {
	const token = tokens[idx]!;
	token.tag = `h${Math.min(Number(token.tag.slice(1)) + 1, 6)}`;
	return self.renderToken(tokens, idx, options);
};

/** Strip the YAML frontmatter from a law file. */
export function lawBody(raw: string): string {
	return raw.match(/^---[\s\S]*?---\s*([\s\S]*)$/)?.[1] ?? raw;
}

/**
 * Markdown → HTML. `sanitize` runs the allow-list pass needed before the HTML
 * is put on a page; callers that only read headings (anchors) can skip it,
 * since it never touches heading text or ids.
 */
export function renderLawHtml(body: string, sanitize = true): string {
	const html = md.render(body, {
		usedIds: new Map(),
		usedLegacyIds: new Map(),
	} satisfies RenderEnv);
	if (!sanitize) return html;
	return sanitizeHtml(html, {
		allowedTags: [
			"h1",
			"h2",
			"h3",
			"h4",
			"h5",
			"h6",
			"p",
			"ul",
			"ol",
			"li",
			"em",
			"strong",
			"a",
			"table",
			"thead",
			"tbody",
			"tr",
			"th",
			"td",
			"blockquote",
			"br",
			"span",
			"div",
			"sup",
			"sub",
			"hr",
			"code",
			"pre",
			"dl",
			"dt",
			"dd",
		],
		allowedAttributes: {
			a: ["href", "title"],
			th: ["colspan", "rowspan"],
			td: ["colspan", "rowspan"],
			span: ["class"],
			div: ["class"],
			h2: ["id", "data-legacy-anchor"],
			h3: ["id", "data-legacy-anchor"],
			h4: ["id", "data-legacy-anchor"],
			h5: ["id", "data-legacy-anchor"],
			h6: ["id", "data-legacy-anchor"],
		},
		allowedSchemes: ["https", "http"],
	});
}
