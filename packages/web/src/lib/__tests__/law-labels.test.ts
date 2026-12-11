import { describe, expect, test } from "bun:test";
import { boeUrl, lawTextPath } from "../law-labels.ts";

describe("boeUrl", () => {
	test("links to the consolidated text on the BOE", () => {
		expect(boeUrl("BOE-A-1978-31229")).toBe(
			"https://www.boe.es/buscar/act.php?id=BOE-A-1978-31229",
		);
		expect(boeUrl("DOGC-f-2019-90497")).toBe(
			"https://www.boe.es/buscar/act.php?id=DOGC-f-2019-90497",
		);
	});

	test("deep-links an article by its BOE block id", () => {
		expect(boeUrl("BOE-A-1889-4763", "art1019")).toBe(
			"https://www.boe.es/buscar/act.php?id=BOE-A-1889-4763#art1019",
		);
		expect(boeUrl("BOE-A-2015-11430", "dadecimosexta")).toBe(
			"https://www.boe.es/buscar/act.php?id=BOE-A-2015-11430#dadecimosexta",
		);
	});

	test("no block id → the law without an anchor", () => {
		expect(boeUrl("BOE-A-2015-11430", null)).toBe(
			"https://www.boe.es/buscar/act.php?id=BOE-A-2015-11430",
		);
		expect(boeUrl("BOE-A-2015-11430", "")).toBe(
			"https://www.boe.es/buscar/act.php?id=BOE-A-2015-11430",
		);
	});
});

describe("lawTextPath", () => {
	// The page is rendered at request time by the API behind the Worker, so the
	// path exists for every law: it never depends on a build flag.
	test("always points at the law's text page", () => {
		expect(lawTextPath("BOE-A-1978-31229")).toBe(
			"/leyes/BOE-A-1978-31229/texto/",
		);
		expect(lawTextPath("BOE-A-1978-31229", null)).toBe(
			"/leyes/BOE-A-1978-31229/texto/",
		);
		expect(lawTextPath("BOE-A-1978-31229", "")).toBe(
			"/leyes/BOE-A-1978-31229/texto/",
		);
	});

	test("appends the article anchor the text page renders", () => {
		expect(lawTextPath("BOE-A-1978-31229", "articulo-14")).toBe(
			"/leyes/BOE-A-1978-31229/texto/#articulo-14",
		);
	});

	test("encodes the id, like boeUrl does", () => {
		expect(lawTextPath("BOE A/2024 1")).toBe(
			"/leyes/BOE%20A%2F2024%201/texto/",
		);
	});
});
