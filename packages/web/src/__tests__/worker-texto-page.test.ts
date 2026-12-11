// `/leyes/<id>/texto/` is rendered at request time: a static shell from ASSETS
// plus the region HTML the API renders, spliced and streamed (see
// src/lib/texto-render.ts). One page per law would be ~12.4k extra files and
// the Workers Free plan caps a deploy at 20,000 assets — the reason the feature
// was switched off in #183. These tests pin the contract with the API (headers,
// splicing, streaming) because `wrangler dev` can't stand in for it: it needs
// the real API and the 12k-file dist.
import { afterEach, describe, expect, test } from "bun:test";
import {
	injectTextoMeta,
	parseTextoPath,
	splitTextoShell,
	streamTextoHtml,
	textoMetaFromHeaders,
} from "../lib/texto-render.ts";
import worker, { type Env } from "../worker/index.ts";

const SHELL = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8" />
<meta name="description" content="Texto consolidado de una ley, tal como lo publica el BOE." />
<meta name="robots" content="noindex, follow" />
<link rel="icon" type="image/png" href="/favicon-light.png" />
<title>Texto completo — Ley Abierta</title>
<meta property="og:title" content="Texto completo — Ley Abierta" />
<meta property="og:description" content="x" />
<meta property="og:url" content="https://leyabierta.es/leyes/texto/" />
<meta name="twitter:title" content="x" />
<meta name="twitter:description" content="x" />
</head><body><div id="texto-content"><p class="texto-placeholder">Cargando…</p></div></body></html>`;

const REGION = `<a href="/leyes/BOE-A-1889-4763/" class="back-link">&larr; Resumen de la ley</a>
<div class="law-header"><div class="law-kicker">Texto completo · Ley · En vigor</div><h1 class="law-title">Código Civil</h1></div>
<div class="texto-layout"><nav class="toc" id="toc"><div class="toc-list" id="toc-list"></div></nav>
<div class="law-content"><h3 id="articulo-1">Artículo 1</h3><p>Texto del artículo uno.</p></div></div>`;

/** ASSETS stub: the shell for the shell path, 404 for anything else. */
const assets = {
	fetch: async (input: Request | string) => {
		const url = typeof input === "string" ? input : input.url;
		if (url.endsWith("/leyes/texto/")) {
			return new Response(SHELL, {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		}
		return new Response("<h1>No encontrada</h1>", {
			status: 404,
			headers: { "content-type": "text/html" },
		});
	},
} as unknown as Fetcher;

const env: Env = { ASSETS: assets, PUBLIC_API_URL: "https://api.test" };

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

function stubApi(
	status: number,
	body: string = REGION,
	headers: Record<string, string> = {},
) {
	globalThis.fetch = (async () =>
		new Response(body, {
			status,
			headers: { "content-type": "text/html; charset=utf-8", ...headers },
		})) as unknown as typeof fetch;
}

const metaHeaders = {
	"x-texto-seo-title": encodeURIComponent("Texto completo — Código Civil"),
	"x-texto-og-title": encodeURIComponent("Texto completo — Código Civil"),
	"x-texto-description": encodeURIComponent(
		"Texto consolidado del Código Civil, tal como lo publica el BOE, con un resumen en lenguaje sencillo junto a cada artículo.",
	),
};

const get = (path: string, init?: RequestInit) =>
	worker.fetch(new Request(`https://leyabierta.es${path}`, init), env);

describe("parseTextoPath", () => {
	test("accepts the path with and without the trailing slash", () => {
		expect(parseTextoPath("/leyes/BOE-A-1889-4763/texto/")).toBe(
			"BOE-A-1889-4763",
		);
		expect(parseTextoPath("/leyes/BOE-A-1889-4763/texto")).toBe(
			"BOE-A-1889-4763",
		);
	});

	test("ignores the law page, the shell and other laws' sub-pages", () => {
		expect(parseTextoPath("/leyes/BOE-A-1889-4763/")).toBeNull();
		expect(parseTextoPath("/leyes/texto/")).toBeNull();
		expect(parseTextoPath("/leyes/BOE-A-1889-4763/diff/")).toBeNull();
	});

	test("malformed percent-encoding is null, not a 500", () => {
		expect(parseTextoPath("/leyes/%E0/texto/")).toBeNull();
	});
});

describe("splitTextoShell", () => {
	test("cuts right after the container's opening tag", () => {
		const parts = splitTextoShell(SHELL);
		expect(parts).not.toBeNull();
		expect(parts!.head.endsWith('<div id="texto-content">')).toBe(true);
		expect(parts!.tail.startsWith("</div>")).toBe(true);
	});

	test("a changed shell is null, so the caller serves it untouched", () => {
		expect(splitTextoShell("<html><body>hola</body></html>")).toBeNull();
	});

	test("a nested element inside the container does not cut it short", () => {
		const nested = SHELL.replace(
			'<p class="texto-placeholder">Cargando…</p>',
			'<div class="texto-placeholder"><p>Cargando…</p></div>',
		);
		expect(nested).not.toBe(SHELL);
		const parts = splitTextoShell(nested);
		expect(parts).not.toBeNull();
		// The head is the shell up to the container's opening tag; the tail starts
		// at the CONTAINER's close, so a nested `</div>` no longer ends up in it.
		expect(parts!.head.endsWith('<div id="texto-content">')).toBe(true);
		expect(parts!.tail).toBe("</div></body></html>");
	});
});

describe("injectTextoMeta", () => {
	const parts = splitTextoShell(SHELL)!;
	const meta = {
		seoTitle: "Texto completo — Código Civil",
		ogTitle: "Texto completo — Código Civil",
		description: "Texto consolidado del Código Civil.",
		canonicalPath: "/leyes/BOE-A-1889-4763/texto/",
	};

	test("rewrites title, description, OG/Twitter and adds the canonical", () => {
		const head = injectTextoMeta(parts.head, meta);
		expect(head).toContain("<title>Texto completo — Código Civil</title>");
		expect(head).toContain('content="Texto consolidado del Código Civil."');
		expect(head).toContain(
			'<link rel="canonical" href="https://leyabierta.es/leyes/BOE-A-1889-4763/texto/" />',
		);
		expect(head).toContain(
			'<meta property="og:url" content="https://leyabierta.es/leyes/BOE-A-1889-4763/texto/" />',
		);
		expect(head).toContain('content="Texto completo — Código Civil"');
	});

	test("never removes the noindex: this page is not for search engines", () => {
		expect(injectTextoMeta(parts.head, meta)).toContain(
			'<meta name="robots" content="noindex, follow" />',
		);
	});

	test("`$` in a title survives (replacer functions, not replacement strings)", () => {
		const head = injectTextoMeta(parts.head, {
			...meta,
			seoTitle: "Ley 5/2020 $& 25 €",
			ogTitle: "Ley 5/2020 $& 25 €",
		});
		expect(head).toContain("<title>Ley 5/2020 $&amp; 25 €</title>");
	});

	test("missing headers leave the shell's own values alone", () => {
		const head = injectTextoMeta(parts.head, {
			seoTitle: null,
			ogTitle: null,
			description: null,
			canonicalPath: "/leyes/BOE-A-1889-4763/texto/",
		});
		expect(head).toContain("<title>Texto completo — Ley Abierta</title>");
		expect(head).toContain(
			'href="https://leyabierta.es/leyes/BOE-A-1889-4763/texto/"',
		);
	});
});

describe("textoMetaFromHeaders", () => {
	test("percent-decodes the API's headers", () => {
		const meta = textoMetaFromHeaders(
			new Headers(metaHeaders),
			"BOE-A-1889-4763",
		);
		expect(meta.seoTitle).toBe("Texto completo — Código Civil");
		expect(meta.description).toContain("Código Civil");
		expect(meta.canonicalPath).toBe("/leyes/BOE-A-1889-4763/texto/");
	});

	test("no headers at all → nulls, not throw", () => {
		const meta = textoMetaFromHeaders(new Headers(), "BOE-A-1889-4763");
		expect(meta.seoTitle).toBeNull();
		expect(meta.ogTitle).toBeNull();
		expect(meta.description).toBeNull();
	});
});

describe("streamTextoHtml", () => {
	async function collect(stream: ReadableStream<Uint8Array>): Promise<string> {
		return await new Response(stream).text();
	}

	test("head + body + tail, in that order", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("<p>ley</p>"));
				controller.close();
			},
		});
		expect(await collect(streamTextoHtml("<head>", body, "</body>"))).toBe(
			"<head><p>ley</p></body>",
		);
	});

	test("an empty upstream body still closes the document", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.close();
			},
		});
		expect(await collect(streamTextoHtml("<a>", body, "</a>"))).toBe("<a></a>");
	});
});

describe("worker /leyes/<id>/texto/", () => {
	test("renders the region into the shell, with a per-law head", async () => {
		stubApi(200, REGION, metaHeaders);
		const res = await get("/leyes/BOE-A-1889-4763/texto/");
		expect(res.status).toBe(200);
		const html = await res.text();

		// The legal text and its AI summaries arrive from the API...
		expect(html).toContain('<h1 class="law-title">Código Civil</h1>');
		expect(html).toContain('<div class="law-content">');
		// ...inside the shell, replacing the placeholder.
		expect(html).not.toContain("texto-placeholder");
		expect(html).toContain("<title>Texto completo — Código Civil</title>");
		expect(html).toContain(
			'<link rel="canonical" href="https://leyabierta.es/leyes/BOE-A-1889-4763/texto/" />',
		);
		// Still not indexable, at any layer.
		expect(html).toContain('name="robots" content="noindex, follow"');
		expect(res.headers.get("x-robots-tag")).toBe("noindex, follow");
		expect(res.headers.get("cache-control")).toContain("s-maxage=86400");
	});

	test("`?cita=` no se guarda en la caché del edge", async () => {
		stubApi(200, REGION, metaHeaders);
		const res = await get(
			"/leyes/BOE-A-1889-4763/texto/?cita=art%C3%ADculo%201.1.3",
		);
		expect(res.status).toBe(200);
		// La frase viene de la URL: una entrada de caché por valor dejaría a
		// cualquiera llenar el edge.
		expect(res.headers.get("cache-control")).toBe("private, no-store");
		expect(await res.text()).toContain(
			'<h1 class="law-title">Código Civil</h1>',
		);
	});

	test("HEAD returns the same headers and no body", async () => {
		stubApi(200, REGION, metaHeaders);
		const res = await get("/leyes/BOE-A-1889-4763/texto/", { method: "HEAD" });
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/html");
		expect(await res.text()).toBe("");
	});

	test("an unknown law is a 404, not an empty text page", async () => {
		stubApi(404, "<h1>No encontrada</h1>");
		const res = await get("/leyes/BOE-A-9999-9999/texto/");
		expect(res.status).toBe(404);
	});

	test("API down: a page that still gets you to the text, never cached", async () => {
		globalThis.fetch = (async () => {
			throw new Error("ECONNREFUSED");
		}) as unknown as typeof fetch;
		const res = await get("/leyes/BOE-A-1889-4763/texto/");
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain("texto oficial del BOE");
		expect(html).toContain(
			"https://www.boe.es/buscar/act.php?id=BOE-A-1889-4763",
		);
		expect(html).toContain('href="/leyes/BOE-A-1889-4763/"');
		expect(res.headers.get("cache-control")).toBe("no-store");
	});

	test("`?tab=texto` forwards to our own text page", async () => {
		const res = await get("/leyes/BOE-A-1889-4763/?tab=texto", {
			redirect: "manual",
		});
		expect(res.status).toBe(302);
		// Absolute: `Response.redirect()` resolves the value with `new URL()` and no
		// base, so a relative target throws in workerd (a 500 in production).
		expect(res.headers.get("location")).toBe(
			"https://leyabierta.es/leyes/BOE-A-1889-4763/texto/",
		);
	});
});
