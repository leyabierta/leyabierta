import { describe, expect, test } from "bun:test";
import {
	buildLawLinkIndex,
	countBases,
	deriveShortTitle,
	isInternalTarget,
	lawLinkFor,
	parseFindingTarget,
	sortFindings,
	splitContext,
} from "../findings.ts";
import type { BuildFinding } from "../manifest.ts";

const finding = (overrides: Partial<BuildFinding>): BuildFinding => ({
	block_id: "a1",
	family: "reference",
	kind: "dangling",
	basis: "structural",
	citation: "artículo 5",
	target: "a:5",
	message: "La referencia no encuentra el bloque.",
	context: "…el artículo 5 de la presente Ley…",
	char_offset: 10,
	block_title: "Artículo 1",
	block_type: "precepto",
	position: 1,
	...overrides,
});

describe("sortFindings", () => {
	test("pone las comprobaciones estructurales antes que las mecánicas", () => {
		const out = sortFindings([
			finding({ kind: "not-in-corpus", basis: "mechanical", char_offset: 1 }),
			finding({ kind: "dangling", char_offset: 90 }),
			finding({ kind: "duplicate", char_offset: 2 }),
			finding({
				kind: "target-derogated",
				basis: "mechanical",
				char_offset: 3,
			}),
		]);
		expect(out.map((f) => f.kind)).toEqual([
			"dangling",
			"duplicate",
			"target-derogated",
			"not-in-corpus",
		]);
	});

	test("dentro del mismo tipo conserva la posición en el texto", () => {
		const out = sortFindings([
			finding({ char_offset: 70 }),
			finding({ char_offset: 20 }),
		]);
		expect(out.map((f) => f.char_offset)).toEqual([20, 70]);
	});
});

describe("countBases", () => {
	test("separa estructurales de mecánicas", () => {
		expect(
			countBases([
				finding({ basis: "structural" }),
				finding({ basis: "mechanical" }),
				finding({ basis: "mechanical" }),
			]),
		).toEqual({ structural: 1, mechanical: 2 });
	});
});

describe("parseFindingTarget", () => {
	test("separa norma y designación", () => {
		expect(parseFindingTarget("Ley 30/1992#a:384")).toEqual({
			shortTitle: "Ley 30/1992",
			designation: "a:384",
		});
	});

	test("una designación interna no lleva norma", () => {
		expect(parseFindingTarget("a:13")).toEqual({
			shortTitle: "a:13",
			designation: null,
		});
		expect(isInternalTarget("a:13")).toBe(true);
		expect(isInternalTarget("Ley 30/1992#a:384")).toBe(false);
	});
});

describe("deriveShortTitle", () => {
	test("toma el título corto del encabezado del BOE", () => {
		expect(
			deriveShortTitle(
				"Ley 30/1992, de 26 de noviembre, de Régimen Jurídico de las Administraciones Públicas",
			),
		).toBe("Ley 30/1992");
		expect(
			deriveShortTitle(
				"Orden HAP/1370/2014, de 25 de julio, por la que se regula el procedimiento",
			),
		).toBe("Orden HAP/1370/2014");
	});

	test("sin número y año no hay título corto", () => {
		expect(deriveShortTitle("Constitución Española")).toBeNull();
		expect(deriveShortTitle("Ley de 17 de julio de 1958")).toBeNull();
	});
});

describe("buildLawLinkIndex", () => {
	test("enlaza el título corto único", () => {
		const links = buildLawLinkIndex([
			{
				id: "BOE-A-1992-26318",
				titulo: "Ley 30/1992, de 26 de noviembre, de…",
			},
		]);
		expect(lawLinkFor(links, "Ley 30/1992")).toBe("BOE-A-1992-26318");
		expect(lawLinkFor(links, "ley 30/1992")).toBe("BOE-A-1992-26318");
	});

	test("dos leyes homónimas no se enlazan", () => {
		const links = buildLawLinkIndex([
			{ id: "BOE-A-1", titulo: "Ley 9/2017, de 8 de noviembre, de contratos" },
			{ id: "BOE-A-2", titulo: "Ley 9/2017, de 3 de agosto, de corridas" },
		]);
		expect(lawLinkFor(links, "Ley 9/2017")).toBeNull();
	});

	test("ignora mayúsculas y acentos al buscar la norma citada", () => {
		const links = buildLawLinkIndex([
			{
				id: "BOE-A-1",
				titulo:
					"Ley Orgánica 3/2018, de 5 de diciembre, de Protección de Datos",
			},
		]);
		expect(lawLinkFor(links, "ley organica 3/2018")).toBe("BOE-A-1");
	});
});

describe("splitContext", () => {
	test("resalta la cita tolerando espacios distintos", () => {
		const parts = splitContext(
			"…los lugares previstos en el artículo 384 de la Ley 30/1992…",
			"el  artículo 384",
		);
		expect(parts.before).toBe("…los lugares previstos en ");
		expect(parts.match).toBe("el artículo 384");
		expect(parts.after).toBe(" de la Ley 30/1992…");
	});

	test("no marca «artículo 3» dentro de «Artículo 3.1.3»", () => {
		// El contexto citaba el 3.1.3 y la tarjeta decía que no existía el 3:
		// el mark caía en el encabezado del artículo que sí existe.
		const parts = splitContext(
			"Artículo 3.1.3 Exención. Los sujetos pasivos…",
			"Artículo 3",
		);
		expect(parts.match).toBeNull();
	});

	test("marca la cita jerárquica completa", () => {
		const parts = splitContext(
			"Artículo 3.1.3 Exención. Los sujetos pasivos…",
			"Artículo 3.1.3",
		);
		expect(parts.before).toBe("");
		expect(parts.match).toBe("Artículo 3.1.3");
		expect(parts.after).toBe(" Exención. Los sujetos pasivos…");
	});

	test("no confunde «artículo 3» con «artículo 3 bis»", () => {
		expect(
			splitContext("el artículo 3 bis de la ley", "artículo 3").match,
		).toBeNull();
	});

	test("si la cita no aparece, devuelve el contexto entero", () => {
		expect(splitContext("Disposición adicional primera", "a:13")).toEqual({
			before: "Disposición adicional primera",
			match: null,
			after: "",
		});
	});

	test("encuentra la norma citada aunque la cita venga entre comillas", () => {
		const parts = splitContext(
			"…los lugares previstos en el artículo 384 de la Ley 30/1992…",
			"«Ley 30/1992»",
		);
		expect(parts.match).toBe("Ley 30/1992");
	});

	test("no interpreta el texto de la cita como expresión regular", () => {
		const parts = splitContext(
			"…el artículo 5.1 y siguientes…",
			"artículo 5.1",
		);
		expect(parts.match).toBe("artículo 5.1");
	});
});
