/**
 * Supporting articles, added after the search has chosen its own, so they never
 * displace a chosen one:
 *
 * - the ones the model proposed by name (proposed-articles.ts), and
 * - the neighbours of the best chosen ones. A law splits one rule over
 *   consecutive articles (who is liable, who may sue, time limit), and often
 *   only one of them shares words with the question.
 *
 * Database only: no model call.
 */

import type { Database } from "bun:sqlite";
import {
	type ArticleProposal,
	findProposedArticles,
} from "./proposed-articles.ts";
import { getArticleData, type RetrievedArticle } from "./retrieval.ts";
import { parseSubchunkId } from "./subchunk.ts";

/** How many of the best chosen articles get their neighbours read. */
export const NEIGHBOUR_SEEDS = 5;
/** How many articles before and after each one. */
export const NEIGHBOUR_DISTANCE = 2;
/** Extra evidence budget for neighbours, on top of the chosen articles. */
export const MAX_NEIGHBOUR_TOKENS = 5000;

/**
 * Articles next to the best `chosen` ones, best seed first and nearest first,
 * without repeating any chosen or `present` article and within
 * MAX_NEIGHBOUR_TOKENS.
 */
export function findNeighbourArticles(
	db: Database,
	chosen: RetrievedArticle[],
	present: RetrievedArticle[] = [],
): RetrievedArticle[] {
	const keyOf = (normId: string, blockId: string) =>
		`${normId}:${parseSubchunkId(blockId)?.parentBlockId ?? blockId}`;
	const known = new Set(chosen.map((a) => keyOf(a.normId, a.blockId)));
	const seeds = [...known].slice(0, NEIGHBOUR_SEEDS);
	for (const a of present) known.add(keyOf(a.normId, a.blockId));
	const lawOrder = db.query<{ block_id: string }, [string]>(
		`SELECT block_id FROM blocks
		 WHERE norm_id = ? AND block_type = 'precepto' AND current_text != ''
		 ORDER BY position`,
	);

	const wanted: Array<{ normId: string; blockId: string; score: number }> = [];
	for (const seed of seeds) {
		const split = seed.indexOf(":");
		const normId = seed.slice(0, split);
		const order = lawOrder.all(normId).map((b) => b.block_id);
		const at = order.indexOf(seed.slice(split + 1));
		if (at < 0) continue;
		for (let d = 1; d <= NEIGHBOUR_DISTANCE; d++) {
			for (const blockId of [order[at - d], order[at + d]]) {
				if (!blockId || known.has(`${normId}:${blockId}`)) continue;
				known.add(`${normId}:${blockId}`);
				wanted.push({ normId, blockId, score: 0 });
			}
		}
	}

	const byKey = new Map(
		getArticleData(db, wanted).map((a) => [`${a.normId}:${a.blockId}`, a]),
	);
	const result: RetrievedArticle[] = [];
	let tokens = 0;
	for (const w of wanted) {
		const article = byKey.get(`${w.normId}:${w.blockId}`);
		if (!article) continue;
		const size = Math.ceil(article.text.length / 4);
		if (tokens + size > MAX_NEIGHBOUR_TOKENS) continue;
		tokens += size;
		result.push(article);
	}
	return result;
}

/**
 * `support`: proposed articles first, then neighbours, none already chosen.
 * `key`: every proposed article that exists, chosen or not.
 */
export function findSupportArticles(
	db: Database,
	chosen: RetrievedArticle[],
	proposals: ArticleProposal[],
	jurisdiction?: string | null,
): { support: RetrievedArticle[]; key: RetrievedArticle[] } {
	// A chosen sub-chunk holds one apartado only, so its whole article still
	// counts as missing.
	const whole = new Set(chosen.map((a) => `${a.normId}:${a.blockId}`));
	const key = findProposedArticles(db, proposals, jurisdiction);
	const proposed = key.filter((a) => !whole.has(`${a.normId}:${a.blockId}`));
	return {
		support: [...proposed, ...findNeighbourArticles(db, chosen, proposed)],
		key,
	};
}
