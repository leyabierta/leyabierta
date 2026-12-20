#!/usr/bin/env node
// TypeScript 7 has no JS API, and `astro check` (through Volar) needs one, so
// `typescript` stays on 6 at the root and the native compiler lives here.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const pkg = createRequire(import.meta.url).resolve("typescript/package.json");
const r = spawnSync(
	process.execPath,
	[join(dirname(pkg), "bin/tsc"), ...process.argv.slice(2)],
	{ stdio: "inherit" },
);
if (r.error) throw r.error;
if (r.signal) console.error(`tsgo killed by ${r.signal}`);
process.exit(r.status ?? 1);
