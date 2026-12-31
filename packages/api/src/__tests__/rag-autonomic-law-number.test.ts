/**
 * A regional law named by number and community must resolve to that community's
 * law even when its title does not mention the community. Both the proposal
 * resolver and the analyzer hint resolver share the same rules.
 */

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createSchema } from "@leyabierta/pipeline";
import { resolveNormsByName } from "../services/rag/analyzer.ts";
import { resolveLawName } from "../services/rag/proposed-articles.ts";

function lawDb() {
	const db = new Database(":memory:");
	createSchema(db);
	const norm = db.query(
		`INSERT INTO norms (id, title, short_title, country, jurisdiction, rank, published_at, updated_at, status, department, source_url)
		 VALUES (?, ?, ?, 'es', ?, ?, ?, '2000-01-01', 'vigente', '', ?)`,
	);
	const embedding = db.query(
		"INSERT INTO embeddings (norm_id, block_id, model, vector) VALUES (?, 'a1', 'qwen3-nan', X'00')",
	);
	const add = (
		id: string,
		title: string,
		short: string,
		rank: string,
		jurisdiction = "es",
	) => {
		norm.run(
			id,
			title,
			short,
			jurisdiction,
			rank,
			"2000-01-01",
			`https://www.boe.es/eli/${jurisdiction}/l/2000/01/01/1`,
		);
		embedding.run(id);
	};
	// State law with the reused number, its traps, and the law that only cites it.
	add(
		"BOE-A-2004-21830",
		"Ley 3/2004, de 29 de diciembre, por la que se establecen medidas de lucha contra la morosidad en las operaciones comerciales.",
		"Ley 3/2004",
		"ley",
	);
	add(
		"BOE-A-2004-12010",
		"Real Decreto-ley 3/2004, de 25 de junio, para la racionalización de la regulación del salario mínimo interprofesional.",
		"Real Decreto-ley 3/2004",
		"real_decreto_ley",
	);
	add(
		"BOE-A-2004-21762",
		"Ley Orgánica 3/2004, de 28 de diciembre, por la que se modifica la Ley Orgánica 3/1980, de 22 de abril, del Consejo de Estado.",
		"Ley Orgánica 3/2004",
		"ley_organica",
	);
	add(
		"BOE-A-2010-10708",
		"Ley 15/2010, de 5 de julio, de modificación de la Ley 3/2004, de 29 de diciembre, por la que se establecen medidas de lucha contra la morosidad.",
		"Ley 15/2010",
		"ley",
	);
	// Community laws with the same number; some titles do not name the community.
	add(
		"BOE-A-2004-12770",
		"Ley 3/2004, de 7 de junio, de creación del Instituto Tecnológico para el Control del Medio Marino de Galicia.",
		"Ley 3/2004",
		"ley",
		"es-ga",
	);
	add(
		"BOE-A-2004-99001",
		"Decreto 3/2004, de 1 de enero, de organización administrativa.",
		"Decreto 3/2004",
		"decreto",
		"es-ga",
	);
	add(
		"BOE-A-2005-393",
		"Ley 3/2004, de 23 de noviembre, de montes y ordenación forestal.",
		"Ley 3/2004",
		"ley",
		"es-as",
	);
	add(
		"BOE-A-2004-13469",
		"Ley 3/2004, de 30 de junio, de Ordenación y Fomento de la Calidad de la Edificación.",
		"Ley 3/2004",
		"ley",
		"es-vc",
	);
	add(
		"BOE-A-2005-2358",
		"Ley 13/2004, de 27 de diciembre, de caza de la Comunidad Valenciana.",
		"Ley 13/2004",
		"ley",
		"es-vc",
	);
	add(
		"BOE-A-2011-18152",
		"Ley 3/2004, de 25 de febrero, del Sistema Universitario Vasco.",
		"Ley 3/2004",
		"ley",
		"es-pv",
	);
	add(
		"BOE-A-2019-18152",
		"Ley 11/2019, de 20 de noviembre, de cooperativas del País Vasco.",
		"Ley 11/2019",
		"ley",
		"es-pv",
	);
	add(
		"BOE-A-2004-6642",
		"Ley 3/2004, de 2 de marzo, de creación del Colegio de Ingenieros Técnicos en Informática de las Illes Balears.",
		"Ley 3/2004",
		"ley",
		"es-ib",
	);
	add(
		"BOE-A-2004-19123",
		"Ley 3/2004, de 13 de octubre, de Creación del Consejo de Colegios Profesionales de Agentes de la Propiedad Inmobiliaria de Castilla y León.",
		"Ley 3/2004",
		"ley",
		"es-cl",
	);
	add(
		"BOE-A-2004-99002",
		"Ley 3/2004, de 1 de enero, de ordenación del territorio de Castilla-La Mancha.",
		"Ley 3/2004",
		"ley",
		"es-cm",
	);
	add(
		"BOE-A-2004-99",
		"Ley 3/2004, de 1 de marzo, de caza de Aragón.",
		"Ley 3/2004",
		"ley",
		"es-ar",
	);
	add(
		"BOE-A-2000-323",
		"Ley 1/2000, de 7 de enero, de Enjuiciamiento Civil.",
		"Ley 1/2000",
		"ley",
	);
	add("BOE-A-1889-4763", "Código Civil.", "Código Civil", "decreto");
	// State laws whose own title names a community.
	add(
		"BOE-A-1994-15794",
		"Ley 19/1994, de 6 de julio, de modificación del Régimen Económico y Fiscal de Canarias.",
		"Ley 19/1994",
		"ley",
	);
	add(
		"BOE-A-1981-9564",
		"Ley Orgánica 1/1981, de 6 de abril, de Estatuto de Autonomía para Galicia.",
		"Ley Orgánica 1/1981",
		"ley_organica",
	);
	add(
		"BOE-A-2006-13087",
		"Ley Orgánica 6/2006, de 19 de julio, de Estatuto de Autonomía de Cataluña.",
		"Ley Orgánica 6/2006",
		"ley_organica",
	);
	// State law that a community context must not replace with a community law.
	add(
		"BOE-A-2019-3814",
		"Ley 5/2019, de 15 de marzo, reguladora de los contratos de crédito inmobiliario.",
		"Ley 5/2019",
		"ley",
	);
	add(
		"DOGC-f-2019-90528",
		"Ley 5/2019, de 31 de julio, de la Agencia de Salud Pública de Cataluña y de modificación de la Ley 18/2009, de 22 de octubre, de salud pública.",
		"Ley 5/2019",
		"ley",
		"es-ct",
	);
	// Place name that contains an adjective alias (Gallego), not Galicia.
	add(
		"BOE-A-2001-15558",
		"Ley 13/2001, de 2 de julio, de Creación de la Comarca del Alto Gállego.",
		"Ley 13/2001",
		"ley",
		"es-ar",
	);
	return db;
}

const db = lawDb();
const allIds = db
	.query<{ norm_id: string }, []>("SELECT DISTINCT norm_id FROM embeddings")
	.all()
	.map((r) => r.norm_id);

describe("resolveLawName — number plus community", () => {
	test.each([
		["Ley 3/2004 de Galicia", undefined, "BOE-A-2004-12770"],
		["Ley 3/2004 de Euskadi", undefined, "BOE-A-2011-18152"],
		["Ley 3/2004 del Pais Vasco", undefined, "BOE-A-2011-18152"],
		["Ley 3/2004 de la Comunidad Valenciana", undefined, "BOE-A-2004-13469"],
		["Ley 3/2004 de la Comunitat Valenciana", undefined, "BOE-A-2004-13469"],
		["Ley 3/2004 de Valencia", undefined, "BOE-A-2004-13469"],
		["Ley 3/2004 de Asturias", undefined, "BOE-A-2005-393"],
		["Ley 3/2004 de Baleares", undefined, "BOE-A-2004-6642"],
		["Ley 3/2004 de Illes Balears", undefined, "BOE-A-2004-6642"],
		["Ley 3/2004 de Islas Baleares", undefined, "BOE-A-2004-6642"],
		["Ley 3/2004 de Castilla y Leon", undefined, "BOE-A-2004-19123"],
		["Ley 3/2004 de Castilla-La Mancha", undefined, "BOE-A-2004-99002"],
		["Ley 3/2004 de Castilla La Mancha", undefined, "BOE-A-2004-99002"],
		["Ley 3/2004 de Aragon", undefined, "BOE-A-2004-99"],
		["Ley 3/2004 gallega", undefined, "BOE-A-2004-12770"],
		["Ley gallega 3/2004", undefined, "BOE-A-2004-12770"],
		// A community context keeps the state law; it only adds when no state
		// law fits or the rest of the name points to the community law.
		["Ley 3/2004", "es-ga", "BOE-A-2004-21830"],
		["Ley 3/2004", "es-vc", "BOE-A-2004-21830"],
		["Decreto 3/2004", "es-ga", "BOE-A-2004-99001"],
		[
			"Ley 5/2019 del contrato de crédito inmobiliario",
			"es-ct",
			"BOE-A-2019-3814",
		],
		[
			"Ley 3/2004, de Ordenación y Fomento de la Calidad de la Edificación",
			"es-vc",
			"BOE-A-2004-13469",
		],
	])("%s (%s) → %s", (name, jur, id) =>
		expect(resolveLawName(db, name, jur)).toBe(id),
	);

	test("does not confuse the rank of the norm", () => {
		expect(resolveLawName(db, "Ley Orgánica 3/2004")).toBe("BOE-A-2004-21762");
		expect(resolveLawName(db, "Ley Orgánica 3/2004 de Galicia")).toBe(null);
		expect(resolveLawName(db, "Real Decreto-ley 3/2004")).toBe(
			"BOE-A-2004-12010",
		);
		expect(resolveLawName(db, "Real Decreto-ley 3/2004 de Galicia")).toBe(null);
		expect(resolveLawName(db, "Decreto 3/2004 de Galicia")).toBe(
			"BOE-A-2004-99001",
		);
	});

	test("bare number stays state and another community never leaks", () => {
		expect(resolveLawName(db, "Ley 3/2004")).toBe("BOE-A-2004-21830");
		expect(resolveLawName(db, "Ley 3/2004", "es")).toBe("BOE-A-2004-21830");
		expect(resolveLawName(db, "Ley 15/2010")).toBe("BOE-A-2010-10708");
		expect(resolveLawName(db, "Ley 15/2010 de Galicia")).toBe(null);
		expect(resolveLawName(db, "Ley 3/2004 de Andalucía")).toBe(null);
		expect(resolveLawName(db, "Ley 3/2004 de Cataluña")).toBe(null);
		expect(resolveLawName(db, "Ley 3/2004", "es-an")).toBe("BOE-A-2004-21830");
		expect(resolveLawName(db, "Ley 13/2001 de Galicia")).toBe(null);
		expect(resolveLawName(db, "Ley 3/2004 de Castilla-La Mancha")).toBe(
			"BOE-A-2004-99002",
		);
	});

	test("state laws whose title names a community still resolve", () => {
		const canarias =
			"Ley 19/1994, de 6 de julio, de modificación del Régimen Económico y Fiscal de Canarias";
		expect(resolveLawName(db, canarias)).toBe("BOE-A-1994-15794");
		expect(resolveLawName(db, canarias, "es-ga")).toBe("BOE-A-1994-15794");
		expect(
			resolveLawName(
				db,
				"Ley Orgánica 1/1981, de 6 de abril, de Estatuto de Autonomía para Galicia",
			),
		).toBe("BOE-A-1981-9564");
		expect(resolveLawName(db, "Estatuto de Autonomía de Cataluña")).toBe(
			"BOE-A-2006-13087",
		);
	});

	test("leftover name words must confirm the title", () => {
		expect(resolveLawName(db, "Ley 3/2004, de caza")).toBe(null);
		expect(resolveLawName(db, "Ley 3/2004, de caza de Asturias")).toBe(null);
	});

	test("a place name containing Gállego is not Galicia", () => {
		const title =
			"Ley 13/2001, de 2 de julio, de Creación de la Comarca del Alto Gállego";
		expect(resolveLawName(db, title, "es-ar")).toBe("BOE-A-2001-15558");
		expect(resolveLawName(db, title, "es-ga")).toBe(null);
	});

	test("keeps recognising state laws and names without a number", () => {
		expect(resolveLawName(db, "Ley de Enjuiciamiento Civil")).toBe(
			"BOE-A-2000-323",
		);
		expect(resolveLawName(db, "Ley 1/2000 de Enjuiciamiento Civil")).toBe(
			"BOE-A-2000-323",
		);
		expect(resolveLawName(db, "Código Civil")).toBe("BOE-A-1889-4763");
		expect(resolveLawName(db, "Ley de caza de Aragón")).toBe("BOE-A-2004-99");
	});
});

describe("resolveNormsByName — number plus community", () => {
	test.each([
		["Ley 3/2004 de Galicia", undefined, ["BOE-A-2004-12770"]],
		["Ley 3/2004 Galicia", undefined, ["BOE-A-2004-12770"]],
		["3/2004 Galicia", undefined, ["BOE-A-2004-12770"]],
		["Ley 3/2004 de Asturias", undefined, ["BOE-A-2005-393"]],
		["Ley 3/2004 de Euskadi", undefined, ["BOE-A-2011-18152"]],
		["Ley 3/2004 de la Comunidad Valenciana", undefined, ["BOE-A-2004-13469"]],
		["Ley 3/2004 de Baleares", undefined, ["BOE-A-2004-6642"]],
		["Ley 3/2004 de Castilla y Leon", undefined, ["BOE-A-2004-19123"]],
		["Ley 3/2004 de Castilla La Mancha", undefined, ["BOE-A-2004-99002"]],
		["Ley 3/2004 de Aragon", undefined, ["BOE-A-2004-99"]],
		["Ley 3/2004", undefined, ["BOE-A-2004-21830"]],
		["Ley 3/2004", "es-ga", ["BOE-A-2004-21830", "BOE-A-2004-12770"]],
		["Ley 3/2004", "es-vc", ["BOE-A-2004-21830", "BOE-A-2004-13469"]],
		["Decreto 3/2004", "es-ga", ["BOE-A-2004-99001"]],
		["Decreto 3/2004 de Galicia", undefined, ["BOE-A-2004-99001"]],
		["Ley 15/2010", undefined, ["BOE-A-2010-10708"]],
		[
			"Ley 5/2019 del contrato de crédito inmobiliario",
			"es-ct",
			["BOE-A-2019-3814"],
		],
	])("%s (%s) → %j", (hint, jur, ids) =>
		expect(resolveNormsByName(db, hint, allIds, jur)).toEqual(ids),
	);

	test("returns nothing when the community has no law with that number", () => {
		expect(resolveNormsByName(db, "Ley 3/2004 de Andalucía", allIds)).toEqual(
			[],
		);
		expect(resolveNormsByName(db, "Ley 3/2004", allIds, "es-an")).toEqual([
			"BOE-A-2004-21830",
		]);
		expect(resolveNormsByName(db, "Ley 15/2010 de Galicia", allIds)).toEqual(
			[],
		);
		expect(
			resolveNormsByName(db, "Ley Orgánica 3/2004 de Galicia", allIds),
		).toEqual([]);
		expect(
			resolveNormsByName(db, "Real Decreto-ley 3/2004 de Galicia", allIds),
		).toEqual([]);
	});

	test("state laws whose title names a community still resolve", () => {
		const canarias =
			"Ley 19/1994, de 6 de julio, de modificación del Régimen Económico y Fiscal de Canarias";
		expect(resolveNormsByName(db, canarias, allIds)).toEqual([
			"BOE-A-1994-15794",
		]);
		expect(
			resolveNormsByName(db, "Estatuto de Autonomía de Cataluña", allIds),
		).toContain("BOE-A-2006-13087");
	});

	test("leftover name words must confirm the title", () => {
		expect(resolveNormsByName(db, "Ley 3/2004, de pesca", allIds)).toEqual([]);
		expect(
			resolveNormsByName(db, "Ley 3/2004, de caza de Asturias", allIds),
		).toEqual([]);
	});

	test("a place name containing Gállego is not Galicia", () => {
		const title =
			"Ley 13/2001, de 2 de julio, de Creación de la Comarca del Alto Gállego";
		expect(resolveNormsByName(db, title, allIds, "es-ar")).toEqual([
			"BOE-A-2001-15558",
		]);
		expect(resolveNormsByName(db, title, allIds, "es-ga")).toEqual([]);
	});

	test("understands community aliases in unnumbered hints", () => {
		expect(resolveNormsByName(db, "cooperativas Euskadi", allIds)).toEqual([
			"BOE-A-2019-18152",
		]);
		expect(resolveNormsByName(db, "Ley de caza de Aragon", allIds)).toEqual([
			"BOE-A-2004-99",
		]);
	});
});

describe("names around the number and the community", () => {
	test("official wording around the community is not part of the name", () => {
		for (const name of [
			"Ley 3/2004 de la Xunta de Galicia",
			"Ley autonómica 3/2004 de Galicia",
			"Ley 3/2004 autonómica de Galicia",
		])
			expect(resolveLawName(db, name)).toBe("BOE-A-2004-12770");
	});

	test("two communities are ambiguous", () => {
		expect(resolveLawName(db, "Ley 3/2004 de Galicia y Asturias")).toBe(null);
	});

	test("one word of the title is enough next to the number", () => {
		expect(resolveLawName(db, "Ley 3/2004 morosidad", "es-ga")).toBe(
			"BOE-A-2004-21830",
		);
		expect(resolveNormsByName(db, "Ley 3/2004 morosidad", allIds)).toEqual([
			"BOE-A-2004-21830",
		]);
	});

	test("the hint finds a community's law by number and name, unless the person has another", () => {
		const hint = "Ley 3/2004 montes";
		expect(resolveNormsByName(db, hint, allIds)).toEqual(["BOE-A-2005-393"]);
		expect(resolveNormsByName(db, hint, allIds, "es-ga")).toEqual([]);
		expect(resolveLawName(db, hint)).toBe(null);
	});

	test("titles that name the community come before the rest of its laws", () => {
		expect(resolveNormsByName(db, "caza Comunidad Valenciana", allIds)).toEqual(
			["BOE-A-2005-2358"],
		);
		expect(resolveNormsByName(db, "colegio Illes Balears", allIds)).toEqual([
			"BOE-A-2004-6642",
		]);
	});

	test("adjectives after a capital letter still name the community", () => {
		expect(resolveLawName(db, "Ley de Caza Valenciana")).toBe(
			"BOE-A-2005-2358",
		);
	});
});
