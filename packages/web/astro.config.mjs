import react from "@astrojs/react";
import { defineConfig } from "astro/config";

export default defineConfig({
	// NOT enabled: experimental.parallelPrerender. Measured 2026-12-11 on the CI
	// runner, 12,507 law pages, astro build wall time: main/7.1.1 58.18 s, 7.5.0
	// with parallelPrerender workers:4 ~59 s. No gain — on four cores the render
	// phase is not CPU-starved, and each worker re-loads the ~100 MB article
	// summaries manifest, which eats what the extra threads win. It also costs
	// the two diagnostics this PR adds: workers interleave stdout, so the
	// progress counter in build-with-progress.sh undercounts (7,774 of 12,507)
	// and the --timings table never reaches the log. It does help local builds,
	// which are network-bound (one API call per page when no manifest is
	// present): 5m18s -> 1m08s. Re-test for local dev, not for CI.
	integrations: [react()],
	site: "https://leyabierta.es",
	vite: {
		envDir: "../..",
		// NOTE: the old `entities → …/esm/index.js` alias was removed on the Astro
		// 7 upgrade — it broke subpath imports (`entities/decode` in htmlparser2)
		// under the new rolldown bundler ("Not a directory"). Modern resolution
		// handles the `entities` package exports natively, no alias needed.
	},
	server: { port: Number(process.env.PORT) || 3000 },
	// Pure static build — no adapter. All ~12k law pages plus every other route
	// are prebuilt to dist/ at `astro build` time. The reforma detail page
	// (/cambios/reforma/) is a static client-rendered shell here; a standalone
	// Cloudflare Worker in front (src/worker/index.ts) intercepts requests to
	// that path with `?id&date` and injects server-rendered content into the
	// shell before serving it, without needing an Astro SSR adapter (whose
	// workerd prerenderer can't do fs reads at render time — that's why it
	// only built 81/12k pages when we tried it).
	output: "static",
	trailingSlash: "always",
	build: {
		concurrency: 4,
	},
});
