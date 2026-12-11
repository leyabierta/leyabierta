/**
 * Corpus-wide lookup structures shared by every law page.
 *
 * These used to travel in each path's `props` from `getStaticPaths()` — one
 * copy per path, ~12.4k paths. Rendered sequentially that is merely wasteful
 * (the copies share a reference, so the heap only holds one), but with
 * `experimental.parallelPrerender` every path is shipped to a worker thread and
 * the build died with "Worker terminated due to reaching memory limit: JS heap
 * out of memory" at ~12.4k laws while 3k still built (measured 2026-12-11).
 *
 * Building them once per process instead — the prerender worker pulls this
 * module into its own graph, so it builds its own copy — takes them out of the
 * per-path payload entirely.
 *
 * Cost of that trade: `getCollection("laws")` runs once in the main process (in
 * `getStaticPaths`) plus once per prerender worker — 5 reads with
 * `parallelPrerender` on, instead of 1. As of 2026-12-11 that flag is OFF: it
 * showed no gain on CI, see astro.config.mjs for the measurements. The refactor
 * stands on its own — it also stops 12.4k paths from each carrying the corpus
 * indexes.
 */
import { getCollection } from "astro:content";
import { buildLawLinkIndex } from "./findings";

export interface LawIndex {
	/** Every law identifier in the corpus, for `references` link checks. */
	allIds: Set<string>;
	/** Folded short title → law id (findings can link the norm they cite). */
	lawLinks: Map<string, string>;
}

let cached: Promise<LawIndex> | null = null;

/** Memoized per process: the collection is read at most once per build. */
export function getLawIndex(): Promise<LawIndex> {
	cached ??= build();
	return cached;
}

async function build(): Promise<LawIndex> {
	const laws = await getCollection("laws");

	const allIds = new Set<string>();
	// Dedup by identificador: data-integrity invariant, one norm one entry.
	const byId = new Map<string, { id: string; titulo: string }>();
	for (const e of laws) {
		const d = e.data;
		if (allIds.has(d.identificador)) continue;
		allIds.add(d.identificador);
		byId.set(d.identificador, { id: d.identificador, titulo: d.titulo });
	}

	// Título corto → id de la ley, para que un hallazgo pueda enlazar la norma
	// que cita. Solo incluye títulos cortos únicos: dos leyes autonómicas
	// homónimas quedan fuera y se muestran como texto.
	return { allIds, lawLinks: buildLawLinkIndex(byId.values()) };
}
