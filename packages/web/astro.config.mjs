import react from "@astrojs/react";
import { defineConfig } from "astro/config";

export default defineConfig({
	// Renders static pages on worker threads. Rendering is 83% of the build and
	// ran on one thread; measured locally with both build manifests present (the
	// CI regime — no per-page API calls), 12,447 pages:
	//
	//   sequential (main, build.concurrency 4)   40.68 s   render 28.81 s
	//   workers 4 x build.concurrency 4          14.29 s   render  9.65 s
	//   workers 4 x build.concurrency 1          22.53 s   render 14.79 s
	//
	// CI is different: the first attempt there (workers 4 x concurrency 4, i.e.
	// 16 pages in flight on a 4-vCPU runner) came out ~59 s against 52 s
	// sequential. That is oversubscription — each worker also re-runs the page
	// module's top-level work (the lastmod state loads once per worker). Hence
	// concurrency 1 below: 4 pages in flight, one per worker, the same total
	// parallelism the sequential build had. If CI still shows no gain, the runner
	// cannot give this build more than one core and the flag should go.
	experimental: { parallelPrerender: { workers: 4 } },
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
		// One page per worker under parallelPrerender (see above); 4 x 4 = 16 in
		// flight was what oversubscribed the 4-vCPU CI runner.
		concurrency: 1,
	},
});
