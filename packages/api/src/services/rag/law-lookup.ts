/**
 * Numbered law references shared by the proposal resolver and the analyzer
 * hint resolver. A number alone is ambiguous across communities: a community
 * named in the text selects its law; a known community from the question adds
 * its law without hiding the state law; without either only the state law
 * counts.
 */

import type { Database } from "bun:sqlite";
import { parseNormReference } from "../norm-reference.ts";
import { fold } from "./article-number.ts";
import {
	jurisdictionAliasWordsIn,
	jurisdictionPlaceWords,
	jurisdictionsNamedIn,
	resolveJurisdiction,
} from "./jurisdiction.ts";

const FILLER = new Set(
	"ley leyes organica real decreto legislativo texto refundido nueva redaccion oficial reguladora regula del las los por que para con sobre una".split(
		" ",
	),
);

/** Words around a community's name that say nothing about the law. */
const PLACE_FILLER = new Set(
	"de del la el los las y en al ley comunidad comunitat autonoma autonomica region principado xunta junta generalitat generalidad gobierno".split(
		" ",
	),
);

/** When the number already matches, the name only has to confirm it. */
export const MIN_NUMBERED_OVERLAP = 0.3;

/**
 * The words that name a law, without its rank, number or date: "Real Decreto
 * Legislativo 1/2010, de 2 de julio, por el que se aprueba el texto refundido
 * de la Ley de Sociedades de Capital" → sociedades, capital.
 */
export function nameWords(title: string): Set<string> {
	const name = fold(title)
		.replace(/^.*?\b\d+\/\d{4}\b/, "")
		.replace(/\bde \d+ de [a-z]+(?: de \d{4})?/, "")
		.replace(
			/^.*?\bpor (?:el|la) que se (?:aprueba|publica|promulga|sanciona)n?\b/,
			"",
		)
		// "…, por la que se transponen las Directivas…" follows the name.
		.replace(/(?<=[a-z]), por (?:el|la) (?:que|cual) .*$/, "");
	return new Set(
		(name.match(/[\p{Letter}\p{Number}]+/gu) ?? []).filter(
			(w) => w.length > 2 && !FILLER.has(w),
		),
	);
}

export function overlap(a: Set<string>, b: Set<string>): number {
	const shared = [...a].filter((w) => b.has(w)).length;
	return shared / (a.size + b.size - shared || 1);
}

export const without = (words: Set<string>, drop: Iterable<string>) => {
	const dropped = new Set(drop);
	return new Set([...words].filter((w) => !dropped.has(w)));
};

/**
 * Title without the laws it also amends: "Ley 35/2006, … del Impuesto sobre la
 * Renta de las Personas Físicas y de modificación parcial de…" is the IRPF law.
 */
export const ownTitle = (title: string) =>
	title.replace(/,? y (?:de|por (?:el|la) que se|se) modific.*$/is, "");

/** `text` has no words besides a community's: "de la Xunta de Galicia". */
function onlyPlaceWords(text: string): boolean {
	const place = jurisdictionAliasWordsIn(text);
	return (text.match(/[a-z0-9]+/g) ?? []).every(
		(w) => place.has(w) || PLACE_FILLER.has(w),
	);
}

/** Canonical short_title of a numbered reference, if the name is one. */
export function parseRankedLaw(name: string): { shortTitle: string } | null {
	let ref = parseNormReference(name);
	if (ref?.kind !== "ranked") {
		// "Ley gallega 3/2004", or "3/2004 Galicia" when the hint drops the rank.
		const [, rank, before = "", number, after = ""] =
			fold(name)
				.trim()
				.match(/^(ley(?: organica| foral)?)?(.*?)\b(\d+\/\d{4})\b(.*)$/) ?? [];
		if (!number || jurisdictionsNamedIn(name).length === 0) return null;
		if (!onlyPlaceWords(rank ? before : before + after)) return null;
		ref = parseNormReference(`${rank ?? "ley"} ${number}`);
	}
	return ref?.kind === "ranked" ? { shortTitle: ref.shortTitle } : null;
}

interface NumberedRow {
	id: string;
	title: string;
	source_url: string;
	jurisdiction: string;
}

/** The ELI or bulletin decides; the stored community covers laws without either. */
export function rowJurisdiction(
	row: Pick<NumberedRow, "id" | "source_url" | "jurisdiction">,
): string {
	const resolved = resolveJurisdiction(row.source_url, row.id);
	if (resolved === "es" && row.jurisdiction && row.jurisdiction !== "es") {
		return row.jurisdiction;
	}
	return resolved;
}

/** The bulletins do not write every rank the same way. */
const SHORT_TITLE_VARIANTS: Record<string, readonly string[]> = {
	"Ley Foral": ["Ley foral"],
	"Decreto Legislativo": ["Decreto legislativo", "Decreto-Legislativo"],
	"Decreto-ley": ["Decreto Ley", "Decreto ley", "Decreto-Ley"],
	"Real Decreto-ley": ["Real decreto-ley"],
};

function shortTitleVariants(shortTitle: string): string[] {
	const match = shortTitle.match(/^(.*?)\s+(\d+\/\d{4})$/);
	if (!match) return [shortTitle];
	const [, prefix, number] = match;
	if (!prefix || !number) return [shortTitle];
	const variants = [
		shortTitle,
		...(SHORT_TITLE_VARIANTS[prefix] ?? []).map((alt) => `${alt} ${number}`),
	];
	return [...new Set(variants)];
}

interface NumberedLaw {
	id: string;
	jurisdiction: string;
	score: number;
	/** The text names this community, or the law is the state's or their own. */
	placed: boolean;
}

/**
 * Laws with this short_title that the reference can mean, best first. Any words
 * left besides the number, the date and the community must fit the title.
 * - Community in the text: only its laws, or a state law whose title names it.
 * - No community in the text: the state law, plus that of the person's own
 *   community (`jurisdiction`). Not knowing theirs, another community's law
 *   counts only if the title has every word (`placed: false`).
 */
export function findNumberedLaws(
	db: Database,
	shortTitle: string,
	name: string,
	jurisdiction?: string | null,
): NumberedLaw[] {
	const variants = shortTitleVariants(shortTitle);
	const rows = db
		.query<NumberedRow, string[]>(
			`SELECT id, title, source_url, jurisdiction FROM norms
			 WHERE short_title IN (${variants.map(() => "?").join(",")}) AND status != 'derogada'
			 ORDER BY published_at DESC`,
		)
		.all(...variants);

	const named = jurisdictionsNamedIn(name);
	const extra = without(nameWords(name), [
		...jurisdictionAliasWordsIn(name),
		...(named.length > 0 ? PLACE_FILLER : []),
	]);
	const laws: NumberedLaw[] = [];
	for (const row of rows) {
		const own = rowJurisdiction(row);
		const state = own === "es";
		const words = nameWords(ownTitle(row.title));
		// "Ley 3/2004 morosidad": a few words, all of them in the title.
		const confirmed = [...extra].every((w) => words.has(w));
		const match = confirmed
			? 1
			: overlap(extra, without(words, jurisdictionPlaceWords(own)));
		if (match < MIN_NUMBERED_OVERLAP) continue;

		const placed =
			named.length === 0
				? state || own === jurisdiction
				: named.includes(own) ||
					(state &&
						extra.size > 0 &&
						jurisdictionsNamedIn(row.title).some((j) => named.includes(j)));
		const onlyByName =
			named.length === 0 && !jurisdiction && extra.size > 0 && confirmed;
		if (!placed && !onlyByName) continue;
		laws.push({
			id: row.id,
			jurisdiction: own,
			// On a tie the state law wins; then the most recent one.
			score: match + (state ? 0.1 : 0),
			placed,
		});
	}
	return laws.sort((a, b) => b.score - a.score);
}

/** The one law a numbered reference means; null if two communities tie. */
export function findNumberedLaw(
	db: Database,
	shortTitle: string,
	name: string,
	jurisdiction?: string | null,
): { id: string } | null {
	const [best, ...others] = findNumberedLaws(
		db,
		shortTitle,
		name,
		jurisdiction,
	).filter((law) => law.placed);
	const tied = others.some(
		(law) =>
			law.score === best?.score && law.jurisdiction !== best.jurisdiction,
	);
	return best && !tied ? best : null;
}
