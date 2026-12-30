/**
 * Follows every expected article through the production RAG stages:
 * candidate pool → top 15 after rerank → evidence text → citation in the answer.
 *
 * Runs whatever code is checked out: run it once per commit with a different
 * `--label`. Query analysis and embeddings are cached per question so two
 * labels differ only in the code under test.
 *
 *   ZDR_EVAL_OUT=<dir> ZDR_EVAL_BUDGET_USD=<cap> DATA_DIR=<data> \
 *     bun run.ts --label base [--aux openai/gpt-6-luna] [--no-answer]
 *
 * `--aux` is the model for query analysis and rerank. A model without a ZDR
 * endpoint fails exactly as in production: fallback analysis, no rerank.
 */

import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRetrievalSet } from "../2026-09-23-zdr/queries.ts";
import {
	guard,
	OR_KEY,
	OUT_DIR,
	record,
	spent,
} from "../2026-09-23-zdr/shared.ts";
import { CASES, CONTROL_QUESTIONS } from "./cases.ts";

// biome-ignore lint/suspicious/noExplicitAny: cached JSON payloads
type Any = any;

const arg = (k: string) => {
	const i = process.argv.indexOf(k);
	return i >= 0 ? process.argv[i + 1] : undefined;
};
const LABEL = arg("--label") ?? "base";
const AUX = arg("--aux") ?? "google/gemini-2.5-flash-lite";
/** Reasoning off (DeepSeek) or minimal (Luna), as in the synthesis A/B. */
const AUX_REASONING: Any = AUX.startsWith("deepseek/")
	? { enabled: false }
	: AUX.startsWith("openai/")
		? { effort: "minimal" }
		: undefined;
/**
 * `--neighbours N`: add the articles up to N positions before and after the
 * best `--seeds` candidates, in the same law, to what the reranker sees.
 */
const NEIGHBOURS = Number(arg("--neighbours") ?? 0);
const SEEDS = Number(arg("--seeds") ?? 20);
/** `--after`: read the neighbours of the best selected articles (support-articles.ts). */
const AFTER = process.argv.includes("--after");
/** `--reuse <label>`: take the selection saved by that run instead of searching. */
const REUSE = arg("--reuse");
/** `--set new`: the held-out questions instead of the original ones. */
const NEW_SET = arg("--set") === "new";
const ANSWER = !process.argv.includes("--no-answer");
const DATA_DIR = process.env.DATA_DIR!;
process.env.DB_PATH = join(DATA_DIR, "leyabierta.db");

const { callOpenRouter } = await import("../../../src/services/openrouter.ts");
const { embedQuery, getEmbeddedNormIds, loadInt8VectorsToMemory } =
	await import("../../../src/services/rag/embeddings.ts");
const {
	applyLegalHierarchyBoost,
	EMBEDDING_MODEL_KEY,
	getArticleData,
	runRetrievalCore,
	TOP_K,
} = await import("../../../src/services/rag/retrieval.ts");
const { llmRerank } = await import("../../../src/services/rag/llm-rerank.ts");
const { describeNormScope } = await import(
	"../../../src/services/rag/analyzer.ts"
);
const { resolveJurisdiction } = await import(
	"../../../src/services/rag/jurisdiction.ts"
);
const {
	buildEvidence,
	buildStructuredEvidence,
	INLINE_CITE_PATTERN,
	SYNTHESIS_MODEL,
	synthesizeAnswer,
} = await import("../../../src/services/rag/synthesis.ts");
const { findNeighbourArticles } = await import(
	"../../../src/services/rag/support-articles.ts"
);
const { shutdownVectorPool } = await import(
	"../../../src/services/rag/vector-pool.ts"
);

const CACHE = join(OUT_DIR, "query-cache.json");
const cache: Record<string, Any> = existsSync(CACHE)
	? JSON.parse(readFileSync(CACHE, "utf8"))
	: {};

const db = new Database(process.env.DB_PATH, { readonly: true });
const meta = (await Bun.file(join(DATA_DIR, "vectors.meta.jsonl")).text())
	.split("\n")
	.filter(Boolean)
	.map((l) => JSON.parse(l))
	.map((o) => ({ normId: o.n as string, blockId: o.b as string }));
const vectors = REUSE
	? null
	: await loadInt8VectorsToMemory(
			join(DATA_DIR, "vectors-int8.bin"),
			join(DATA_DIR, "vectors-int8.norms.bin"),
		);
const vectorIndex = vectors ? { meta, vectors, dims: vectors.dim } : null;
const embeddedNormIds = getEmbeddedNormIds(db, EMBEDDING_MODEL_KEY);

const controls = (await loadRetrievalSet())
	.filter((q) => CONTROL_QUESTIONS.includes(q.question))
	.map((q) => ({ id: q.id, question: q.question, norms: q.gold }));
const newCases = NEW_SET
	? (await import("./cases-nuevos.ts" as string)).NEW_CASES
	: [];
const saved: Any[] = REUSE
	? JSON.parse(readFileSync(join(OUT_DIR, `run-${REUSE}.json`), "utf8"))
	: [];
const work: Array<{
	id: string;
	question: string;
	articles: string[];
	norms: string[];
}> = NEW_SET
	? newCases.map((c: Any) => ({ ...c, norms: [] }))
	: [
			...CASES.map((c) => ({ ...c, norms: [] as string[] })),
			...controls.map((c) => ({ ...c, articles: [] as string[] })),
		];

const parentKey = (key: string) => key.replace(/__\d+$/, "");
const lawOrder = db.query<{ block_id: string }, [string]>(
	"SELECT block_id FROM blocks WHERE norm_id = ? AND block_type = 'precepto' AND current_text != '' ORDER BY position",
);
function neighbourKeys(keys: string[], seeds: number, distance: number) {
	const known = new Set(keys.map(parentKey));
	const added: Array<{ normId: string; blockId: string; score: number }> = [];
	for (const key of [...known].slice(0, seeds)) {
		const [normId, blockId] = key.split(":") as [string, string];
		const order = lawOrder.all(normId).map((b) => b.block_id);
		const at = order.indexOf(blockId);
		if (at < 0) continue;
		for (const b of order.slice(
			Math.max(0, at - distance),
			at + distance + 1,
		)) {
			if (known.has(`${normId}:${b}`)) continue;
			known.add(`${normId}:${b}`);
			added.push({ normId, blockId: b, score: 0 });
		}
	}
	return added;
}
const rows: Any[] = [];
type Top = ReturnType<typeof getArticleData>;
const keyOf = (a: { normId: string; blockId: string }) =>
	`${a.normId}:${a.blockId}`;
/** Search and selection: the pool, the rerank and the final top articles. */
async function select(q: (typeof work)[number]) {
	const hit = cache[q.question] ?? {};
	cache[q.question] = hit;
	const r = await runRetrievalCore({
		db,
		apiKey: OR_KEY,
		question: q.question,
		embeddedNormIds,
		vectorIndex,
		embedQueryFn: async (key, modelKey, text) => {
			if (!hit.embedding) {
				const e = await embedQuery(key, modelKey, text);
				record("embed", modelKey, e.cost);
				hit.embedding = Array.from(e.embedding);
			}
			return {
				embedding: new Float32Array(hit.embedding),
				cost: 0,
				tokens: 0,
			};
		},
		analyzerOverrides: {
			llmFn: (async (_k: string, opts: Any) => {
				if (!hit[`analysis:${AUX}`]) {
					const a = await callOpenRouter<Any>(OR_KEY, {
						...opts,
						model: AUX,
						reasoning: AUX_REASONING,
					});
					record("analyzer", AUX, a.cost);
					hit[`analysis:${AUX}`] = a.data;
				}
				return {
					data: hit[`analysis:${AUX}`],
					cost: 0,
					tokensIn: 0,
					tokensOut: 0,
				};
			}) as Any,
		},
	});
	if (r.type === "early") return { early: r.reason };
	const found = r.allFusedArticles;
	const added =
		NEIGHBOURS > 0
			? neighbourKeys(
					found.map((a) => `${a.normId}:${a.blockId}`),
					SEEDS,
					NEIGHBOURS,
				)
			: [];
	const pool = [...found, ...getArticleData(db, added)];
	const ranked = await llmRerank(
		OR_KEY,
		q.question,
		pool.map((a) => ({
			key: keyOf(a),
			title: `${a.blockTitle} — ${describeNormScope(a.rank, resolveJurisdiction(a.sourceUrl, a.normId))}: ${a.normTitle}`,
			text: a.text,
		})),
		TOP_K,
		{
			model: AUX,
			extraBody: AUX_REASONING ? { reasoning: AUX_REASONING } : undefined,
		},
	);
	record("rerank", AUX, ranked.cost, { backend: ranked.backend });
	const byKey = new Map(pool.map((a) => [keyOf(a), a]));
	const reranked = ranked.results.map((x) => byKey.get(x.key)!);
	return {
		pool,
		reranked,
		top: applyLegalHierarchyBoost(reranked, pool, db),
		temporal: r.useTemporal,
		backend: ranked.backend,
		addedNeighbours: added.length,
	};
}
/** The selection a previous run saved. Pool and rerank stages are not rebuilt. */
function reuse(q: (typeof work)[number]) {
	const row = saved.find((s) => s.id === q.id);
	const byKey = new Map(
		getArticleData(
			db,
			row.topKeys.map((k: string) => {
				const at = k.indexOf(":");
				return { normId: k.slice(0, at), blockId: k.slice(at + 1), score: 0 };
			}),
		).map((a) => [keyOf(a), a]),
	);
	const top = row.topKeys.map((k: string) => byKey.get(k)!) as Top;
	return {
		pool: top,
		reranked: top,
		top,
		temporal: row.temporal as boolean,
		backend: "reused",
		addedNeighbours: 0,
	};
}
async function runOne(q: (typeof work)[number]) {
	guard(0.02);
	const started = performance.now();
	const s0 = REUSE ? reuse(q) : await select(q);
	if ("early" in s0) {
		rows.push({ ...q, early: s0.early });
		return;
	}
	const { pool, reranked, top } = s0;
	const base = buildEvidence({
		db,
		articles: top,
		useTemporal: s0.temporal,
		streaming: false,
	});
	const neighbours = AFTER ? findNeighbourArticles(db, top) : [];
	const { systemPrompt } = base;
	const evidenceText =
		neighbours.length > 0
			? `${base.evidenceText}--- ARTÍCULOS CONTIGUOS A LOS ANTERIORES (contexto: úsalos solo si responden a la pregunta) ---\n\n${buildStructuredEvidence(neighbours).replace(/^>>> ARTÍCULO PRINCIPAL.*\n/, "")}`
			: base.evidenceText;
	const inEvidence = [...top, ...neighbours].filter((a) =>
		evidenceText.includes(`[${a.normId}, ${a.blockTitle}]`),
	);
	let answer: Any = null;
	if (ANSWER) {
		guard();
		const s = await synthesizeAnswer({
			apiKey: OR_KEY,
			question: q.question,
			evidenceText,
			systemPrompt,
			llmFn: callOpenRouter as Any,
		});
		record("synthesis", SYNTHESIS_MODEL, s.cost);
		answer = {
			text: s.answer,
			declined: s.declined,
			cites: [...s.answer.matchAll(INLINE_CITE_PATTERN)].map(
				(m) => `${m[1]}, ${m[2]}`,
			),
		};
	}
	const stage = (list: Array<{ normId: string; blockId: string }>) => {
		const keys = new Set(list.map((a) => parentKey(keyOf(a))));
		return q.articles.length > 0
			? q.articles.filter((g) => keys.has(g))
			: q.norms.filter((n) => list.some((a) => a.normId === n));
	};
	rows.push({
		...q,
		temporal: s0.temporal,
		backend: s0.backend,
		pool: stage(pool),
		rerank: stage(reranked),
		top: stage(top),
		evidence: stage(inEvidence),
		addedNeighbours: s0.addedNeighbours + neighbours.length,
		counts: [pool.length, top.length, inEvidence.length],
		evidenceChars: evidenceText.length,
		topKeys: top.map(keyOf),
		dropped: top.filter((a) => !inEvidence.includes(a)).map(keyOf),
		ms: Math.round(performance.now() - started),
		answer,
	});
}
// Three at a time: enough to finish in about a minute, light on the machine.
const queue = [...work];
await Promise.all(
	Array.from({ length: 3 }, async () => {
		for (let q = queue.shift(); q; q = queue.shift()) await runOne(q);
	}),
);
rows.sort((a, b) => a.id.localeCompare(b.id));
await Bun.write(CACHE, JSON.stringify(cache));
await Bun.write(
	join(OUT_DIR, `run-${LABEL}.json`),
	JSON.stringify(rows, null, 1),
);

const total = (r: Any) => r.articles.length || r.norms.length;
console.log(
	"\ncase | expected | pool | rerank | top15 | evidence | articles in evidence/top15 | temporal",
);
for (const r of rows)
	console.log(
		r.early
			? `${r.id} | early ${r.early}`
			: `${r.id} | ${total(r)} | ${r.pool.length} | ${r.rerank.length} | ${r.top.length} | ${r.evidence.length} | ${r.counts[2]}/${r.counts[1]} | ${r.temporal ? "yes" : ""}${r.backend.match(/failed|no-key/) ? ` ${r.backend}` : ""}`,
	);
const sum = (k: string, set: Any[]) =>
	set.reduce((n, r) => n + (r[k]?.length ?? 0), 0);
const cases = rows.filter((r) => r.articles.length > 0);
console.log(
	`CASES articles: ${["pool", "rerank", "top", "evidence"].map((k) => `${k} ${sum(k, cases)}`).join(", ")} of ${cases.reduce((n, r) => n + r.articles.length, 0)}; complete cases ${cases.filter((r) => r.evidence?.length === r.articles.length).length}/${cases.length}`,
);
console.log(`spent $${spent().toFixed(4)}`);
shutdownVectorPool();
db.close();
process.exit(0);
