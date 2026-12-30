/**
 * Proposed articles: the model names the laws and articles that probably decide
 * the question, and each one is looked up in the database. Search finds
 * articles that share words with the question; this finds the ones a lawyer
 * would think of. A made-up article is not in the database, so it is dropped:
 * only the BOE's text ever reaches the answer.
 *
 * It runs next to the query analysis and may fail without consequences.
 */

import type { Database } from "bun:sqlite";
import { recordAiError, recordAiSuccess } from "../ai-health.ts";
import { parseNormReference } from "../norm-reference.ts";
import { callOpenRouter, OpenRouterError } from "../openrouter.ts";
import { effectiveRank } from "./analyzer.ts";
import { articleKey, fold, refersTo } from "./article-number.ts";
import { OPENROUTER_LLM_MODEL } from "./backends.ts";
import {
	jurisdictionAliasWordsIn,
	jurisdictionPlaceWords,
	jurisdictionsNamedIn,
	resolveJurisdiction,
} from "./jurisdiction.ts";
import {
	findNumberedLaw,
	nameWords,
	overlap,
	ownTitle,
	parseRankedLaw,
	without,
} from "./law-lookup.ts";
import { getArticleData, type RetrievedArticle } from "./retrieval.ts";

export const MAX_PROPOSALS = 8;
const TIMEOUT_MS = 10_000;
/** How long the answer waits for a slow call once the search has finished. */
export const PROPOSALS_GRACE_MS = 3_000;
/** Share of the words two law names must have in common to be the same law. */
const MIN_NAME_OVERLAP = 0.6;

export interface ArticleProposal {
	law: string;
	article: string;
}

export interface ProposalResult {
	proposals: ArticleProposal[];
	cost: number;
	tokensIn: number;
	tokensOut: number;
}

export const NO_PROPOSALS: ProposalResult = {
	proposals: [],
	cost: 0,
	tokensIn: 0,
	tokensOut: 0,
};

const PROMPT = `Eres jurista en España. Dada la pregunta de un ciudadano, di qué artículos de leyes españolas vigentes contienen la regla que la decide. Cubre todas las partes de la pregunta: requisitos, plazos, excepciones y consecuencias.
Llama a la herramienta con el nombre oficial de cada ley y el número del artículo.
Máximo ${MAX_PROPOSALS}, el más decisivo primero. Se comprobarán contra el BOE, así que propón también los probables. Si la pregunta no trata de legislación, no propongas ninguno.`;

/** Never throws: without proposals the answer relies on the search alone. */
export async function proposeArticles(
	apiKey: string,
	question: string,
): Promise<ProposalResult> {
	if (!apiKey) return NO_PROPOSALS;
	try {
		const { data, cost, tokensIn, tokensOut } = await callOpenRouter<{
			articulos?: Array<{ ley?: unknown; articulo?: unknown }>;
		}>(apiKey, {
			model: OPENROUTER_LLM_MODEL,
			messages: [
				{ role: "system", content: PROMPT },
				{ role: "user", content: question },
			],
			temperature: 0,
			maxTokens: 600,
			reasoning: { effort: "low" },
			timeoutMs: TIMEOUT_MS,
			maxRetries: 0,
			asTool: true,
			jsonSchema: {
				name: "proponer",
				schema: {
					type: "object",
					additionalProperties: false,
					required: ["articulos"],
					properties: {
						articulos: {
							type: "array",
							items: {
								type: "object",
								additionalProperties: false,
								required: ["ley", "articulo"],
								properties: {
									ley: { type: "string" },
									articulo: { type: "string" },
								},
							},
						},
					},
				},
			},
		});
		recordAiSuccess("proposals");
		const list = Array.isArray(data.articulos) ? data.articulos : [];
		return {
			proposals: list
				.slice(0, MAX_PROPOSALS)
				.map((a) => ({ law: String(a.ley), article: String(a.articulo) })),
			cost,
			tokensIn,
			tokensOut,
		};
	} catch (err) {
		// The code only: the message may quote the reply.
		const code = err instanceof OpenRouterError ? err.code : "unknown";
		console.warn(`[rag] article proposals unavailable (${code})`);
		recordAiError("proposals", code, OPENROUTER_LLM_MODEL);
		return NO_PROPOSALS;
	}
}

const LAW_RANKS = new Set([
	"constitucion",
	"ley_organica",
	"ley",
	"real_decreto_ley",
	"real_decreto_legislativo",
]);

interface NormRow {
	id: string;
	title: string;
	rank: string;
	source_url: string;
}

interface NamedNorm {
	id: string;
	words: Set<string>;
	isLaw: boolean;
	jurisdiction: string;
}

const toNamedNorm = (row: NormRow): NamedNorm => ({
	id: row.id,
	words: nameWords(ownTitle(row.title)),
	isLaw: LAW_RANKS.has(effectiveRank(row.id, row.rank)),
	jurisdiction: resolveJurisdiction(row.source_url, row.id),
});

/** Reading every title takes a while and a question may need it 8 times. */
const NAMED_NORMS_TTL_MS = 10 * 60_000;
const namedNorms = new WeakMap<Database, { at: number; list: NamedNorm[] }>();

function allNamedNorms(db: Database): NamedNorm[] {
	const cached = namedNorms.get(db);
	if (cached && Date.now() - cached.at < NAMED_NORMS_TTL_MS) return cached.list;
	const list = db
		.query<NormRow, []>(
			`SELECT id, title, rank, source_url FROM norms
			 WHERE status != 'derogada'
			 ORDER BY published_at DESC`,
		)
		.all()
		// A law that only amends others is never the one people name.
		.filter((row) => !/modific/i.test(ownTitle(row.title)))
		.map(toNamedNorm);
	namedNorms.set(db, { at: Date.now(), list });
	return list;
}

/**
 * Id of the law in force that `name` refers to, or null if none is close. A
 * law of a community only counts if it is the person's own (`jurisdiction`) or
 * `name` says which community it is.
 */
export function resolveLawName(
	db: Database,
	name: string,
	jurisdiction?: string | null,
): string | null {
	const ref = parseNormReference(name);
	if (ref?.kind === "id" || ref?.kind === "alias") return ref.id;

	const numbered = parseRankedLaw(name);
	if (numbered) {
		return (
			findNumberedLaw(db, numbered.shortTitle, name, jurisdiction)?.id ?? null
		);
	}

	const rows = allNamedNorms(db);
	const wanted = nameWords(name);
	// "Ley del Registro Civil" is not the instruction about the Registro Civil.
	const lawsOnly = !/^(?:reglamento|real decreto)\b/.test(fold(name));
	const namedJurisdictions = new Set(jurisdictionsNamedIn(name));
	const namedPlaces = [...jurisdictionAliasWordsIn(name)].filter((w) =>
		wanted.has(w),
	);
	let best: { id: string; score: number } | null = null;
	for (const row of rows) {
		if (lawsOnly && !row.isLaw) continue;
		const state = row.jurisdiction === "es";
		if (namedJurisdictions.size > 0) {
			if (state) {
				if (namedPlaces.some((w) => !row.words.has(w))) continue;
			} else if (!namedJurisdictions.has(row.jurisdiction)) {
				continue;
			}
		} else if (!state && row.jurisdiction !== jurisdiction) {
			continue;
		}
		const place = state ? [] : [...jurisdictionPlaceWords(row.jurisdiction)];
		const wantedForMatch = state ? wanted : without(wanted, place);
		const rowWords = state ? row.words : without(row.words, place);
		const match =
			wantedForMatch.size === 0 ? 0 : overlap(wantedForMatch, rowWords);
		if (match < MIN_NAME_OVERLAP) continue;
		// On a tie the state law wins; then the most recent one.
		const score = match + (state ? 0.1 : 0);
		if (!best || score > best.score) best = { id: row.id, score };
	}
	return best?.id ?? null;
}

/** The proposed articles that exist, in the order proposed. */
export function findProposedArticles(
	db: Database,
	proposals: ArticleProposal[],
	jurisdiction?: string | null,
): RetrievedArticle[] {
	const laws = new Map<string, string | null>();
	const found = new Map<string, { normId: string; blockId: string }>();
	for (const { law, article } of proposals) {
		if (!laws.has(law)) laws.set(law, resolveLawName(db, law, jurisdiction));
		const normId = laws.get(law);
		const key = articleKey(article);
		if (!normId || !key) continue;
		const blocks = db
			.query<{ block_id: string; title: string }, [string]>(
				`SELECT block_id, title FROM blocks
				 WHERE norm_id = ? AND block_type = 'precepto' AND current_text != ''
				 ORDER BY position`,
			)
			.all(normId);
		const block =
			blocks.find((b) => articleKey(b.title) === key) ??
			blocks.find((b) => refersTo(article, b.title));
		if (block)
			found.set(`${normId}:${block.block_id}`, {
				normId,
				blockId: block.block_id,
			});
	}
	return getArticleData(
		db,
		[...found.values()].map((a) => ({ ...a, score: 0 })),
	);
}
