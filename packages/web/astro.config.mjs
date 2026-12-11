import react from "@astrojs/react";
import { defineConfig } from "astro/config";

export default defineConfig({
	// NOT enabled: experimental.parallelPrerender. It works — but not on CI, which
	// is the only machine whose build time we care about. Measured 2026-12-11,
	// 12.5k law pages, astro reported total:
	//
	//   GitHub runner   sequential (concurrency 4)   52 s   <- ships
	//   GitHub runner   workers 4 x concurrency 4    59 s
	//   GitHub runner   workers 4 x concurrency 1    63 s
	//   16-core Mac     sequential (concurrency 4) 40.7 s
	//   16-core Mac     workers 4 x concurrency 4  14.3 s   <- 2.8x, real
	//   16-core Mac     workers 4 x concurrency 1  22.5 s
	//
	// The runner's direction is unambiguous and gets worse as oversubscription is
	// removed, so it is not contention: that machine gives this build about one
	// core of real throughput, and threads only add the per-worker startup (the
	// page module's top-level work runs in every worker: both manifests and the
	// lastmod state). It also costs the --timings report, which interleaved
	// worker output keeps out of the CI log. Keep it for local builds if you like
	// the 2.8x; do not re-test it on CI expecting a win.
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
