/**
 * Inline citations of a Q&A answer: `[BOE-A-2000-323, Artículo 394.2]`.
 *
 * Shared by the API (which verifies them) and the web (which links them), so
 * a citation one of them reads cannot be plain text for the other. The model
 * is asked for one article per bracket but also writes lists, several laws in
 * one bracket, "Art 1964" and numbers in words; all of them are read here.
 */

export interface CitationRef {
	normId: string;
	/** Label of the article, "Artículo 394.2" or as written if not numbered. */
	article: string;
}

export interface InlineCitation {
	/** Position and length of the whole bracket in the text. */
	index: number;
	length: number;
	refs: CitationRef[];
}

const NORM_ID = String.raw`[A-Z]{2,5}-[A-Za-z]-\d{4}-\d+`;
const BRACKET = new RegExp(
	String.raw`\[(${NORM_ID}\s*,\s*(?:Art|Disp|Anexo)[^[\]]{1,400})\]`,
	"gi",
);
const PART = new RegExp(String.raw`^(?:(${NORM_ID})\s*,\s*)?(.+)$`, "s");
const NUMBER = String.raw`\d[\w.\-]*(?:\s+(?:bis|ter|qu[aá]ter|quinquies|sexies|septies|octies|nonies)\b[\w.\-]*)?`;
const NUMBER_LIST = new RegExp(
	String.raw`^${NUMBER}(?:\s*(?:,|\by\b|\be\b)\s*${NUMBER})+$`,
	"i",
);

/** "Artículos 556 y 518" → ["Artículo 556", "Artículo 518"]. */
export function splitArticles(written: string): string[] {
	const text = written
		.trim()
		.replace(/\s+/g, " ")
		.replace(/[.,;]+$/, "");
	const numbered = text.match(/^art(?:[ií]culos?|s?\.|s)?\s*(?=\d)(.+)$/i)?.[1];
	if (!numbered) return text ? [text] : [];
	if (!NUMBER_LIST.test(numbered)) return [`Artículo ${numbered}`];
	return [...numbered.matchAll(new RegExp(NUMBER, "gi"))].map(
		(m) => `Artículo ${m[0].replace(/[.-]+$/, "")}`,
	);
}

export function parseInlineCitations(text: string): InlineCitation[] {
	const found: InlineCitation[] = [];
	for (const match of text.matchAll(BRACKET)) {
		const refs: CitationRef[] = [];
		let normId = "";
		for (const part of match[1]!.split(";")) {
			const [, id, article] = part.trim().match(PART) ?? [];
			if (id) normId = id;
			for (const label of splitArticles(article ?? "")) {
				refs.push({ normId, article: label });
			}
		}
		if (refs.length > 0) {
			found.push({ index: match.index, length: match[0].length, refs });
		}
	}
	return found;
}
