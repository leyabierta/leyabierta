/**
 * Articles the model names must be found in the database under the name people
 * use, made-up ones must disappear, and what is found must reach the answer.
 */

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { createSchema } from "@leyabierta/pipeline";
import {
	articleKey,
	articleLabel,
	refersTo,
} from "../services/rag/article-number.ts";
import {
	findProposedArticles,
	proposeArticles,
	resolveLawName,
} from "../services/rag/proposed-articles.ts";
import { findSupportArticles } from "../services/rag/support-articles.ts";
import { buildEvidence, verifyCitations } from "../services/rag/synthesis.ts";

function lawDb() {
	const db = new Database(":memory:");
	createSchema(db);
	const norm = db.query(
		`INSERT INTO norms (id, title, short_title, country, rank, published_at, updated_at, status, department, source_url)
		 VALUES (?, ?, ?, 'es', ?, ?, ?, 'vigente', '', ?)`,
	);
	const block = db.query(
		"INSERT INTO blocks (norm_id, block_id, block_type, title, position, current_text) VALUES (?, ?, 'precepto', ?, ?, ?)",
	);
	const add = (
		id: string,
		title: string,
		short: string,
		rank: string,
		jurisdiction = "es",
		articles: string[] = [],
	) => {
		norm.run(
			id,
			title,
			short,
			rank,
			"2000-01-01",
			"2000-01-01",
			`https://www.boe.es/eli/${jurisdiction}/l/2000/01/01/1`,
		);
		for (const [i, a] of articles.entries())
			block.run(id, `a${i + 1}`, a, i, `${a}.\n\nTexto de ${a} en ${id}.`);
	};
	add(
		"BOE-A-2000-323",
		"Ley 1/2000, de 7 de enero, de Enjuiciamiento Civil.",
		"Ley 1/2000",
		"ley",
		"es",
		[
			"Artículo 1",
			"Artículo 2",
			"Artículo 3",
			"Artículo 4",
			"Artículo 5",
			"Artículo 24",
		],
	);
	add(
		"BOE-A-1985-14880",
		"Ley 19/1985, de 16 de julio, Cambiaria y del Cheque.",
		"Ley 19/1985",
		"ley",
		"es",
		["Artículo ochenta y siete", "Artículo ochenta y ocho"],
	);
	add(
		"BOE-A-2011-12628",
		"Ley 20/2011, de 21 de julio, del Registro Civil.",
		"Ley 20/2011",
		"ley",
	);
	add(
		"BOE-A-2012-1",
		"Instrucción de 1 de enero de 2012, sobre el Registro Civil.",
		"Instrucción",
		"instruccion",
	);
	add(
		"BOE-A-2004-21830",
		"Ley 3/2004, de 29 de diciembre, por la que se establecen medidas de lucha contra la morosidad en las operaciones comerciales.",
		"Ley 3/2004",
		"ley",
	);
	add(
		"BOE-A-2004-99",
		"Ley 3/2004, de 1 de marzo, de caza de Aragón.",
		"Ley 3/2004",
		"ley",
		"es-ar",
	);
	add(
		"BOE-A-2006-20764",
		"Ley 35/2006, de 28 de noviembre, del Impuesto sobre la Renta de las Personas Físicas y de modificación parcial de las leyes de los Impuestos sobre Sociedades, sobre la Renta de no Residentes y sobre el Patrimonio.",
		"Ley 35/2006",
		"ley",
	);
	add(
		"BOE-A-2020-1",
		"Ley 1/2020, de 1 de enero, por la que se modifica el Impuesto sobre la Renta de las Personas Físicas.",
		"Ley 1/2020",
		"ley",
	);
	return db;
}

describe("article numbers", () => {
	test.each([
		["Artículo ciento cincuenta y siete", "157"],
		["Artículo séptimo.2 — Al propietario", "7.2"],
		["Art 1964", "1964"],
		["Artículo 245 bis", "245 bis"],
		["Artículo 1.902", "1902"],
		["Artículo 5 tercer párrafo", "5"],
		["Artículo 394.2", "394.2"],
	])("%s → %s", (title, key) => expect(articleKey(title)).toBe(key));

	test("an apartado belongs to its article, a longer number does not", () => {
		expect(refersTo("Artículo 394.2", "Artículo 394")).toBe(true);
		expect(refersTo("Artículo 24", "Artículo 2")).toBe(false);
		expect(refersTo("Artículo 1.902", "Artículo 1")).toBe(false);
	});

	test("the evidence names articles by number and keeps other titles", () => {
		expect(articleLabel("Artículo ochenta y ocho")).toBe("Artículo 88");
		expect(articleLabel("Art 87")).toBe("Artículo 87");
		expect(articleLabel("Artículo único")).toBe("Artículo único");
		expect(articleLabel("Disposición final primera")).toBe(
			"Disposición final primera",
		);
	});
});

describe("proposed articles", () => {
	const db = lawDb();

	test.each([
		["Ley de Enjuiciamiento Civil", "BOE-A-2000-323"],
		["Ley 1/2000, de 7 de enero, de Enjuiciamiento Civil", "BOE-A-2000-323"],
		["Ley Cambiaria y del Cheque", "BOE-A-1985-14880"],
		[
			"Ley del Impuesto sobre la Renta de las Personas Físicas",
			"BOE-A-2006-20764",
		],
		["Ley del Registro Civil", "BOE-A-2011-12628"],
		// Two laws share the number: the bare number means the state one.
		["Ley 3/2004", "BOE-A-2004-21830"],
		["Ley de Navegación Espacial", null],
	])("%s → %s", (name, id) => expect(resolveLawName(db, name)).toBe(id));

	test("a law of another community needs its name", () => {
		const hunting = "Ley de caza";
		expect(resolveLawName(db, hunting)).toBe(null);
		expect(resolveLawName(db, hunting, "es-an")).toBe(null);
		expect(resolveLawName(db, hunting, "es-ar")).toBe("BOE-A-2004-99");
		expect(resolveLawName(db, "Ley de caza de Aragón")).toBe("BOE-A-2004-99");
		expect(resolveLawName(db, "Ley de Enjuiciamiento Civil de Aragón")).toBe(
			null,
		);
	});

	test("finds real articles and drops made-up ones", () => {
		const found = findProposedArticles(db, [
			{ law: "Ley Cambiaria y del Cheque", article: "88" },
			{ law: "Ley de Enjuiciamiento Civil", article: "2.1" },
			{ law: "Ley de Enjuiciamiento Civil", article: "9999" },
			{ law: "Ley de Navegación Espacial", article: "1" },
		]);
		expect(found.map((a) => `${a.normId}:${a.blockId}`)).toEqual([
			"BOE-A-1985-14880:a2",
			"BOE-A-2000-323:a2",
		]);
	});

	test("they and the neighbours reach the evidence, without repeats", () => {
		const chosen = findProposedArticles(db, [
			{ law: "Ley 1/2000", article: "3" },
		]);
		const { support, key } = findSupportArticles(db, chosen, [
			{ law: "Ley 1/2000", article: "3" },
			{ law: "Ley 19/1985", article: "88" },
		]);
		expect(support.map((a) => a.blockTitle)).toEqual([
			"Artículo ochenta y ocho",
			"Artículo 2",
			"Artículo 4",
			"Artículo 1",
			"Artículo 5",
		]);
		const { evidenceText } = buildEvidence({
			db,
			articles: chosen,
			support,
			key,
			useTemporal: false,
			streaming: true,
		});
		expect(evidenceText.match(/ARTÍCULO PRINCIPAL/g)).toHaveLength(1);
		expect(evidenceText.split("\n").at(-1)).toEndWith(
			"[BOE-A-2000-323, Artículo 3] [BOE-A-1985-14880, Artículo 88]",
		);
	});
});

describe("proposal call", () => {
	const realFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	test("asks for a tool call and reads its arguments", async () => {
		// biome-ignore lint/suspicious/noExplicitAny: request body under test
		let body: any;
		globalThis.fetch = (async (_url: string, init?: RequestInit) => {
			body = JSON.parse(String(init?.body));
			return Response.json({
				choices: [
					{
						message: {
							tool_calls: [
								{
									function: {
										arguments:
											'{"articulos":[{"ley":"Código Civil","articulo":"1964"}]}',
									},
								},
							],
						},
					},
				],
				usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0 },
			});
		}) as unknown as typeof fetch;
		const { proposals } = await proposeArticles("k", "¿Cuándo prescribe?");
		expect(proposals).toEqual([{ law: "Código Civil", article: "1964" }]);
		expect(body.tool_choice).toBe("required");
		expect(body.provider).toMatchObject({ zdr: true, data_collection: "deny" });
	});

	test("a failed call leaves the search alone and is not retried", async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			return new Response("{}", { status: 500 });
		}) as unknown as typeof fetch;
		expect((await proposeArticles("k", "¿?")).proposals).toEqual([]);
		expect(calls).toBe(1);
	});
});

describe("citations", () => {
	const law = { normId: "BOE-A-2000-323", normTitle: "LEC" };
	const articles = [
		{ ...law, blockId: "a2", blockTitle: "Artículo 2" },
		{ ...law, blockId: "a394__2", blockTitle: "Artículo 394.2 — En caso de" },
		{
			...law,
			blockId: "aochentayocho",
			blockTitle: "Artículo ochenta y ocho",
			text: "Artículo ochenta y ocho.\n\nLas acciones",
		},
	];
	const check = (articleTitle: string) =>
		verifyCitations([{ normId: law.normId, articleTitle }], articles).map(
			(c) => [c.articleTitle, c.verified, c.anchor],
		);

	test("links an apartado, a fragment and a number in words to the article", () => {
		expect(check("Artículo 2.1")).toEqual([
			["Artículo 2.1", true, "articulo-2"],
		]);
		expect(check("Artículo 394.2")).toEqual([
			["Artículo 394.2", true, "articulo-394"],
		]);
		expect(check("Artículo 88")).toEqual([
			["Artículo 88", true, "articulo-ochenta-y-ocho"],
		]);
	});

	test("accepts the whole article when only an apartado is in the evidence", () => {
		expect(check("Artículo 394")).toEqual([
			["Artículo 394", true, "articulo-394"],
		]);
	});

	test("does not take article 24 for article 2", () => {
		expect(check("Artículo 24")[0]![1]).toBe(false);
	});

	test("splits a list", () => {
		expect(check("Artículos 2 y 88").map((c) => c[1])).toEqual([true, true]);
	});
});
