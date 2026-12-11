/// <reference types="@cloudflare/workers-types" />
// Standalone Cloudflare Worker in front of the pure-static Astro build.
//
// Astro builds `output: "static"` with NO adapter — every page (the ~12k law
// pages included) is a prebuilt file served via the `ASSETS` binding. This
// Worker intercepts the two routes that cannot be prebuilt:
//
//  - `/cambios/reforma/*` with `?id&date`: fetches the reform from the API,
//    renders the diff server-side (src/lib/reform-render.ts) and splices it
//    into the static shell page (src/pages/cambios/reforma/index.astro).
//  - `/leyes/<id>/texto/`: the full consolidated text of a law. Also rendered
//    at request time (src/lib/texto-render.ts), because one static page per law
//    is ~12.4k extra files and the Workers Free plan caps a deploy at 20,000
//    assets — the reason the feature spent a year switched off. The legal text
//    is never concatenated here: head + upstream body + tail are streamed, so
//    the biggest law in the corpus (6.4 MB) costs no CPU time.
//
// Everything else falls straight through to `ASSETS`.
//
// This exists because the @astrojs/cloudflare adapter's workerd prerenderer
// cannot do `fs` reads at render time, so it could only build 81/12k law
// pages when tried — this decoupled design keeps the static build 100% file
// based (fast, complete) while still giving crawlers real SSR content on the
// routes that need it for SEO.

import { boeUrl } from "../lib/law-labels.ts";
import {
	REFORM_PATH_PREFIX,
	reformCanonicalPath,
} from "../lib/reform-experiment.ts";
import type {
	AffectedBlock,
	OmnibusResponse,
	ReformDetailResponse,
} from "../lib/reform-render.ts";
import {
	esc,
	renderReformContent,
	renderUnifiedDiffHtml,
} from "../lib/reform-render.ts";
import {
	injectTextoMeta,
	parseTextoPath,
	renderTextoFailureRegion,
	splitTextoShell,
	streamTextoHtml,
	TEXTO_SHELL_PATH,
	textoCanonicalPath,
	textoMetaFromHeaders,
} from "../lib/texto-render.ts";

export interface Env {
	ASSETS: Fetcher;
	API_BYPASS_KEY?: string;
	PUBLIC_API_URL?: string;
}

const DEFAULT_API_BASE = "https://api.leyabierta.es";
// The static shell asset lives at the prefix itself — every reform, whichever
// URL form it uses, falls back to this one file.
const SHELL_PATH = REFORM_PATH_PREFIX;

// --- Markdown for Agents ---------------------------------------------------
// Content negotiation: requests carrying `Accept: text/markdown` get the
// canonical Markdown instead of HTML. The project IS legislation-as-Markdown,
// so we serve the real source (via the API's /markdown endpoint) rather than
// converting rendered HTML — higher fidelity and fewer tokens for agents.
// This is what lifts the site to Cloudflare's "Agent-Readable" (level 3).

/** True when the client explicitly asks for Markdown (agents), not a browser
 *  (which sends `text/html,...`). Any mention of `text/markdown` opts in. */
export function prefersMarkdown(request: Request): boolean {
	if (request.method !== "GET") return false;
	const accept = request.headers.get("accept") ?? "";
	return /text\/markdown/i.test(accept);
}

/** Extracts a norm id from a law page path (`/leyes/<id>/` or its full-text
 *  page `/leyes/<id>/texto/`), or null. Both forms have a Markdown
 *  representation, so `Accept: text/markdown` works on either. */
export function lawIdFromPath(pathname: string): string | null {
	const m = pathname.match(/^\/leyes\/([^/]+)(?:\/texto)?\/?$/);
	return m ? safeDecode(m[1]!) : null;
}

/** decodeURIComponent that returns null on malformed input ("%E0") instead of
 *  throwing, which in the Worker would be an uncaught 500. */
function safeDecode(s: string): string | null {
	try {
		return decodeURIComponent(s);
	} catch {
		return null;
	}
}

/**
 * The law page used to hold the full text in a "Texto" tab. Old `?tab=texto`
 * links now go to our own full-text page, which has been served at request
 * time since the Workers-asset problem was solved (see lib/texto-render.ts).
 * Hash anchors like `#articulo-14` never reach the server; the law page
 * forwards those client-side. Returns the target URL, or null.
 *
 * Still a 302, not a 301: browsers cache a 301 forever, and this target has
 * already changed once (BOE → our page).
 */
export function legacyTextTabRedirect(url: URL): string | null {
	if (url.searchParams.get("tab") !== "texto") return null;
	const m = url.pathname.match(/^\/leyes\/([^/]+)\/?$/);
	const id = m ? safeDecode(m[1]!) : null;
	return id ? textoCanonicalPath(id) : null;
}

function markdownBody(body: string, status = 200): Response {
	return new Response(body, {
		status,
		headers: {
			"content-type": "text/markdown; charset=utf-8",
			// Cache HTML and Markdown variants separately at the edge/clients.
			vary: "Accept",
			"cache-control": "public, s-maxage=3600, stale-while-revalidate=86400",
			"x-content-type-options": "nosniff",
		},
	});
}

/** Markdown 404 for agents requesting `Accept: text/markdown` on a path with
 *  no Markdown (or HTML) representation. Cloudflare's "Agent-Readable" bar
 *  (and third-party agent-readiness scanners) expect a 404 that is actually
 *  parseable as Markdown, not an HTML error page mislabelled — or a plain
 *  404 with no guidance back into the site. */
function markdownNotFound(url: URL): Response {
	const body = `# Página no encontrada

La dirección \`${url.pathname}\` no corresponde a ninguna página de Ley Abierta. Puede que la URL sea incorrecta o que el contenido se haya movido.

- [Mapa del sitio para agentes (llms.txt)](https://leyabierta.es/llms.txt)
- [Mapa del sitio (sitemap.xml)](https://leyabierta.es/sitemap.xml)
- [Documentación de la API (OpenAPI)](https://leyabierta.es/openapi.json)
- [Página de inicio](https://leyabierta.es/)
`;
	return markdownBody(body, 404);
}

/** Proxies `https://api.leyabierta.es/openapi.json` under the web origin, so
 *  the OpenAPI spec is reachable at the conventional `/openapi.json` path on
 *  BOTH domains with no cross-domain redirect — agent-readiness scanners
 *  check the site's own origin. Always live (no build-time fetch to go
 *  stale or fail a deploy); safe-to-fail like the rest of this Worker.
 *
 *  Handles GET and HEAD. Never forwards the inbound request's own headers
 *  (cookies, `CF-Connecting-IP`, …) to the API — this is a plain, anonymous
 *  fetch of a static, public document, not a passthrough of the caller's
 *  request. (The API also exempts `/openapi.json` and `/swagger/json` from
 *  its own per-IP rate limiter — see `packages/api/src/index.ts` — so even a
 *  burst of these proxied requests can't get 429'd or starve real traffic.)
 *
 *  Cached at the edge via the Cache API: the document only changes on an API
 *  deploy, so there is no reason to hit the API on every request. `ctx` is
 *  optional so this stays callable from tests, which invoke `worker.fetch()`
 *  directly without an `ExecutionContext` — falls back to an awaited
 *  `cache.put` instead of `ctx.waitUntil` in that case. */
async function openApiResponse(
	request: Request,
	env: Env,
	ctx?: ExecutionContext,
): Promise<Response> {
	const apiBase = env.PUBLIC_API_URL || DEFAULT_API_BASE;
	const isHead = request.method === "HEAD";
	const asHead = (res: Response) =>
		isHead
			? new Response(null, { status: res.status, headers: res.headers })
			: res;

	const fail = () =>
		asHead(
			new Response(
				JSON.stringify({
					error: "No se pudo obtener la especificación OpenAPI",
					code: "OPENAPI_UNAVAILABLE",
					hint: "Prueba directamente en https://api.leyabierta.es/openapi.json",
				}),
				{
					status: 503,
					headers: {
						"content-type": "application/json; charset=utf-8",
						"access-control-allow-origin": "*",
						"cache-control": "no-store",
					},
				},
			),
		);

	// `caches` (the Cache API) only exists in the real Workers runtime.
	// Cast: under `astro check` the DOM lib's CacheStorage (no `.default`)
	// shadows @cloudflare/workers-types.
	const cache =
		typeof caches !== "undefined"
			? (caches as unknown as { default: Cache }).default
			: undefined;
	// One cache entry shared by GET and HEAD, keyed independently of query
	// string / method quirks in the inbound request.
	const cacheKey = new Request("https://leyabierta.es/openapi.json");

	const cached = await cache?.match(cacheKey);
	if (cached) return asHead(cached);

	try {
		const res = await fetch(`${apiBase}/openapi.json`, {
			signal: AbortSignal.timeout(5000),
		});
		if (!res.ok) return fail();
		const fresh = new Response(await res.text(), {
			status: 200,
			headers: {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "public, s-maxage=3600, stale-while-revalidate=86400",
				"access-control-allow-origin": "*",
			},
		});
		if (cache) {
			const putCache = cache.put(cacheKey, fresh.clone());
			if (ctx) ctx.waitUntil(putCache);
			else await putCache;
		}
		return asHead(fresh);
	} catch {
		return fail();
	}
}

/** Produce a Markdown response for the requested path, or null if this path
 *  has no Markdown representation (caller then falls back to normal HTML). */
async function markdownResponse(env: Env, url: URL): Promise<Response | null> {
	// Homepage → the site's llms.txt overview (already a hand-written Markdown
	// map of the whole site). Served from static assets.
	if (url.pathname === "/") {
		const res = await env.ASSETS.fetch(new URL("/llms.txt", url).toString());
		if (!res.ok) return null;
		return markdownBody(await res.text());
	}

	// Law page → canonical Markdown of the norm, straight from the API.
	const id = lawIdFromPath(url.pathname);
	if (id) {
		const apiBase = env.PUBLIC_API_URL || DEFAULT_API_BASE;
		const headers: HeadersInit = env.API_BYPASS_KEY
			? { "x-api-key": env.API_BYPASS_KEY }
			: {};
		try {
			const res = await fetch(
				`${apiBase}/v1/laws/${encodeURIComponent(id)}/markdown`,
				{ headers, signal: AbortSignal.timeout(8000) },
			);
			if (!res.ok) return null;
			return markdownBody(await res.text());
		} catch {
			return null;
		}
	}

	return null;
}

/** Finds the index of the `</div>` that matches the opening `<div>` whose
 *  content starts at `contentStart` (depth-aware, so nested divs inside the
 *  shell's loading skeleton don't confuse the boundary). Returns -1 if
 *  unbalanced/not found. */
function findMatchingDivClose(html: string, contentStart: number): number {
	let pos = contentStart;
	let depth = 1;
	while (depth > 0) {
		const nextOpen = html.indexOf("<div", pos);
		const nextClose = html.indexOf("</div>", pos);
		if (nextClose === -1) return -1;
		if (nextOpen !== -1 && nextOpen < nextClose) {
			depth++;
			pos = nextOpen + 4;
		} else {
			depth--;
			if (depth === 0) return nextClose;
			pos = nextClose + 6;
		}
	}
	return -1;
}

/** Replaces the inner HTML of `<div id="reforma-content">…</div>` (the
 *  client-rendered shell's loading skeleton) with server-rendered content.
 *  Returns `null` if the marker/closing tag can't be located — the caller
 *  MUST then serve the plain (noindex) shell rather than a noindex-stripped
 *  skeleton, so a shell change fails safe instead of shipping an empty page. */
function injectContent(shellHtml: string, contentHtml: string): string | null {
	const marker = '<div id="reforma-content">';
	const startIdx = shellHtml.indexOf(marker);
	if (startIdx === -1) return null;
	const contentStart = startIdx + marker.length;
	const closeIdx = findMatchingDivClose(shellHtml, contentStart);
	if (closeIdx === -1) return null;
	// Flag the container as server-rendered. The shell's client script bails out
	// when it sees this, so it can't overwrite real content with its own fetch
	// (or, on a path-form URL it fails to parse, with "Faltan parámetros").
	// Googlebot executes that script, so without the flag the treatment cohort
	// would render as an error page and the experiment would measure nothing.
	return (
		`${shellHtml.slice(0, startIdx)}<div id="reforma-content" data-ssr="1">` +
		contentHtml +
		shellHtml.slice(closeIdx)
	);
}

/** Rewrites `<title>`, description + OG/Twitter metas, adds a self canonical
 *  link, and removes the shell's `noindex` robots meta — turning the generic
 *  shell into a page crawlers can actually index for this specific reform.
 *
 *  All rewrites use a REPLACER FUNCTION, never a replacement string: in
 *  String.prototype.replace a `$` in the replacement is special (`$&`, `$'`,
 *  `$1`…) and `esc()` does not escape `$`, so an API-derived title/description
 *  containing `$` would otherwise corrupt the document. */
function injectMeta(
	shellHtml: string,
	opts: {
		title: string;
		/** Complete `<title>` text (already ≤ 70, suffix decided by the caller). */
		seoTitle: string;
		description: string;
		canonicalPath: string;
	},
): string {
	let html = shellHtml;

	const seoTitleVal = esc(opts.seoTitle); // <title>, ≤ 70 characters
	const ogTitleVal = esc(opts.title); // og:/twitter:title, long form
	const descVal = esc(opts.description);
	const canonicalHref = esc(`https://leyabierta.es${opts.canonicalPath}`);

	html = html.replace(
		/<title>[^<]*<\/title>/,
		() => `<title>${seoTitleVal}</title>`,
	);
	html = html.replace(
		/<meta name="description" content="[^"]*"\s*\/?>/,
		() => `<meta name="description" content="${descVal}" />`,
	);
	// OG + Twitter so social cards / rich results are per-reform, not generic.
	html = html.replace(
		/<meta property="og:title" content="[^"]*"\s*\/?>/,
		() => `<meta property="og:title" content="${ogTitleVal}" />`,
	);
	html = html.replace(
		/<meta property="og:description" content="[^"]*"\s*\/?>/,
		() => `<meta property="og:description" content="${descVal}" />`,
	);
	html = html.replace(
		/<meta property="og:url" content="[^"]*"\s*\/?>/,
		() => `<meta property="og:url" content="${canonicalHref}" />`,
	);
	html = html.replace(
		/<meta name="twitter:title" content="[^"]*"\s*\/?>/,
		() => `<meta name="twitter:title" content="${ogTitleVal}" />`,
	);
	html = html.replace(
		/<meta name="twitter:description" content="[^"]*"\s*\/?>/,
		() => `<meta name="twitter:description" content="${descVal}" />`,
	);

	// Remove the shell's noindex — this response is real content, index it.
	html = html.replace(
		/<meta name="robots" content="noindex, follow"\s*\/?>\s*/,
		"",
	);

	const canonicalLink = `<link rel="canonical" href="${canonicalHref}" />`;
	if (html.includes('<link rel="canonical"')) {
		html = html.replace(
			/<link rel="canonical" href="[^"]*"\s*\/?>/,
			() => canonicalLink,
		);
	} else {
		html = html.replace(
			'<link rel="icon"',
			() => `${canonicalLink}\n\t<link rel="icon"`,
		);
	}

	return html;
}

async function fetchJson<T>(
	url: string,
	headers: HeadersInit,
): Promise<
	{ ok: true; status: number; data: T } | { ok: false; status: number }
> {
	try {
		const res = await fetch(url, {
			headers,
			signal: AbortSignal.timeout(8000),
		});
		if (!res.ok) return { ok: false, status: res.status };
		return { ok: true, status: res.status, data: (await res.json()) as T };
	} catch {
		return { ok: false, status: 500 };
	}
}

type RenderFailure = { ok: false; status: number };

/**
 * A reform is addressable two ways:
 *
 *   /cambios/reforma/<normId>/<date>/     ← path form (preferred)
 *   /cambios/reforma/?id=<normId>&date=<date>   ← legacy query form
 *
 * The query form is the original one, and as of 2026-07-28 Google had crawled
 * exactly zero of its ~35k URLs: a URL Inspection sweep of 600 of them found
 * 339 "Discovered - currently not indexed" and 261 unknown, with no
 * `lastCrawlTime` on any. The working hypothesis is that 35k URLs differing
 * only in query string read as faceted navigation, which Google declines to
 * spend crawl budget on for a low-authority domain. The path form tests that.
 *
 * Both are accepted: the query form must keep working for existing links,
 * bookmarks and the client-side shell, and it stays canonical for reforms not
 * in the experiment — see `reformCanonicalPath`.
 */
export function parseReformRef(
	url: URL,
): { normId: string; date: string } | null {
	const qId = url.searchParams.get("id");
	const qDate = url.searchParams.get("date");
	if (qId && qDate) return { normId: qId, date: qDate };

	const rest = url.pathname.slice(REFORM_PATH_PREFIX.length).replace(/\/$/, "");
	if (!rest) return null;
	const parts = rest.split("/");
	if (parts.length !== 2) return null;
	const [rawId, rawDate] = parts;
	if (!rawId || !rawDate) return null;
	// Only ISO dates — anything else is a stray path, not a reform address.
	if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) return null;
	return { normId: decodeURIComponent(rawId), date: rawDate };
}

async function renderReformResponse(
	env: Env,
	url: URL,
): Promise<Response | RenderFailure> {
	const ref = parseReformRef(url);
	// No id/date → the bare shell is a valid (noindex) page; serve it at 200,
	// not 404, and let the client-side script show "Faltan parámetros".
	if (!ref) return { ok: false, status: 200 };
	const { normId, date } = ref;

	const apiBase = env.PUBLIC_API_URL || DEFAULT_API_BASE;
	const headers: HeadersInit = env.API_BYPASS_KEY
		? { "x-api-key": env.API_BYPASS_KEY }
		: {};

	const reformResult = await fetchJson<ReformDetailResponse>(
		`${apiBase}/v1/reforms/${encodeURIComponent(normId)}/${encodeURIComponent(date)}`,
		headers,
	);
	if (!reformResult.ok) {
		// Mirror the upstream status (404/403/429/503…) so crawlers get an
		// honest signal; fall back to 500 for anything outside 4xx/5xx.
		const status =
			reformResult.status >= 400 && reformResult.status < 600
				? reformResult.status
				: 500;
		return { ok: false, status };
	}

	const data = reformResult.data;

	const topicParam = url.searchParams.get("topic");
	const fromOmnibus = url.searchParams.get("from") === "omnibus";
	const topicIndex =
		topicParam !== null ? Number.parseInt(topicParam, 10) : Number.NaN;

	let topicInfo: OmnibusResponse["topics"][number] | null = null;
	let topicBlockIds: string[] | null = null;
	if (fromOmnibus && !Number.isNaN(topicIndex)) {
		const omnibusResult = await fetchJson<OmnibusResponse>(
			`${apiBase}/v1/omnibus/${encodeURIComponent(normId)}`,
			headers,
		);
		if (omnibusResult.ok) {
			topicInfo = omnibusResult.data.topics?.[topicIndex] ?? null;
			if (
				topicInfo &&
				Array.isArray(topicInfo.block_ids) &&
				topicInfo.block_ids.length > 0
			) {
				topicBlockIds = topicInfo.block_ids;
			}
		}
		// Omnibus enrichment is best-effort — the reform itself still renders.
	}

	const allBlocks = data.affected_blocks || [];
	const blocks: AffectedBlock[] = topicBlockIds
		? allBlocks.filter((b) => topicBlockIds?.includes(b.block_id))
		: allBlocks;

	let unifiedDiffHtml: string | null = null;
	if (blocks.length === 0 && data.prev_reform_date && !topicBlockIds) {
		const diffResult = await fetchJson<{ diff?: string }>(
			`${apiBase}/v1/laws/${encodeURIComponent(normId)}/diff?from=${encodeURIComponent(data.prev_reform_date)}&to=${encodeURIComponent(date)}`,
			headers,
		);
		if (diffResult.ok && diffResult.data.diff) {
			unifiedDiffHtml = renderUnifiedDiffHtml(diffResult.data.diff);
		}
	}

	let html: string;
	try {
		// renderReformContent can throw on a malformed 200 (e.g. missing
		// `law`/`reform`); fetchJson only guards network/parse, not shape.
		const { contentHtml, title, seoTitle, description } = renderReformContent(
			data,
			{
				topicInfo,
				topicBlockIds,
				blocks,
				unifiedDiffHtml,
			},
		);

		const shellRes = await env.ASSETS.fetch(
			new URL(SHELL_PATH, url).toString(),
		);
		if (!shellRes.ok) return { ok: false, status: 200 };
		const shellHtml = await shellRes.text();

		const injected = injectContent(shellHtml, contentHtml);
		// Couldn't splice the content in (shell markup changed) → fail safe:
		// serve the plain noindex shell instead of a noindex-stripped skeleton.
		if (injected === null) return { ok: false, status: 200 };

		// Canonical intentionally omits `from`/`topic` — those are navigation
		// context, not a distinct piece of content, and would otherwise create
		// duplicate-content variants of the same reform for search engines.
		const canonicalPath = reformCanonicalPath(normId, date);

		html = injectMeta(injected, {
			title,
			seoTitle,
			description,
			canonicalPath,
		});
	} catch {
		// Any render/splice error → serve the static shell (noindex) instead of
		// a bare 500. The fall-through path resolves status 200 == the shell.
		return { ok: false, status: 200 };
	}

	return new Response(html, {
		status: 200,
		headers: {
			"content-type": "text/html; charset=utf-8",
			// A reform is immutable once published — cache aggressively. The
			// deploy pipeline purges the CF zone on every deploy, so a
			// reprocessed reform (rare) still refreshes promptly.
			"cache-control": "public, s-maxage=7776000, stale-while-revalidate=86400",
		},
	});
}

/**
 * `/leyes/<id>/texto/` — the full consolidated text of a law.
 *
 * There is no static file for it: this fetches the static shell
 * (`/leyes/texto/`, the site chrome + CSS + TOC scripts) and the region HTML
 * the API renders (law text with each article's AI summary baked in), splices
 * them and returns the result. See lib/texto-render.ts for why, and for why the
 * splice streams instead of building one string.
 *
 * Failure behaviour, deliberately none of it a dead end:
 * - shell marker gone (someone edited the shell) → fall through to ASSETS (404)
 * - unknown norm id (API 404) → the site's 404 page
 * - API down/5xx → 200 with a short region that links to the law page and to
 *   the official BOE text, `no-store` so the outage isn't cached for a day
 */
async function renderTextoResponse(
	request: Request,
	env: Env,
	url: URL,
	id: string,
): Promise<Response> {
	const shellUrl = new URL(TEXTO_SHELL_PATH, url).toString();
	const shellRes = await env.ASSETS.fetch(shellUrl);
	const parts = shellRes.ok ? splitTextoShell(await shellRes.text()) : null;
	// No shell, or its `#texto-content` marker changed: let ASSETS answer.
	if (!parts) return env.ASSETS.fetch(request);

	const apiBase = env.PUBLIC_API_URL || DEFAULT_API_BASE;
	const headers: HeadersInit = env.API_BYPASS_KEY
		? { "x-api-key": env.API_BYPASS_KEY }
		: {};

	let upstream: Response | null = null;
	try {
		upstream = await fetch(
			`${apiBase}/v1/laws/${encodeURIComponent(id)}/texto`,
			{ headers, signal: AbortSignal.timeout(20000) },
		);
	} catch {
		upstream = null;
	}

	// Unknown norm id: the site's 404 page, not a text page.
	if (upstream?.status === 404) return env.ASSETS.fetch(request);

	if (!upstream?.ok || !upstream.body) {
		// The API is down, restarting or deploying. Serve the page anyway: the
		// reader gets the law's context and the official text in one click, and
		// nothing is cached, so the next visitor retries.
		const head = injectTextoMeta(parts.head, {
			seoTitle: null,
			ogTitle: null,
			description: null,
			canonicalPath: textoCanonicalPath(id),
		});
		return new Response(
			`${head}${renderTextoFailureRegion(id, boeUrl(id))}${parts.tail}`,
			{
				status: 200,
				headers: {
					"content-type": "text/html; charset=utf-8",
					"cache-control": "no-store",
					"x-texto-degraded": "1",
				},
			},
		);
	}

	const responseHeaders = {
		"content-type": "text/html; charset=utf-8",
		// The BOE republishes a consolidated text on working-day mornings and the
		// deploy that follows purges the zone cache (deploy.yml), so a day at the
		// edge is safe: a reform surfaces with the same day's deploy.
		//
		// `?cita=` (the phrase a finding asks the reader to check) is arbitrary
		// user input: caching one entry per value would let anyone fill the
		// edge cache. Those requests are rendered and not stored; the plain
		// page keeps its day of caching.
		"cache-control": url.searchParams.has("cita")
			? "private, no-store"
			: "public, s-maxage=86400, stale-while-revalidate=604800",
		// Intentionally not indexable: the text is the BOE's, our own content is
		// indexed on /leyes/<id>/. The shell's meta says the same; this header
		// also covers a crawler that only looks at headers.
		"x-robots-tag": "noindex, follow",
	};

	// HEAD: same headers, no body — and cancel the upstream stream instead of
	// leaving the API pushing 6 MB into nothing.
	if (request.method === "HEAD") {
		try {
			await upstream.body.cancel();
		} catch {
			// nothing to do: the response is already complete
		}
		return new Response(null, { status: 200, headers: responseHeaders });
	}

	const head = injectTextoMeta(
		parts.head,
		textoMetaFromHeaders(upstream.headers, id),
	);
	return new Response(streamTextoHtml(head, upstream.body, parts.tail), {
		status: 200,
		headers: responseHeaders,
	});
}

export default {
	async fetch(
		request: Request,
		env: Env,
		ctx?: ExecutionContext,
	): Promise<Response> {
		const url = new URL(request.url);

		// Same-origin OpenAPI spec: leyabierta.es/openapi.json, no cross-domain
		// redirect. See openApiResponse() above. GET and HEAD only — anything
		// else (e.g. a stray POST) falls through to the normal handling below,
		// which ultimately 404s it via ASSETS like any other unknown route.
		if (
			url.pathname === "/openapi.json" &&
			(request.method === "GET" || request.method === "HEAD")
		) {
			return openApiResponse(request, env, ctx);
		}

		// Markdown for Agents: honor `Accept: text/markdown` on pages that have
		// a Markdown representation. If we can't produce one, fall through to the
		// normal HTML handling below.
		const wantsMarkdown = prefersMarkdown(request);
		if (wantsMarkdown) {
			const md = await markdownResponse(env, url);
			if (md) return md;
		}

		// Old `?tab=texto` links: our own full-text page now exists.
		// 302, not 301: browsers cache a 301 to a target for good, and this one
		// has already changed once (BOE → our page).
		// Absolute, not a bare path: `Response.redirect()` runs the value through
		// `new URL()` with no base, so workerd throws on a relative target (Bun
		// accepts it, which is why the test passed while production answered 500).
		const textTab = legacyTextTabRedirect(url);
		if (textTab)
			return Response.redirect(new URL(textTab, url).toString(), 302);

		// Full text of a law: no static file, rendered at request time from the
		// shell + the API's region HTML (lib/texto-render.ts).
		const textoId = parseTextoPath(url.pathname);
		if (textoId && (request.method === "GET" || request.method === "HEAD")) {
			return renderTextoResponse(request, env, url, textoId);
		}

		if (url.pathname.startsWith(REFORM_PATH_PREFIX)) {
			const result = await renderReformResponse(env, url);
			if (result instanceof Response) return result;

			// Missing params or API failure (404/upstream error) → serve the
			// static shell as-is (keeps its `noindex`, lets the existing
			// client-side fetch script take over), mirroring the resolved
			// status onto the response.
			//
			// Always request SHELL_PATH explicitly, never the inbound request:
			// path-form URLs (/cambios/reforma/<id>/<date>/) have no asset of
			// their own, so forwarding the request would 404 the fallback and
			// hand crawlers a hard 404 for a reform that merely failed to
			// render. The shell is the one asset that exists for every reform.
			const shellRes = await env.ASSETS.fetch(
				new Request(new URL(SHELL_PATH, url).toString(), {
					headers: request.headers,
				}),
			);
			if (result.status === shellRes.status) return shellRes;
			return new Response(shellRes.body, {
				status: result.status,
				statusText: shellRes.statusText,
				headers: shellRes.headers,
			});
		}

		const assetRes = await env.ASSETS.fetch(request);
		// Agent-friendly 404: an agent asking for Markdown on a path that
		// doesn't exist gets a Markdown 404 (parseable, with a way back into
		// the site) instead of the HTML error page.
		if (wantsMarkdown && assetRes.status === 404) {
			return markdownNotFound(url);
		}
		return assetRes;
	},
};
