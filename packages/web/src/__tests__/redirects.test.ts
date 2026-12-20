import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REDIRECTS_PATH = fileURLToPath(
	new URL("../../public/_redirects", import.meta.url),
);
const REDIRECTS = readFileSync(REDIRECTS_PATH, "utf-8");

interface Rule {
	from: string;
	to: string;
	status: number;
}

function parseRedirects(text: string): Rule[] {
	const rules: Rule[] = [];
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length > 0 && !trimmed.startsWith("#")) {
			const parts = trimmed.split(/\s+/);
			rules.push({
				from: parts[0]!,
				to: parts[1]!,
				status: Number(parts[2] ?? 301),
			});
		}
	}
	return rules;
}

const rules = parseRedirects(REDIRECTS);

describe("/_redirects: /laws/ → /leyes/ migration", () => {
	test("trailing-slash variant: /laws/:id/ → /leyes/:id/", () => {
		const rule = rules.find((r) => r.from === "/laws/:id/");
		expect(rule).toBeDefined();
		expect(rule?.to).toBe("/leyes/:id/");
		expect(rule?.status).toBe(301);
	});

	test("bare variant: /laws/:id → /leyes/:id/ (one hop, lands on canonical)", () => {
		const rule = rules.find((r) => r.from === "/laws/:id");
		expect(rule).toBeDefined();
		expect(rule?.to).toBe("/leyes/:id/");
		expect(rule?.status).toBe(301);
	});

	test("no splat rule for /laws/ — would create double-slash for trailing-slash inputs", () => {
		// /laws/* with input /laws/X/ would capture splat=X/ → destination /leyes/X//.
		// Cloudflare normalizes typically, but explicit named-param rules are safer.
		const splat = rules.find((r) => r.from === "/laws/*");
		expect(splat).toBeUndefined();
	});

	test("both /laws/ rules land on /-terminated destination (no 2-hop chain)", () => {
		// trailingSlash: "always" in astro.config means /leyes/X would 301 to /leyes/X/.
		// Both migration rules must land on the canonical /-terminated form directly.
		const rulesByFrom = new Map(rules.map((r) => [r.from, r]));
		for (const from of ["/laws/:id", "/laws/:id/"]) {
			const rule = rulesByFrom.get(from);
			expect(rule?.to.endsWith("/")).toBe(true);
		}
	});
});

describe("/_redirects: bare-path → trailing-slash redirects exist", () => {
	const requiredBareToSlash = [
		["/pregunta", "/pregunta/"],
		["/cambios", "/cambios/"],
		["/leyes", "/leyes/"],
	];

	test.each(requiredBareToSlash)(
		"%s → %s exists",
		(from: string, to: string) => {
			const rule = rules.find((r) => r.from === from);
			expect(rule).toBeDefined();
			expect(rule?.to).toBe(to);
			expect(rule?.status).toBe(301);
		},
	);
});

describe("/_redirects: structural sanity", () => {
	test("all redirect lines parse to valid rules", () => {
		for (const r of rules) {
			expect(r.from.startsWith("/")).toBe(true);
			expect(r.to.startsWith("/")).toBe(true);
			expect([301, 302, 200]).toContain(r.status);
		}
	});

	test("no rule redirects to itself (would create infinite loop)", () => {
		for (const r of rules) {
			expect(r.from).not.toBe(r.to);
		}
	});
});

describe("/_redirects: email alerts removed (2026-09-24)", () => {
	test("every /alertas URL lands on /cambios/para-mi/ in one hop", () => {
		for (const from of ["/alertas", "/alertas/", "/alertas/*"]) {
			const rule = rules.find((r) => r.from === from);
			expect(rule?.to).toBe("/cambios/para-mi/");
			expect(rule?.status).toBe(301);
		}
	});
});
