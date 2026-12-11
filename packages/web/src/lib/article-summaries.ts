/**
 * Per-article citizen summaries on the web side.
 *
 * The matcher itself (`matchArticleSummaries`, `bakeArticleSummaries`,
 * `normKey`) lives in packages/shared because the API renders the text page
 * from the same pairs and must produce identical anchors. This module is the
 * web's import surface for it: it re-exports the shared matcher (so the ~10
 * existing importers keep working) and adds the one web-only helper,
 * `articleLabel`, which builds the labels of the "Artículo por artículo" list.
 */

export {
	AI_SUMMARIES_EXPLAINER_HREF,
	type ArticleSummaryItem,
	bakeArticleSummaries,
	decodeEntities,
	matchArticleSummaries,
	normKey,
	renderArticleSummary,
} from "../../../shared/src/article-summaries.ts";

const ORDINAL_HEADING =
	/^(primer[ao]?|segund[ao]|tercer[ao]?|cuart[ao]|quint[ao]|sext[ao]|s[ée]ptim[ao]|octav[ao]|noven[ao]|d[ée]cim[ao]|und[ée]cim[ao]|duod[ée]cim[ao]|d[ée]cimo?\s*\S+|vig[ée]sim[ao].*|[úu]nic[ao])$/i;

function sentenceCase(s: string): string {
	const lower = s.toLocaleLowerCase("es");
	return lower.charAt(0).toLocaleUpperCase("es") + lower.slice(1);
}

/**
 * Short, readable label for an article in the "Artículo por artículo" list:
 * "Artículo 14. Igualdad ante la ley." → "Artículo 14 — Igualdad ante la ley";
 * a bare ordinal under a disposiciones section ("Primera." under
 * "DISPOSICIONES TRANSITORIAS") → "Disposiciones transitorias — Primera".
 */
export function articleLabel(heading: string, section: string | null): string {
	const h = heading.replace(/\s+/g, " ").trim();
	const m =
		/^(?:Art[íi]culo|Art\.?)\s+([\p{L}\d]+(?:\s+(?:bis|ter|quater|quinquies|sexies|septies|octies|novies|decies))?(?:\.\d+)*)(?:\.?\s*[ºª])?\.?\s*(.*)$/iu.exec(
			h,
		);
	if (m) {
		const art = `Artículo ${m[1]}`;
		const rest = m[2]!.replace(/\.$/, "").trim();
		return rest ? `${art} — ${rest}` : art;
	}
	const bare = h.replace(/\.$/, "").trim();
	if (section && ORDINAL_HEADING.test(bare)) {
		return `${sentenceCase(section)} — ${bare}`;
	}
	const d = /^(.+?)\.\s+(.+?)\.?$/.exec(h);
	if (d && /^(Disposici[óo]n|Anexo)\b/i.test(d[1]!)) return `${d[1]} — ${d[2]}`;
	return bare;
}
