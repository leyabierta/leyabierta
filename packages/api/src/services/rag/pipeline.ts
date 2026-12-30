/**
 * RAG Pipeline — orchestrator.
 *
 * Sprint 3 split: this file is now the thin orchestration layer over
 *   - `analyzer.ts`      query intent + helpers
 *   - `bm25-dispatch.ts` 5-stage BM25 fan-out
 *   - `retrieval.ts`     `runRetrievalCore` (vector || BM25, fuse, rerank)
 *   - `proposed-articles.ts` articles the model names, checked in the DB
 *   - `support-articles.ts`  those plus the neighbours of the best ones
 *   - `synthesis.ts`     prompts, evidence builder, JSON + streaming synth,
 *                        citation verification, citizen-summary backfill
 *
 * Both `ask()` (non-streaming) and `askStream()` (SSE) call the same
 * `runRetrievalCore` so retrieval quality is observably identical between
 * the two paths. See research/eval-gate.ts for the post-rerank R@K probe.
 */

import type { Database } from "bun:sqlite";
import { parseInlineCitations } from "../../../../shared/src/inline-citations.ts";
import { CitizenSummaryService } from "../citizen-summary.ts";
import { errorForLog } from "../openrouter.ts";
import type { DeclineReason } from "./answer-stream.ts";
import {
	bm25HybridSearch,
	ensureBlocksFts,
	ensureBlocksFtsVocab,
} from "./blocks-fts.ts";
import { getEmbeddedNormIds, getEmbeddingCount } from "./embeddings.ts";
import { type PreviousTurn, understandFollowUp } from "./follow-up.ts";
import { JURISDICTION_NAMES } from "./jurisdiction.ts";
import {
	NO_PROPOSALS,
	PROPOSALS_GRACE_MS,
	proposeArticles,
} from "./proposed-articles.ts";
import {
	EMBEDDING_MODEL_KEY,
	LOW_CONFIDENCE_THRESHOLD,
	type ProgressEventPayload,
	type RetrievedArticle,
	runRetrievalCore,
	TOP_K,
} from "./retrieval.ts";
import { simplifyAnswer } from "./simplify.ts";
import { findSupportArticles } from "./support-articles.ts";
import {
	buildEvidence,
	type Citation,
	generateDeclinedSuggestions,
	generateMissingSummaries,
	generatePostSynthExtras,
	SYNTHESIS_MODEL,
	synthesizeAnswer,
	synthesizeStream,
	verifyCitations,
} from "./synthesis.ts";
import { type RagTrace, startTrace } from "./tracing.ts";
import { getDeltaNormIds, refreshVectorDelta } from "./vector-delta.ts";
import { getSharedVectorIndex } from "./vector-index-singleton.ts";

export { normalizePeriodicTitle } from "./analyzer.ts";
// Re-exports kept for backwards compatibility with existing tests + external
// imports. Tests import { articleTypePenalty, normalizePeriodicTitle } from
// this module; keep that surface stable.
export { articleTypePenalty } from "./retrieval.ts";
export type { Citation } from "./synthesis.ts";

// Suppress unused-import warning: bm25HybridSearch is imported only so the
// module is type-checked from this entry point and any failure surfaces
// here rather than deep in retrieval.ts.
void bm25HybridSearch;

// ── Public types ──

export interface AskRequest {
	question: string;
	jurisdiction?: string;
	/** The turn before, when the question continues a conversation. */
	previous?: PreviousTurn;
}

export interface AskResponse {
	answer: string;
	citations: Citation[];
	declined: boolean;
	/** Why, when the search or the streamed answer says it. */
	declineReason?: DeclineReason;
	tldr?: string;
	nextQuestions?: string[];
	suggestedQuestions?: string[];
	/** The complete question that was answered, if the typed one relied on `previous`. */
	interpretedQuestion?: string;
	meta: {
		articlesRetrieved: number;
		temporalEnriched: boolean;
		latencyMs: number;
		model: string;
	};
}

// ── Decline canned responses ──

const DECLINE_ANSWER: Record<DeclineReason, string> = {
	not_legal:
		"Tu pregunta no trata de las leyes de España. Ley Abierta solo responde preguntas sobre leyes y derechos en España.",
	not_found:
		"He buscado en las leyes estatales y autonómicas y ningún artículo responde a tu pregunta.",
};

// ── Pipeline ──

export class RagPipeline {
	private embeddedNormIds: string[] | null = null;
	private embeddedNormIdsWithDelta: {
		deltaSize: number;
		ids: string[];
	} | null = null;

	private citizenSummaries: CitizenSummaryService;
	private insertAskLogStmt: ReturnType<Database["prepare"]>;

	constructor(
		private db: Database,
		private apiKey: string,
		private dataDir: string = "./data",
		// The API server passes its own instance so the lazy route and the RAG
		// fill share in-flight dedupe and the "already attempted" memory.
		citizenSummaries?: CitizenSummaryService,
	) {
		// Initialize article-level BM25 index for hybrid search
		ensureBlocksFts(this.db);
		// Vocab table powers the OR-fallback token pruning in bm25ArticleSearch.
		// Main thread owns the schema; workers only SELECT.
		ensureBlocksFtsVocab(this.db);

		this.citizenSummaries =
			citizenSummaries ?? new CitizenSummaryService(this.db);

		// ask_log table is defined in schema.ts — ensure it exists for standalone API usage
		this.db.run(`CREATE TABLE IF NOT EXISTS ask_log (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			question TEXT NOT NULL,
			jurisdiction TEXT,
			answer TEXT,
			declined INTEGER NOT NULL DEFAULT 0,
			citations_count INTEGER NOT NULL DEFAULT 0,
			articles_retrieved INTEGER NOT NULL DEFAULT 0,
			latency_ms INTEGER NOT NULL DEFAULT 0,
			model TEXT,
			best_score REAL,
			tokens_in INTEGER,
			tokens_out INTEGER,
			cost_usd REAL,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`);

		// Idempotent migration for pre-existing DBs that lack the cost columns.
		const existingCols = new Set(
			this.db
				.query<{ name: string }, []>(`PRAGMA table_info(ask_log)`)
				.all()
				.map((r) => r.name),
		);
		for (const [col, ddl] of [
			["tokens_in", "INTEGER"],
			["tokens_out", "INTEGER"],
			["cost_usd", "REAL"],
		] as const) {
			if (!existingCols.has(col)) {
				this.db.run(`ALTER TABLE ask_log ADD COLUMN ${col} ${ddl}`);
			}
		}

		this.insertAskLogStmt = this.db.prepare(
			`INSERT INTO ask_log (question, jurisdiction, answer, declined, citations_count, articles_retrieved, latency_ms, model, best_score, tokens_in, tokens_out, cost_usd)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
	}

	async ask(request: AskRequest): Promise<AskResponse> {
		const start = Date.now();
		const trace = startTrace(request.question, {
			jurisdiction: request.jurisdiction,
			model: SYNTHESIS_MODEL,
		});

		try {
			const understood = await this.understand(request);
			const result = await this.runAsk(understood.request, start, trace);
			try {
				this.insertAskLogStmt.run(
					request.question,
					request.jurisdiction ?? null,
					result.answer,
					result.declined ? 1 : 0,
					result.citations.length,
					result.meta.articlesRetrieved,
					result.meta.latencyMs,
					result.meta.model,
					result._bestScore ?? null,
					(result._tokensIn ?? 0) + understood.tokensIn,
					(result._tokensOut ?? 0) + understood.tokensOut,
					(result._cost ?? 0) + understood.cost,
				);
			} catch (logErr) {
				console.warn(
					"ask_log insert failed:",
					logErr instanceof Error ? logErr.message : "unknown",
				);
			}
			const {
				_bestScore: _bs,
				_cost: _c,
				_tokensIn: _ti,
				_tokensOut: _to,
				...response
			} = result;
			return {
				...response,
				interpretedQuestion: understood.interpretedQuestion,
			};
		} catch (err) {
			trace.end({
				error: errorForLog(err),
				latencyMs: Date.now() - start,
			});
			throw err;
		}
	}

	private async runAsk(
		request: AskRequest,
		start: number,
		trace: RagTrace,
	): Promise<
		AskResponse & {
			_bestScore?: number;
			_cost?: number;
			_tokensIn?: number;
			_tokensOut?: number;
		}
	> {
		const retrieval = await this.retrieve(request, trace);

		const totalCost = retrieval.cost.analyze + retrieval.cost.embedding;
		const totalIn = retrieval.tokens.analyzeIn + retrieval.tokens.embedding;
		const totalOut = retrieval.tokens.analyzeOut;

		if (retrieval.type === "early") {
			const declineReason =
				retrieval.reason === "non_legal" ? "not_legal" : "not_found";
			const answer = DECLINE_ANSWER[declineReason];

			let suggestedQuestions: string[] | undefined;
			if (retrieval.reason === "non_legal") {
				suggestedQuestions = await generateDeclinedSuggestions({
					apiKey: this.apiKey,
					question: request.question,
				});
			}

			const result: AskResponse & {
				_bestScore?: number;
				_cost?: number;
				_tokensIn?: number;
				_tokensOut?: number;
			} = {
				answer,
				citations: [],
				declined: true,
				declineReason,
				suggestedQuestions,
				meta: {
					articlesRetrieved: 0,
					temporalEnriched: false,
					latencyMs: Date.now() - start,
					model: SYNTHESIS_MODEL,
				},
				_bestScore: retrieval.bestScore,
				_cost: totalCost,
				_tokensIn: totalIn,
				_tokensOut: totalOut,
			};
			trace.end({ ...result, reason: retrieval.reason });
			return result;
		}

		const { useTemporal, bestScore } = retrieval;
		const articles = [...retrieval.articles, ...retrieval.support];

		// Build evidence + synthesise (JSON mode).
		const { evidenceText, systemPrompt } = buildEvidence({
			db: this.db,
			articles: retrieval.articles,
			support: retrieval.support,
			key: retrieval.key,
			useTemporal,
			streaming: false,
		});

		const synthesisSpan = trace.span("synthesis", "llm", {
			question: request.question,
			evidenceChars: evidenceText.length,
			evidenceApproxTokens: Math.ceil(evidenceText.length / 4),
			temporal: useTemporal,
		});
		const synthesis = await synthesizeAnswer({
			apiKey: this.apiKey,
			question: request.question,
			evidenceText,
			systemPrompt,
		});
		synthesisSpan.end({
			declined: synthesis.declined,
			answerLength: synthesis.answer.length,
			rawCitationCount: synthesis.citations.length,
			rawCitations: synthesis.citations,
		});

		// Verify citations against the evidence pool.
		const verificationSpan = trace.span("citation-verification", "tool", {
			rawCitations: synthesis.citations,
			evidenceNormIds: [...new Set(articles.map((a) => a.normId))],
		});
		const validCitations = verifyCitations(synthesis.citations, articles);
		const verifiedCount = validCitations.filter((c) => c.verified).length;
		const approxCount = validCitations.filter((c) => !c.verified).length;
		const fabricatedCount = synthesis.citations.length - validCitations.length;
		verificationSpan.end({
			totalRaw: synthesis.citations.length,
			verified: verifiedCount,
			approximate: approxCount,
			fabricated: fabricatedCount,
			validCitations: validCitations.map((c) => ({
				normId: c.normId,
				articleTitle: c.articleTitle,
				verified: c.verified,
			})),
		});

		// Fire-and-forget background citizen-summary backfill.
		generateMissingSummaries({
			citations: validCitations,
			citizenSummaries: this.citizenSummaries,
		});

		// Soft-fail watermark when most citations are unverifiable.
		const invalidCount = synthesis.citations.length - validCitations.length;
		let finalAnswer = synthesis.answer;
		if (
			synthesis.citations.length > 0 &&
			invalidCount > synthesis.citations.length / 2
		) {
			finalAnswer +=
				"\n\n(Nota: Parte de la información no ha podido ser verificada con las fuentes disponibles.)";
		}

		// Citation completeness signal (inline norm+article vs bare article ref).
		const inlineCites = parseInlineCitations(finalAnswer);
		const bareArticlePattern =
			/(?<!\[[A-Z]{2,5}-[A-Za-z]-\d{4}-\d+,\s*)(?:artículo|art\.)\s+\d+/gi;
		const bareCites = [...finalAnswer.matchAll(bareArticlePattern)];
		const citationCompleteness =
			inlineCites.length + bareCites.length > 0
				? inlineCites.length / (inlineCites.length + bareCites.length)
				: synthesis.declined
					? 1
					: 0;

		trace.score(
			"citation_accuracy",
			synthesis.citations.length > 0
				? verifiedCount / synthesis.citations.length
				: 1,
			`${verifiedCount} verified, ${approxCount} approx, ${fabricatedCount} fabricated`,
		);
		trace.score(
			"citation_completeness",
			citationCompleteness,
			`${inlineCites.length} complete inline, ${bareCites.length} bare article refs`,
		);

		const totalSynthCost = totalCost + synthesis.cost;
		const totalSynthIn = totalIn + synthesis.tokensIn;
		const totalSynthOut = totalOut + synthesis.tokensOut;

		const result: AskResponse & {
			_bestScore?: number;
			_cost?: number;
			_tokensIn?: number;
			_tokensOut?: number;
		} = {
			answer: finalAnswer,
			citations: validCitations,
			declined: synthesis.declined,
			tldr: synthesis.tldr,
			nextQuestions: synthesis.nextQuestions,
			meta: {
				articlesRetrieved: articles.length,
				temporalEnriched: useTemporal,
				latencyMs: Date.now() - start,
				model: SYNTHESIS_MODEL,
			},
			_bestScore: bestScore,
			_cost: totalSynthCost,
			_tokensIn: totalSynthIn,
			_tokensOut: totalSynthOut,
		};

		trace.end({
			answer: finalAnswer.slice(0, 500),
			declined: synthesis.declined,
			articlesRetrieved: articles.length,
			citationsVerified: verifiedCount,
			citationsFabricated: fabricatedCount,
			citationCompleteness,
			inlineCitationsFound: inlineCites.length,
			bareArticleRefs: bareCites.length,
			latencyMs: Date.now() - start,
		});

		return result;
	}

	/**
	 * Streaming variant of ask(). Yields text chunks as they arrive from the
	 * LLM, then a final event with citations and metadata.
	 */
	async *askStream(asked: AskRequest): AsyncGenerator<
		| { type: "chunk"; text: string }
		| { type: "keepalive" }
		| { type: "interpreted"; interpretedQuestion: string }
		| ({ type: "progress" } & ProgressEventPayload)
		| {
				type: "done";
				citations: Citation[];
				meta: AskResponse["meta"];
				declined: boolean;
				declineReason?: DeclineReason;
				tldr?: string;
				nextQuestions?: string[];
				suggestedQuestions?: string[];
		  }
	> {
		const start = Date.now();
		const trace = startTrace(asked.question, {
			jurisdiction: asked.jurisdiction,
			model: SYNTHESIS_MODEL,
			stream: true,
		});

		try {
			// Emit the first progress event before any awaits — the client
			// gets a label as soon as the SSE stream opens, killing the
			// "30s of mute spinner" perception.
			yield { type: "progress", step: "analyzing" };

			const understood = await this.understand(asked);
			const { request, interpretedQuestion } = understood;
			// Sent before the search, so that a wrong reading shows at once.
			if (interpretedQuestion)
				yield { type: "interpreted", interpretedQuestion };

			// Buffer for `progress` events emitted from inside runRetrievalCore.
			// Each one wakes the loop below so the client sees it at once.
			const progressBuffer: Array<ProgressEventPayload> = [];
			let wake = () => {};

			// Retrieval can take >100s on the production server, longer than the
			// Cloudflare Tunnel idle timeout. Interleave keepalive events every
			// 10s so the route handler can flush an SSE comment and the proxy
			// keeps the connection open.
			const retrievalPromise = this.retrieve(request, trace, (payload) => {
				progressBuffer.push(payload);
				wake();
			});
			let retrievalDone = false;
			const settle = () => {
				retrievalDone = true;
				wake();
			};
			retrievalPromise.then(settle, settle);
			while (!retrievalDone || progressBuffer.length > 0) {
				const payload = progressBuffer.shift();
				if (payload) {
					yield { type: "progress", ...payload };
					continue;
				}
				let timer: ReturnType<typeof setTimeout> | undefined;
				const reason = await new Promise<"wake" | "tick">((resolve) => {
					wake = () => resolve("wake");
					timer = setTimeout(() => resolve("tick"), 10_000);
				});
				clearTimeout(timer);
				if (reason === "tick") yield { type: "keepalive" };
			}
			const retrieval = await retrievalPromise;
			const retrievedMs = Date.now() - start;

			const totalRetrieveCost =
				understood.cost + retrieval.cost.analyze + retrieval.cost.embedding;
			const totalRetrieveIn =
				understood.tokensIn +
				retrieval.tokens.analyzeIn +
				retrieval.tokens.embedding;
			const totalRetrieveOut =
				understood.tokensOut + retrieval.tokens.analyzeOut;

			if (retrieval.type === "early") {
				const declineReason =
					retrieval.reason === "non_legal" ? "not_legal" : "not_found";
				const answer = DECLINE_ANSWER[declineReason];
				const meta = {
					articlesRetrieved: 0,
					temporalEnriched: false,
					latencyMs: Date.now() - start,
					model: SYNTHESIS_MODEL,
				};
				yield { type: "chunk", text: answer };

				let declinedSuggestedQuestions: string[] | undefined;
				if (retrieval.reason === "non_legal") {
					declinedSuggestedQuestions = await generateDeclinedSuggestions({
						apiKey: this.apiKey,
						question: request.question,
					});
				}

				yield {
					type: "done",
					citations: [],
					meta,
					declined: true,
					declineReason,
					suggestedQuestions: declinedSuggestedQuestions,
				};
				try {
					this.insertAskLogStmt.run(
						asked.question,
						asked.jurisdiction ?? null,
						answer,
						1,
						0,
						0,
						meta.latencyMs,
						SYNTHESIS_MODEL,
						null,
						totalRetrieveIn,
						totalRetrieveOut,
						totalRetrieveCost,
					);
				} catch {
					/* ignore */
				}
				trace.end({
					answer,
					declined: true,
					reason: retrieval.reason,
					latencyMs: meta.latencyMs,
					totalCostUsd: totalRetrieveCost,
					totalTokensIn: totalRetrieveIn,
					totalTokensOut: totalRetrieveOut,
				});
				return;
			}

			const { useTemporal, bestScore, analyzed } = retrieval;
			const articles = [...retrieval.articles, ...retrieval.support];

			// Emit enriched "analyzing" retroactively now that we have the analyzed
			// query metadata (jurisdiction + materias). The client updates the label
			// for the already-completed step.
			try {
				const analyzingMeta: import("./retrieval.ts").ProgressMetaAnalyzing =
					{};
				if (analyzed.jurisdiction) {
					analyzingMeta.jurisdiction =
						JURISDICTION_NAMES[analyzed.jurisdiction] ??
						(analyzed.jurisdiction === "es"
							? "estatal"
							: analyzed.jurisdiction);
				} else if (!analyzed.jurisdiction) {
					analyzingMeta.jurisdiction = "estatal";
				}
				if (analyzed.materias.length > 0) {
					analyzingMeta.materias = analyzed.materias.slice(0, 2);
				}
				yield {
					type: "progress",
					step: "analyzing" as const,
					meta: analyzingMeta,
				};
			} catch {
				/* safe-to-fail */
			}

			yield {
				type: "progress",
				step: "writing" as const,
				meta: { citationsExpected: articles.length },
			};

			const { evidenceText, systemPrompt } = buildEvidence({
				db: this.db,
				articles: retrieval.articles,
				support: retrieval.support,
				key: retrieval.key,
				useTemporal,
				streaming: true,
			});

			const synthesisSpan = trace.span("synthesis", "llm", {
				question: request.question,
				evidenceChars: evidenceText.length,
				evidenceApproxTokens: Math.ceil(evidenceText.length / 4),
				temporal: useTemporal,
				streaming: true,
			});

			let fullText = "";
			let firstTextMs = 0;
			let synthesisTokensIn = 0;
			let synthesisTokensOut = 0;
			let synthesisCost = 0;
			let declineReason: DeclineReason | undefined;
			for await (const event of synthesizeStream({
				apiKey: this.apiKey,
				question: request.question,
				evidenceText,
				systemPrompt,
			})) {
				if (event.type === "delta") {
					firstTextMs ||= Date.now() - start;
					fullText += event.text;
					yield { type: "chunk", text: event.text };
				} else if (event.type === "done") {
					synthesisTokensIn = event.tokensIn;
					synthesisTokensOut = event.tokensOut;
					synthesisCost = event.cost;
					declineReason = event.declineReason;
				}
			}

			const declined = declineReason !== undefined;
			if (declineReason && !fullText) {
				fullText = DECLINE_ANSWER[declineReason];
				yield { type: "chunk", text: fullText };
			}

			// Parse citations from the accumulated text
			const rawCitations = parseInlineCitations(fullText).flatMap((c) =>
				c.refs.map((r) => ({ normId: r.normId, articleTitle: r.article })),
			);

			const seen = new Set<string>();
			const uniqueCitations = rawCitations.filter((c) => {
				const key = `${c.normId}:${c.articleTitle}`;
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			});

			const validCitations = verifyCitations(uniqueCitations, articles);

			synthesisSpan.end(
				{
					declined,
					answerLength: fullText.length,
					rawCitationCount: uniqueCitations.length,
					validCitationCount: validCitations.length,
				},
				{
					synthesisCost: `$${synthesisCost.toFixed(8)}`,
					synthesisTokensIn,
					synthesisTokensOut,
				},
			);

			generateMissingSummaries({
				citations: validCitations,
				citizenSummaries: this.citizenSummaries,
			});

			const latencyMs = Date.now() - start;
			console.log(
				`[rag-timing] stream retrieved=${retrievedMs}ms first_text=${firstTextMs}ms total=${latencyMs}ms`,
			);
			const totalCost = totalRetrieveCost + synthesisCost;
			const totalTokensIn = totalRetrieveIn + synthesisTokensIn;
			const totalTokensOut = totalRetrieveOut + synthesisTokensOut;

			try {
				this.insertAskLogStmt.run(
					asked.question,
					asked.jurisdiction ?? null,
					fullText,
					declined ? 1 : 0,
					validCitations.length,
					articles.length,
					latencyMs,
					SYNTHESIS_MODEL,
					bestScore,
					totalTokensIn,
					totalTokensOut,
					totalCost,
				);
			} catch {
				/* ignore */
			}

			trace.end({
				answer: fullText.slice(0, 500),
				declined,
				articlesRetrieved: articles.length,
				citationsVerified: validCitations.filter((c) => c.verified).length,
				citationsTotal: validCitations.length,
				latencyMs,
				totalCostUsd: totalCost,
				totalTokensIn,
				totalTokensOut,
			});

			const { tldr, nextQuestions } = declined
				? { tldr: "", nextQuestions: [] }
				: await generatePostSynthExtras({
						apiKey: this.apiKey,
						question: request.question,
						answer: fullText,
					});

			yield {
				type: "done",
				citations: validCitations,
				meta: {
					articlesRetrieved: articles.length,
					temporalEnriched: useTemporal,
					latencyMs,
					model: SYNTHESIS_MODEL,
				},
				declined,
				declineReason,
				tldr,
				nextQuestions,
			};
		} catch (err) {
			trace.end({
				error: errorForLog(err),
				latencyMs: Date.now() - start,
			});
			throw err;
		}
	}

	/**
	 * Eval-gate hook: runs only the retrieval stage and returns the post-rerank
	 * article list plus the unfiltered fused pool. Used by
	 * `packages/api/research/eval-gate.ts` to capture R@1/R@5/R@10 baselines
	 * without paying the synthesis cost. Not part of the public HTTP surface.
	 */
	async _retrieveForEval(request: AskRequest): Promise<{
		articles: RetrievedArticle[];
		allFusedArticles: RetrievedArticle[];
		bestScore: number;
		declined: boolean;
		reason?: string;
	}> {
		const retrieval = await runRetrievalCore({
			db: this.db,
			apiKey: this.apiKey,
			question: request.question,
			requestJurisdiction: request.jurisdiction,
			embeddedNormIds: this.getEmbeddedNormIdsCached(),
			vectorIndex: await this.getVectorIndex(),
		});
		if (retrieval.type === "early") {
			return {
				articles: [],
				allFusedArticles: [],
				bestScore: retrieval.bestScore,
				declined: true,
				reason: retrieval.reason,
			};
		}
		return {
			articles: retrieval.articles,
			allFusedArticles: retrieval.allFusedArticles,
			bestScore: retrieval.bestScore,
			declined: false,
		};
	}

	// ── Internals ──

	/**
	 * The question to search and answer. Without a previous turn it is the typed
	 * one. `ask_log` keeps the typed one: what it needed from the turn before is
	 * already in that turn's own row.
	 */
	private async understand(asked: AskRequest) {
		const { question, ...spent } = await understandFollowUp(
			this.apiKey,
			asked.question,
			asked.previous,
		);
		return {
			...spent,
			request: { ...asked, question },
			interpretedQuestion: question === asked.question ? undefined : question,
		};
	}

	/**
	 * Search plus the supporting articles: the ones the model proposes by name
	 * (asked while the search runs) and the neighbours of the best ones.
	 */
	private async retrieve(
		request: AskRequest,
		trace: RagTrace,
		onProgress?: (payload: ProgressEventPayload) => void,
	) {
		const proposing = proposeArticles(this.apiKey, request.question);
		const retrieval = await runRetrievalCore({
			db: this.db,
			apiKey: this.apiKey,
			question: request.question,
			requestJurisdiction: request.jurisdiction,
			embeddedNormIds: this.getEmbeddedNormIdsCached(),
			vectorIndex: await this.getVectorIndex(),
			trace,
			onProgress,
		});
		if (retrieval.type === "early") return retrieval;

		const { proposals, cost, tokensIn, tokensOut } = await Promise.race([
			proposing,
			Bun.sleep(PROPOSALS_GRACE_MS).then(() => NO_PROPOSALS),
		]);
		return {
			...retrieval,
			...findSupportArticles(
				this.db,
				retrieval.articles,
				proposals,
				retrieval.analyzed.jurisdiction,
			),
			cost: { ...retrieval.cost, analyze: retrieval.cost.analyze + cost },
			tokens: {
				...retrieval.tokens,
				analyzeIn: retrieval.tokens.analyzeIn + tokensIn,
				analyzeOut: retrieval.tokens.analyzeOut + tokensOut,
			},
		};
	}

	/**
	 * Ensure the flat binary vector index exists and is up to date.
	 * Built once from SQLite on first request (~30s) and shared
	 * process-wide via `getSharedVectorIndex` so `/v1/laws` (hybrid search)
	 * and `/v1/ask` (RAG) don't load `vectors-int8.bin` twice.
	 */
	private async getVectorIndex() {
		return getSharedVectorIndex(this.db, EMBEDDING_MODEL_KEY, this.dataDir);
	}

	/**
	 * Cached list of norm IDs with embeddings — used to scope BM25 search.
	 * Loaded once on first query, then reused. ~10K string IDs = negligible RAM.
	 */
	private getEmbeddedNormIdsCached(): string[] {
		if (!this.embeddedNormIds) {
			this.embeddedNormIds = getEmbeddedNormIds(this.db, EMBEDDING_MODEL_KEY);
			console.log(
				`[rag] ${this.embeddedNormIds.length} norms with embeddings (streaming search, no bulk RAM)`,
			);
		}
		// Laws embedded after startup live in the vector delta; without them
		// here the BM25 legs (scoped to this list) would skip them too.
		refreshVectorDelta(this.db);
		const delta = getDeltaNormIds();
		if (delta.size === 0) return this.embeddedNormIds;
		if (this.embeddedNormIdsWithDelta?.deltaSize !== delta.size) {
			const base = new Set(this.embeddedNormIds);
			this.embeddedNormIdsWithDelta = {
				deltaSize: delta.size,
				ids: [
					...this.embeddedNormIds,
					...[...delta].filter((id) => !base.has(id)),
				],
			};
		}
		return this.embeddedNormIdsWithDelta.ids;
	}

	/** Total embeddings count (used by health/diagnostics). */
	getEmbeddingCount(): number {
		return getEmbeddingCount(this.db, EMBEDDING_MODEL_KEY);
	}

	/** Expose the configured TOP_K for diagnostics / eval scripts. */
	get topK() {
		return TOP_K;
	}

	/** Expose the low-confidence threshold for diagnostics. */
	get lowConfidenceThreshold() {
		return LOW_CONFIDENCE_THRESHOLD;
	}

	/** An answer already given, in simpler words. Nothing is searched or stored. */
	simplify(question: string, answer: string): Promise<string> {
		return simplifyAnswer(this.apiKey, question, answer);
	}

	/**
	 * Eval-only: run retrieval + buildEvidence and return both, WITHOUT
	 * calling synthesis. Lets external A/B harnesses send the same evidence
	 * to multiple synthesis backends (e.g. Gemini vs Qwen).
	 */
	async evalRetrieval(request: AskRequest): Promise<{
		type: "early" | "ready";
		reason?: string;
		articles?: RetrievedArticle[];
		evidenceText?: string;
		systemPrompt?: string;
		bestScore?: number;
		useTemporal?: boolean;
		latencyMs: number;
	}> {
		const start = Date.now();
		const trace = startTrace(request.question, {
			jurisdiction: request.jurisdiction,
			model: "eval-retrieval-only",
		});
		try {
			const retrieval = await this.retrieve(request, trace);
			if (retrieval.type === "early") {
				return {
					type: "early",
					reason: retrieval.reason,
					latencyMs: Date.now() - start,
				};
			}
			const { evidenceText, systemPrompt } = buildEvidence({
				db: this.db,
				articles: retrieval.articles,
				support: retrieval.support,
				key: retrieval.key,
				useTemporal: retrieval.useTemporal,
				streaming: true,
			});
			return {
				type: "ready",
				articles: [...retrieval.articles, ...retrieval.support],
				evidenceText,
				systemPrompt,
				bestScore: retrieval.bestScore,
				useTemporal: retrieval.useTemporal,
				latencyMs: Date.now() - start,
			};
		} finally {
			trace.end({ latencyMs: Date.now() - start });
		}
	}
}
