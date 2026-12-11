/**
 * The full-text page `/leyes/<id>/texto/`, rendered at request time.
 *
 * Why this is not a static page (2026-12): one Astro page per law is ~12.4k
 * extra files in the deploy, and the Workers Free plan caps a version at
 * 20,000 static assets (that is what forced `/texto/` behind
 * `BUILD_TEXT_PAGES`, i.e. switched the whole feature off, in #183). Instead:
 *
 *   browser → Worker (this module) → ASSETS: the static shell `/leyes/texto/`
 *                                  → API: `/v1/laws/<id>/texto` (the region HTML,
 *                                    rendered in Bun with the shared law-text
 *                                    renderer, so identical output to the page
 *                                    that used to be built at deploy time)
 *
 * The Worker splices the two and serves the result with edge caching, so a
 * cold request costs one API call per law per datacentre and nothing else.
 *
 * The splice is deliberately STREAMING (head + upstream body + tail, one chunk
 * at a time): the biggest law in the corpus is a 6.4 MB Markdown file, and
 * building that response as a single string would burn the Workers Free plan's
 * 10 ms CPU budget. Nothing here concatenates the legal text.
 *
 * The page is `noindex, follow` (the text itself is the BOE's — our own content
 * is indexed on `/leyes/<id>/`), excluded from every sitemap, and disallowed in
 * robots.txt: ~12.4k crawlable pages that can never rank would only spend our
 * crawl and request budgets.
 */

import { ensureMetaDescription } from "./meta-description.ts";

export const SITE_URL = "https://leyabierta.es";

/** Static shell that the Worker fills in. Never linked from anywhere.
 *
 * NOT under an underscore-prefixed directory: Astro's router silently ignores
 * every route whose path starts with `_`, and the shell would then 404 in
 * production the same way it did in dev. */
export const TEXTO_SHELL_PATH = "/leyes/texto/";

/**
 * Container in the shell whose inner HTML is replaced. Whatever sits inside it
 * is a placeholder the Worker discards, and it may nest elements:
 * `findContainerClose` tracks depth to locate the container's own `</div>`.
 */
export const TEXTO_CONTENT_MARKER = '<div id="texto-content">';

const TEXTO_PATH_RE = /^\/leyes\/([^/]+)\/texto\/?$/;

/**
 * Law id of a text-page path, or null when the path is not one.
 * `/leyes/<id>/texto` and `/leyes/<id>/texto/` are the same page.
 */
export function parseTextoPath(pathname: string): string | null {
	const match = TEXTO_PATH_RE.exec(pathname);
	if (!match) return null;
	try {
		const id = decodeURIComponent(match[1]!);
		return id || null;
	} catch {
		return null; // malformed percent-encoding
	}
}

/** Canonical page path for a text page (what goes in `<link rel="canonical">`). */
export function textoCanonicalPath(id: string): string {
	return `/leyes/${encodeURIComponent(id)}/texto/`;
}

/**
 * End of the `#texto-content` container: the matching `</div>`, counting
 * nested `<div>`s. `from` is right after the marker, i.e. still inside the
 * container's own opening tag, so that tag is not counted and depth 0 is the
 * container itself. Avoids the trap of taking the first `</div>` — which a
 * nested element inside the placeholder would turn into a truncated page.
 */
function findContainerClose(html: string, from: number): number {
	let depth = 0;
	let i = from;
	for (;;) {
		const open = html.indexOf("<div", i);
		const close = html.indexOf("</div>", i);
		if (close === -1) return -1;
		if (open !== -1 && open < close) {
			depth++;
			i = open + 4;
			continue;
		}
		if (depth === 0) return close;
		depth--;
		i = close + 6;
	}
}

/**
 * Split the shell at its content container: `head` ends right after the
 * container's opening tag, `tail` starts at its closing `</div>`. Returns null
 * when the marker is gone (shell markup changed) — the caller must then serve
 * the plain noindex shell rather than a half-spliced page.
 */
export function splitTextoShell(
	shellHtml: string,
): { head: string; tail: string } | null {
	const marker = shellHtml.indexOf(TEXTO_CONTENT_MARKER);
	if (marker === -1) return null;
	const contentStart = marker + TEXTO_CONTENT_MARKER.length;
	const close = findContainerClose(shellHtml, contentStart);
	if (close === -1) return null;
	return {
		head: shellHtml.slice(0, contentStart),
		tail: shellHtml.slice(close),
	};
}

/** Per-law head data, as the API sends it in `x-texto-*` headers. */
export interface TextoMeta {
	seoTitle: string | null;
	ogTitle: string | null;
	description: string | null;
	canonicalPath: string;
}

/**
 * Read `x-texto-*` from the API response. Values are percent-encoded because
 * HTTP header values are ASCII and the titles are Spanish. A missing header
 * becomes null (the shell's own value stays), never a broken page.
 */
export function textoMetaFromHeaders(headers: Headers, id: string): TextoMeta {
	const pick = (name: string): string | null => {
		const raw = headers.get(name);
		if (!raw) return null;
		try {
			return decodeURIComponent(raw);
		} catch {
			return null;
		}
	};
	return {
		seoTitle: pick("x-texto-seo-title"),
		ogTitle: pick("x-texto-og-title"),
		description: pick("x-texto-description"),
		canonicalPath: textoCanonicalPath(id),
	};
}

function escapeAttr(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/**
 * Rewrite the shell's `<head>` for this law: title, description, OG/Twitter,
 * canonical (inserted — the shell has none) and `og:url`.
 *
 * Every rewrite uses a REPLACER FUNCTION: in `String.replace` a `$` in the
 * replacement string is special (`$&`, `$1`, `$'`…) and law titles contain
 * `$` rarely but descriptions can.
 *
 * Unlike the reform page this NEVER removes `noindex`: the text page is
 * intentionally not indexable, at any point of its life.
 */
export function injectTextoMeta(head: string, meta: TextoMeta): string {
	let html = head;

	if (meta.seoTitle) {
		const seoTitle = escapeAttr(meta.seoTitle);
		html = html.replace(
			/<title>[^<]*<\/title>/,
			() => `<title>${seoTitle}</title>`,
		);
	}

	const description = meta.description
		? ensureMetaDescription(meta.description)
		: null;
	if (description) {
		const desc = escapeAttr(description);
		html = html.replace(
			/<meta name="description" content="[^"]*"\s*\/?>/,
			() => `<meta name="description" content="${desc}" />`,
		);
		html = html.replace(
			/<meta property="og:description" content="[^"]*"\s*\/?>/,
			() => `<meta property="og:description" content="${desc}" />`,
		);
		html = html.replace(
			/<meta name="twitter:description" content="[^"]*"\s*\/?>/,
			() => `<meta name="twitter:description" content="${desc}" />`,
		);
	}

	const ogTitle = meta.ogTitle ?? meta.seoTitle;
	if (ogTitle) {
		const title = escapeAttr(ogTitle);
		html = html.replace(
			/<meta property="og:title" content="[^"]*"\s*\/?>/,
			() => `<meta property="og:title" content="${title}" />`,
		);
		html = html.replace(
			/<meta name="twitter:title" content="[^"]*"\s*\/?>/,
			() => `<meta name="twitter:title" content="${title}" />`,
		);
	}

	const canonicalHref = escapeAttr(`${SITE_URL}${meta.canonicalPath}`);
	html = html.replace(
		/<meta property="og:url" content="[^"]*"\s*\/?>/,
		() => `<meta property="og:url" content="${canonicalHref}" />`,
	);
	if (html.includes('<link rel="canonical"')) {
		html = html.replace(
			/<link rel="canonical" href="[^"]*"\s*\/?>/,
			() => `<link rel="canonical" href="${canonicalHref}" />`,
		);
	} else {
		html = html.replace(
			'<link rel="icon"',
			() =>
				`<link rel="canonical" href="${canonicalHref}" />\n\t<link rel="icon"`,
		);
	}

	return html;
}

/**
 * Content shown when the API can't produce the text (down, 5xx, deploy in
 * progress). A dead end is not acceptable: it links back to the law page and
 * to the official text, which is exactly what the site did before this page
 * existed.
 */
export function renderTextoFailureRegion(id: string, boeHref: string): string {
	const lawPath = `/leyes/${encodeURIComponent(id)}/`;
	return (
		`<a href="${lawPath}" class="back-link">&larr; Resumen de la ley</a>` +
		`<div class="text-intro" role="status">` +
		`<p>No hemos podido cargar el texto completo ahora mismo. ` +
		`Puedes consultarlo en el <a href="${escapeAttr(boeHref)}" target="_blank" rel="noopener">texto oficial del BOE</a> ` +
		`o volver al <a href="${lawPath}">resumen de la ley</a>.</p>` +
		`</div>`
	);
}

/**
 * `head + upstream body + tail` as one stream, chunk by chunk.
 *
 * Pull-based so backpressure reaches the upstream response and a client that
 * disconnects cancels it instead of leaving the API streaming 6 MB into
 * nothing. The tail is enqueued in the same pull where upstream reports
 * `done`, so an empty upstream body still produces a complete document.
 */
export function streamTextoHtml(
	head: string,
	body: ReadableStream<Uint8Array> | null,
	tail: string,
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	let headSent = false;

	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (!headSent) {
				headSent = true;
				controller.enqueue(encoder.encode(head));
				return;
			}
			if (!body) {
				controller.enqueue(encoder.encode(tail));
				controller.close();
				return;
			}
			reader ??= body.getReader();
			const next = await reader.read();
			if (next.done) {
				controller.enqueue(encoder.encode(tail));
				controller.close();
				return;
			}
			controller.enqueue(next.value);
		},
		cancel(reason) {
			return reader?.cancel(reason);
		},
	});
}
