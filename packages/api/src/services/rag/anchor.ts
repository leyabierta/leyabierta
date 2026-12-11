/**
 * Build a predictable HTML anchor ID from a block/article title.
 *
 * For articles (e.g. "Artículo 90. Derecho a la intimidad…") returns
 * "articulo-90"; "Artículo 1 bis" → "articulo-1-bis"; the hierarchical
 * numbering of the Catalan and Valencian codes keeps its whole path
 * ("Artículo 3.1-3" → "articulo-3-1-3").
 *
 * The rule lives in `packages/shared/src/article-designation.ts`, the same one
 * the text renderer uses for heading ids, so a citation's `anchor` cannot
 * drift from the page it links to. Consumers that only hold the BOE `blockId`
 * (a different id space) must keep linking to the BOE instead.
 *
 * Returns "" if the title doesn't look like an article reference.
 */
import { articleAnchor } from "../../../../shared/src/law-text.ts";

export function buildArticleAnchor(title: string): string {
	return articleAnchor(title) ?? "";
}
