/**
 * Build a predictable HTML anchor ID from a block/article title.
 *
 * For articles (e.g. "Artículo 90. Derecho a la intimidad...") returns
 * "articulo-90". For "Artículo 1 bis" returns "articulo-1-bis".
 *
 * This MUST stay in sync with the heading ID logic in
 * articleAnchor in packages/shared/src/law-text.ts (the ids on
 * /leyes/[id]/texto/, rendered at request time by the API) — both use the same
 * convention, so a citation's `anchor` lands on the right article there.
 * Consumers that only hold the BOE `blockId` (a different id space) must keep
 * linking to the BOE instead.
 *
 * Returns "" if the title doesn't look like an article reference.
 */
export function buildArticleAnchor(title: string): string {
	const m = title.match(
		/Art[ií]culo\s+(\d+(?:\.\d+)?(?:\s*(?:bis|ter|quater|quinquies|sexies|septies))?)/i,
	);
	if (!m?.[1]) return "";
	const id = m[1].toLowerCase().replace(/\s+/g, "-").replace(/\./g, "-");
	return `articulo-${id}`;
}
