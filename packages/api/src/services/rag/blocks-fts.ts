/**
 * Article-level FTS5 for BM25 scoring.
 *
 * Creates a blocks_fts virtual table that indexes individual articles (blocks),
 * enabling article-level BM25 ranking for hybrid search with RRF fusion.
 *
 * The existing norms_fts indexes at norm level — fine for law search,
 * but for RAG we need article-level granularity to fuse with vector search.
 */

import type { Database } from "bun:sqlite";

const CREATE_TABLE = `
CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(
  norm_id UNINDEXED,
  block_id UNINDEXED,
  title,
  norm_title,
  content,
  tokenize='unicode61 remove_diacritics 2'
)`;

const POPULATE = `
INSERT INTO blocks_fts (norm_id, block_id, title, norm_title, content)
SELECT b.norm_id, b.block_id, b.title, n.title, b.current_text
FROM blocks b
JOIN norms n ON n.id = b.norm_id
WHERE b.block_type = 'precepto'
  AND b.current_text != ''`;

/**
 * Ensure blocks_fts exists and is populated. Idempotent — skips if already built.
 */
export function ensureBlocksFts(db: Database): void {
	// Check if the table already has data with the current schema
	try {
		// One row is enough: counting them reads every article's text, which
		// kept the API down for minutes when the disk cache was cold.
		const hasRows = db.query("SELECT 1 FROM blocks_fts LIMIT 1").get();
		if (hasRows) {
			// Verify schema has norm_title column (added in v2)
			try {
				db.query("SELECT norm_title FROM blocks_fts LIMIT 0").get();
				return; // schema is current, data exists
			} catch {
				// Old schema without norm_title — rebuild
				console.log(
					"  blocks_fts schema outdated (missing norm_title), rebuilding...",
				);
				db.exec("DROP TABLE IF EXISTS blocks_fts");
			}
		}
	} catch {
		// table doesn't exist yet
	}

	console.log("  Building blocks_fts (article-level BM25 index)...");
	db.exec(CREATE_TABLE);
	db.exec(POPULATE);

	const count = db
		.query<{ cnt: number }, []>("SELECT count(*) as cnt FROM blocks_fts")
		.get();
	console.log(`  blocks_fts ready: ${count?.cnt ?? 0} articles indexed`);
	// Index just rebuilt — any docfreq numbers cached from the old index
	// are now stale.
	resetBlocksFtsCaches();
}

/**
 * Vocab table for blocks_fts — exposes term/doc/cnt rows so we can ask
 * "how many docs contain token T?" without scanning. Used by the OR
 * fallback to drop high-frequency tokens. FTS5 builtin, cheap to create.
 */
const CREATE_VOCAB = `
CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts_vocab USING fts5vocab(blocks_fts, 'row')`;

export function ensureBlocksFtsVocab(db: Database): void {
	try {
		db.exec(CREATE_VOCAB);
	} catch (err) {
		console.warn(
			`[bm25] failed to create blocks_fts_vocab: ${(err as Error).message}`,
		);
	}
}

export interface BM25ArticleResult {
	normId: string;
	blockId: string;
	/** BM25 rank (1-based, lower is better) */
	rank: number;
}

/**
 * Threshold below which an AND-matched query is considered too sparse and
 * we re-run as OR. Tuned empirically: with K=20 the eval gold set keeps
 * R@1 ≥ baseline while killing the OR-explosion on generic-token queries
 * ("días tengo caso") where OR alone took 49s in prod.
 */
const AND_FALLBACK_THRESHOLD = 20;

/**
 * Tokens whose document frequency exceeds this fraction of the corpus
 * are dropped from the OR fallback. Generic Spanish words ("dura",
 * "tengo", "casa") hit a sizeable share of articles and dominate the
 * postings traversal without contributing useful signal — every doc
 * matches them. With a 484k corpus and threshold 0.3, we cut tokens
 * present in >145k articles. Empirically reduces "paternidad" /
 * "despido" tail latencies from ~50s to ~5s.
 */
const OR_DOCFREQ_PRUNE_RATIO = 0.3;

/**
 * Lookup table populated lazily on first query. Maps a quoted token to
 * its document frequency in blocks_fts. We cache because vocab lookups
 * cost ~ms each and queries reuse a small vocabulary.
 */
const docfreqCache = new Map<string, number>();
let totalDocsCache: number | null = null;

/**
 * Drop the cached docfreq entries — call after the FTS index is rebuilt
 * (schema migration, batch reingest) so the next query re-reads from the
 * fresh vocab table. Safe to call eagerly; cost is constant.
 */
export function resetBlocksFtsCaches(): void {
	docfreqCache.clear();
	totalDocsCache = null;
}

function getTotalDocs(db: Database): number {
	if (totalDocsCache !== null) return totalDocsCache;
	try {
		// FTS5's own one-small-row-per-article table: counting blocks_fts itself
		// reads every article's text, which takes seconds after a restart.
		const row = db
			.query<{ cnt: number }, []>(
				"SELECT count(*) as cnt FROM blocks_fts_docsize",
			)
			.get();
		totalDocsCache = row?.cnt ?? 0;
	} catch {
		totalDocsCache = 0;
	}
	return totalDocsCache;
}

function getDocfreq(db: Database, quotedToken: string): number {
	const cached = docfreqCache.get(quotedToken);
	if (cached !== undefined) return cached;
	// quotedToken is `"foo"` — strip quotes for vocab lookup
	const term = quotedToken.replace(/^"|"$/g, "").toLowerCase();
	try {
		const row = db
			.query<{ doc: number }, [string]>(
				"SELECT doc FROM blocks_fts_vocab WHERE term = ?",
			)
			.get(term);
		const docs = row?.doc ?? 0;
		docfreqCache.set(quotedToken, docs);
		return docs;
	} catch {
		// vocab table not built yet — treat as unknown (don't prune)
		return 0;
	}
}

/**
 * Drop tokens whose document frequency is above OR_DOCFREQ_PRUNE_RATIO of
 * the corpus. If pruning would leave no tokens, we keep the original list
 * (recall trumps speed in that edge case). FTS5 vocab lookup is cached.
 */
function pruneCommonTokens(db: Database, tokens: string[]): string[] {
	if (tokens.length <= 1) return tokens;
	const total = getTotalDocs(db);
	if (total <= 0) return tokens;
	const cutoff = total * OR_DOCFREQ_PRUNE_RATIO;
	const kept = tokens.filter((t) => getDocfreq(db, t) < cutoff);
	return kept.length === 0 ? tokens : kept;
}

/** Articles matching one FTS5 expression, best first; rows are read on demand. */
interface Bm25Ranking {
	ids: number[];
	rows: Array<{ norm_id: string; block_id: string } | null>;
}

/**
 * Rankings by match expression. Scoring the matches is the slow part and does
 * not depend on the law filter, so searches that share a cache score each
 * expression once. Keep one per question: it must not outlive index changes.
 */
export type Bm25RankingCache = Map<string, Bm25Ranking>;

/**
 * Search articles using BM25 via FTS5.
 *
 * Adaptive AND/OR: when a query has 2+ tokens we first run a strict AND
 * match (every token must appear). If that returns ≥ AND_FALLBACK_THRESHOLD
 * results we keep them — AND is dramatically cheaper for high-frequency
 * tokens because FTS5 can intersect short postings lists early. If it
 * returns less, we fall back to OR so that recall is preserved on
 * questions phrased with rare or domain-specific words.
 *
 * The decision is made by the cardinality of the result set, not by
 * a hardcoded stop-word list — so it adapts to the corpus.
 *
 * @param db - SQLite database
 * @param query - Search query (plain text, will be tokenized)
 * @param topK - Max results
 * @param normFilter - Optional: restrict to these norm IDs
 * @param rankings - Optional: rankings shared with other searches
 */
export function bm25ArticleSearch(
	db: Database,
	query: string,
	topK: number = 50,
	normFilter?: string[],
	rankings: Bm25RankingCache = new Map(),
): BM25ArticleResult[] {
	// Sanitize query for FTS5: remove punctuation, wrap tokens in quotes.
	const tokens = query
		.replace(/[¿?¡!"'()[\]{},.:;]/g, "")
		.split(/\s+/)
		.filter((t) => t.length > 2)
		.slice(0, 12)
		.map((t) => `"${t}"`);

	if (tokens.length === 0) return [];

	const allowedNorms = normFilter?.length ? new Set(normFilter) : null;
	const limit = Math.floor(topK);

	const runMatch = (matchExpr: string): BM25ArticleResult[] => {
		try {
			// Rank row numbers only, then read norm_id/block_id while walking
			// down the ranking. Filtering on norm_id inside the query makes
			// SQLite load the stored row of every match (tens of thousands of
			// random reads for common words), which took seconds per query.
			let ranking = rankings.get(matchExpr);
			if (!ranking) {
				const ids = db
					.query<{ id: number }, [string]>(
						`SELECT rowid AS id
           FROM blocks_fts
           WHERE blocks_fts MATCH ?
           ORDER BY bm25(blocks_fts, 0, 0, 5.0, 8.0, 1.0)`,
					)
					.values(matchExpr)
					.map((r) => r[0] as number);
				ranking = { ids, rows: [] };
				rankings.set(matchExpr, ranking);
			}
			const rowById = db.query<{ norm_id: string; block_id: string }, [number]>(
				"SELECT norm_id, block_id FROM blocks_fts WHERE rowid = ?",
			);

			const results: BM25ArticleResult[] = [];
			if (limit <= 0) return results;
			for (let i = 0; i < ranking.ids.length; i++) {
				let row = ranking.rows[i];
				if (row === undefined) {
					row = rowById.get(ranking.ids[i]!) ?? null;
					ranking.rows[i] = row;
				}
				if (!row || (allowedNorms && !allowedNorms.has(row.norm_id))) continue;
				results.push({
					normId: row.norm_id,
					blockId: row.block_id,
					rank: results.length + 1,
				});
				if (results.length >= limit) break;
			}
			return results;
		} catch (err) {
			// FTS5 parse errors, schema mismatches and lock contention all
			// surface here. Returning [] is the right behaviour (the AND
			// path triggers OR fallback by length<threshold; the OR path
			// just yields zero candidates and the rest of the RRF systems
			// carry the load), but a silent swallow makes prod failures
			// invisible. Log so diagnostics show up in container logs and
			// Opik traces without breaking retrieval.
			console.warn(`[bm25] FTS5 query failed: ${(err as Error).message}`);
			return [];
		}
	};

	// Single-token: AND ≡ OR, just run it once.
	if (tokens.length === 1) return runMatch(tokens[0]!);

	// Multi-token: try AND first, fall back to OR if too sparse.
	const andResults = runMatch(tokens.join(" AND "));
	if (andResults.length >= AND_FALLBACK_THRESHOLD) return andResults;

	// OR fallback — prune tokens that hit a large share of the corpus to
	// keep the postings traversal bounded. Without this, common Spanish
	// words ("dura", "tengo", "días") dominate the BM25 main on prod and
	// produce 50s+ outliers; with it, the worst-case OR matches a much
	// smaller candidate set.
	const orTokens = pruneCommonTokens(db, tokens);
	return runMatch(orTokens.join(" OR "));
}

/**
 * Search articles using BM25 with LLM-expanded keywords.
 * Runs two queries (original + expanded) and deduplicates, preserving best rank.
 */
export function bm25HybridSearch(
	db: Database,
	originalQuery: string,
	expandedKeywords: string[],
	topK: number = 50,
	normFilter?: string[],
	rankings: Bm25RankingCache = new Map(),
): BM25ArticleResult[] {
	const results1 = bm25ArticleSearch(
		db,
		originalQuery,
		topK,
		normFilter,
		rankings,
	);
	const expandedQuery = expandedKeywords.join(" ");
	const results2 = expandedQuery
		? bm25ArticleSearch(db, expandedQuery, topK, normFilter, rankings)
		: [];

	// Merge keeping best rank per article
	const seen = new Map<string, BM25ArticleResult>();
	for (const r of [...results1, ...results2]) {
		const key = `${r.normId}:${r.blockId}`;
		const existing = seen.get(key);
		if (!existing || r.rank < existing.rank) {
			seen.set(key, r);
		}
	}

	// Re-rank by original rank
	const merged = [...seen.values()];
	merged.sort((a, b) => a.rank - b.rank);
	return merged.slice(0, topK).map((r, i) => ({ ...r, rank: i + 1 }));
}
