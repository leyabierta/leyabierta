/**
 * RAG Q&A endpoints — citizens ask questions about their rights.
 */

import { Elysia, t } from "elysia";
import type {
	AskQuota,
	AskQuotaDecision,
	AskQuotaReason,
} from "../services/ask-quota.ts";
import { OpenRouterError } from "../services/openrouter.ts";
import {
	MAX_PREVIOUS_ANSWER_CHARS,
	MAX_QUESTION_CHARS,
} from "../services/rag/follow-up.ts";
import type { RagPipeline } from "../services/rag/pipeline.ts";
import { hasCitations, MAX_ANSWER_CHARS } from "../services/rag/simplify.ts";
import { getQuotaClientIp, hasBypassKey } from "../services/rate-limiter.ts";

const askBody = t.Object({
	question: t.String(),
	jurisdiction: t.Optional(t.String()),
	previous: t.Optional(
		t.Object(
			{
				question: t.String({ minLength: 1, maxLength: MAX_QUESTION_CHARS }),
				answer: t.Optional(t.String({ maxLength: MAX_PREVIOUS_ANSWER_CHARS })),
			},
			{
				description:
					'Previous turn of the conversation: its question (its `interpretedQuestion` if there was one) and its short answer (`tldr`). Lets a follow-up such as "¿Y si es temporal?" be understood.',
			},
		),
	),
});

const SIMPLIFY_LIMIT_MESSAGES: Record<AskQuotaReason, string> = {
	per_minute: "Has pedido muchas explicaciones seguidas. Espera un minuto.",
	per_day: "Has alcanzado el límite de explicaciones por hoy. Vuelve mañana.",
	global_day:
		"Las explicaciones más fáciles han alcanzado su límite diario. Vuelve mañana.",
};

function validateQuestion(
	question: string | undefined,
): string | { error: string; status: number } {
	const q = question?.trim();
	if (!q || q.length < 3)
		return {
			error: "La pregunta debe tener al menos 3 caracteres.",
			status: 400,
		};
	if (q.length > MAX_QUESTION_CHARS)
		return {
			error: "La pregunta es demasiado larga (máximo 1000 caracteres).",
			status: 400,
		};
	return q;
}

export interface AskRoutesOptions {
	/** Question quota; `null` disables it (tests, or no pipeline). */
	quota?: AskQuota | null;
	/** Separate quota of /ask/simplify, which does not spend questions. */
	simplifyQuota?: AskQuota | null;
	/** X-API-Key value that skips the quota (operator scripts, evals). */
	bypassKey?: string;
}

type QuotaServer = Parameters<typeof getQuotaClientIp>[1];

/** Quota decision per request, handed from beforeHandle to the handler. */
const quotaDecisions = new WeakMap<Request, AskQuotaDecision>();

export function askRoutes(
	pipeline: RagPipeline | null,
	options: AskRoutesOptions = {},
) {
	const { quota = null, simplifyQuota = null, bypassKey = "" } = options;

	/**
	 * Count the question against the quota, or reject it with 429.
	 *
	 * Runs as a route-level beforeHandle, i.e. after body-schema validation
	 * and before the handler, so:
	 *   - requests that will be answered with 4xx/503 (bad body, question too
	 *     short/long, pipeline missing) are NOT counted: they cost nothing;
	 *   - an accepted question IS counted before any LLM call, and stays
	 *     counted even if the answer ends up declined or fails midway. The
	 *     credit was already spent (embedding, analyzer, rerank, part of the
	 *     synthesis), and refunding failures would let a client loop on a
	 *     failing question for free;
	 *   - for /ask/stream the 429 is a plain JSON response, sent before the
	 *     SSE stream is opened.
	 */
	const checkQuota = ({
		body,
		request,
		set,
		server,
	}: {
		body: { question: string };
		request: Request;
		set: { status?: number | string; headers: Record<string, unknown> };
		server: QuotaServer;
	}) => {
		if (!quota || !pipeline) return;
		if (typeof validateQuestion(body.question) !== "string") return;
		if (hasBypassKey(request, bypassKey)) return;

		const decision = quota.consume(getQuotaClientIp(request, server));
		quotaDecisions.set(request, decision);
		set.headers["X-RateLimit-Limit"] = String(decision.limitPerDay);
		set.headers["X-RateLimit-Remaining"] = String(decision.remainingToday);
		if (decision.allowed) return;

		set.status = 429;
		set.headers["Retry-After"] = String(decision.retryAfterSeconds);
		set.headers["Cache-Control"] = "no-store";
		return {
			error: decision.message,
			reason: decision.reason,
			retryAfterSeconds: decision.retryAfterSeconds,
			remainingToday: decision.remainingToday,
			limitPerDay: decision.limitPerDay,
		};
	};

	return new Elysia({ prefix: "/v1" })
		.post(
			"/ask",
			async ({ body, set }) => {
				if (!pipeline) {
					set.status = 503;
					return {
						error:
							"El servicio de preguntas no está disponible. Falta OPENROUTER_API_KEY.",
					};
				}

				const validated = validateQuestion(body.question);
				if (typeof validated !== "string") {
					set.status = validated.status;
					return { error: validated.error };
				}

				try {
					const result = await pipeline.ask({
						question: validated,
						jurisdiction: body.jurisdiction,
						previous: body.previous,
					});
					set.headers["Cache-Control"] = "no-store";
					return result;
				} catch (err) {
					console.error(
						"RAG pipeline error:",
						err instanceof OpenRouterError ? err.code : err,
					);
					set.status = 500;
					return {
						error: "Error procesando la pregunta. Inténtalo de nuevo.",
					};
				}
			},
			{
				body: askBody,
				beforeHandle: checkQuota,
				detail: {
					summary: "Ask a question about Spanish legislation",
					description:
						"Send a question in plain language and receive an answer grounded in real legislative articles with verifiable citations.",
					tags: ["Preguntas"],
				},
			},
		)
		.post(
			"/ask/stream",
			// A plain async function that returns an explicit `Response` wrapping
			// a `ReadableStream`, NOT an `async function*` generator.
			//
			// Elysia's generator/SSE machinery (`createStreamHandler` in
			// `@elysiajs/*`'s adapter) builds its own default `Content-Type` /
			// `Cache-Control` under a *lowercase* header key, while this route
			// used to write `set.headers["Content-Type"]` / `["Cache-Control"]`
			// (capitalized) — a different object key, so both ended up on the
			// wire and were joined by the `Headers` constructor into
			// `Content-Type: text/event-stream, text/plain` and
			// `Cache-Control: no-cache, no-transform, no-cache`. Separately, for
			// a generator handler the framework's global `mapResponse` hook
			// (used here for security headers + the request log line, see
			// `index.ts`) observed a `set` object whose `status` mutation inside
			// the generator body never propagated back — the wire response was
			// correctly 503, but the log line always recorded 200.
			//
			// Building the `Response` by hand avoids both: we control every
			// header key ourselves (lowercase, set once) and `set.status` is a
			// normal synchronous assignment on the shared request-scoped `set`
			// object, exactly like every other non-streaming route.
			async ({ body, set, request }) => {
				// Hint to nginx-style proxies to disable response buffering. Cloudflare
				// reads this and (mostly) flushes immediately. Without it CF Tunnel
				// can hold the response until Content-Length / certain buffer fills.
				const headers: Record<string, string> = {
					"content-type": "text/event-stream",
					"cache-control": "no-cache, no-transform",
					connection: "keep-alive",
					"x-accel-buffering": "no",
				};

				if (!pipeline) {
					set.status = 503;
					return new Response(
						`event: error\ndata: ${JSON.stringify({ error: "El servicio de preguntas no está disponible." })}\n\n`,
						{ status: 503, headers },
					);
				}

				const validated = validateQuestion(body.question);
				if (typeof validated !== "string") {
					set.status = validated.status;
					return new Response(
						`event: error\ndata: ${JSON.stringify({ error: validated.error })}\n\n`,
						{ status: validated.status, headers },
					);
				}

				// Cross-origin clients cannot read X-RateLimit-* without
				// Access-Control-Expose-Headers, so the remaining quota also
				// travels in the stream. Older clients ignore unknown events.
				const decision = quotaDecisions.get(request);

				const encoder = new TextEncoder();
				// Set once the client disconnects (tab closed, fetch aborted): the
				// ReadableStream's `cancel()` below fires, but any in-flight
				// `controller.enqueue()` call already past that point throws
				// "Invalid state: Controller is already closed" — a real error in
				// the sense that the write failed, but not a pipeline failure, and
				// not worth an error-level log line. `send()` checks this flag
				// before every enqueue, and the catch block below only logs when
				// this is still false.
				let cancelled = false;
				// Reference to the pipeline's async generator so `cancel()` can
				// call `.return()` on it: that runs any `finally` blocks inside
				// `askStream()` and stops the `for await` loop from pulling more
				// events — and, more importantly, from spending more LLM
				// calls/credit — after nobody is listening. The pipeline has no
				// AbortSignal plumbing today, so this is the strongest signal we
				// can give it.
				let iterator: ReturnType<typeof pipeline.askStream> | undefined;
				const stream = new ReadableStream<Uint8Array>({
					async start(controller) {
						const send = (chunk: string) => {
							if (cancelled) return;
							controller.enqueue(encoder.encode(chunk));
						};
						try {
							// Emit an immediate stage event so the response status + first
							// byte reach Cloudflare well within its 100s origin-timeout
							// window. Without this, CF returns 524 even though the server
							// is still working on retrieval.
							send(
								`event: stage\ndata: ${JSON.stringify({ stage: "retrieval_started" })}\n\n`,
							);
							if (decision?.allowed) {
								send(
									`event: quota\ndata: ${JSON.stringify({ remainingToday: decision.remainingToday, limitPerDay: decision.limitPerDay })}\n\n`,
								);
							}
							iterator = pipeline.askStream({
								question: validated,
								jurisdiction: body.jurisdiction,
								previous: body.previous,
							});
							for await (const event of iterator) {
								if (cancelled) break;
								if (event.type === "chunk") {
									send(`event: chunk\ndata: ${JSON.stringify(event.text)}\n\n`);
								} else if (event.type === "keepalive") {
									// Real event (not SSE comment) so proxies that filter
									// comments still see byte traffic. Clients ignore unknown
									// event types per the SSE spec.
									send(`event: keepalive\ndata: ${JSON.stringify({})}\n\n`);
								} else if (event.type === "interpreted") {
									send(
										`event: interpreted\ndata: ${JSON.stringify({ interpretedQuestion: event.interpretedQuestion })}\n\n`,
									);
								} else if (event.type === "progress") {
									const progressPayload: Record<string, unknown> = {
										step: event.step,
									};
									if ("meta" in event && event.meta !== undefined) {
										progressPayload.meta = event.meta;
									}
									send(
										`event: progress\ndata: ${JSON.stringify(progressPayload)}\n\n`,
									);
								} else {
									send(
										`event: done\ndata: ${JSON.stringify({ citations: event.citations, meta: event.meta, declined: event.declined, declineReason: event.declineReason, tldr: event.tldr, nextQuestions: event.nextQuestions, suggestedQuestions: event.suggestedQuestions })}\n\n`,
									);
								}
							}
						} catch (err) {
							// A disconnect (cancel() below) can itself surface here as a
							// thrown error — e.g. controller.enqueue() on an
							// already-closed controller if something raced `send()`'s
							// `cancelled` check, or the pipeline's own generator throwing
							// once `.return()` unwinds it. None of that is a pipeline
							// failure; only log when the client is still actually there.
							if (!cancelled) {
								console.error(
									"RAG stream error:",
									err instanceof OpenRouterError ? err.code : err,
								);
								send(
									`event: error\ndata: ${JSON.stringify({ error: "Error procesando la pregunta." })}\n\n`,
								);
							}
						} finally {
							if (!cancelled) {
								try {
									controller.close();
								} catch {
									// Already closed (client disconnected between the last
									// `cancelled` check and here) — nothing to do.
								}
							}
						}
					},
					// Fires when the client disconnects (tab closed, fetch aborted,
					// reader.cancel()) — the only place a ReadableStream is told to
					// stop pulling. Without this, `askStream()` keeps running (and
					// spending OpenRouter credit) for a consumer nobody is reading
					// from, and every subsequent `controller.enqueue()` throws
					// "Invalid state: Controller is already closed", which used to
					// land in the `catch` above and log as if the pipeline had failed.
					cancel() {
						cancelled = true;
						// Stop the pipeline's generator from pulling more events —
						// runs its `finally` blocks and ends the `for await` loop on
						// its next iteration (also guarded by the `cancelled` check
						// inside the loop, in case `.return()` isn't honoured
						// immediately by whatever the generator is awaiting).
						iterator?.return?.(undefined);
					},
				});

				set.status = 200;
				return new Response(stream, { status: 200, headers });
			},
			{
				body: askBody,
				beforeHandle: checkQuota,
				detail: {
					summary: "Ask a question (streaming)",
					description:
						"Streaming variant — returns Server-Sent Events with text chunks followed by a final event with citations.",
					tags: ["Preguntas"],
				},
			},
		)
		.post(
			"/ask/simplify",
			async ({ body, set, request, server }) => {
				set.headers["Cache-Control"] = "no-store";
				if (!pipeline) {
					set.status = 503;
					return { error: "El servicio de preguntas no está disponible." };
				}
				if (!hasCitations(body.answer)) {
					set.status = 400;
					return { error: "Solo se pueden explicar respuestas con citas." };
				}
				if (simplifyQuota && !hasBypassKey(request, bypassKey)) {
					const decision = simplifyQuota.consume(
						getQuotaClientIp(request, server),
					);
					if (!decision.allowed) {
						set.status = 429;
						set.headers["Retry-After"] = String(decision.retryAfterSeconds);
						return {
							error: SIMPLIFY_LIMIT_MESSAGES[decision.reason],
							reason: decision.reason,
							retryAfterSeconds: decision.retryAfterSeconds,
						};
					}
				}
				try {
					return {
						answer: await pipeline.simplify(body.question, body.answer),
					};
				} catch (err) {
					// The code only: the message may quote the question.
					console.error(
						"simplify error:",
						err instanceof OpenRouterError ? err.code : "unknown",
					);
					// Not 502: Cloudflare replaces it with its own page, without CORS.
					set.status = 503;
					return {
						error: "No hemos podido explicarlo más fácil. Inténtalo de nuevo.",
					};
				}
			},
			{
				body: t.Object({
					question: t.String({ minLength: 3, maxLength: MAX_QUESTION_CHARS }),
					answer: t.String({ minLength: 1, maxLength: MAX_ANSWER_CHARS }),
				}),
				detail: {
					summary: "Explain an answer in simpler words",
					description:
						"Rewrites an answer of `/v1/ask` in simpler words, with the same citations and figures. It does not search again and does not count as a question; it has its own daily limit.",
					tags: ["Preguntas"],
				},
			},
		)
		.post(
			"/_eval/retrieval",
			async ({ body, set, request }) => {
				// Internal eval hook: it spends credit (embedding + analyzer) and
				// sits outside the question quota, so when a bypass key is
				// configured (production) only callers holding it may use it.
				if (bypassKey && !hasBypassKey(request, bypassKey)) {
					set.status = 404;
					return { error: "Not found" };
				}
				if (!pipeline) {
					set.status = 503;
					return { error: "RAG pipeline unavailable." };
				}
				const validated = validateQuestion(body.question);
				if (typeof validated !== "string") {
					set.status = validated.status;
					return { error: validated.error };
				}
				try {
					return await pipeline.evalRetrieval({
						question: validated,
						jurisdiction: body.jurisdiction,
					});
				} catch (err) {
					console.error("eval retrieval error:", err);
					set.status = 500;
					return { error: err instanceof Error ? err.message : String(err) };
				}
			},
			// Internal-only (requires the bypass key in production, see above) —
			// hidden from the public OpenAPI doc rather than documented for
			// third parties. Doesn't change who can call it.
			{ body: askBody, detail: { hide: true } },
		);
}
