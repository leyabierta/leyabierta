import { describe, expect, test } from "bun:test";
import {
	designationKey,
	isArticleFragment,
	parseArticleRange,
	parseBlockDesignation,
	parseOrdinal,
} from "../src/refs/designations.ts";

describe("parseOrdinal", () => {
	test("ordinales simples en palabras", () => {
		expect(parseOrdinal("primera")).toBe(1);
		expect(parseOrdinal("segunda")).toBe(2);
		expect(parseOrdinal("tercera")).toBe(3);
		expect(parseOrdinal("novena")).toBe(9);
		expect(parseOrdinal("decimotercera")).toBe(13);
		expect(parseOrdinal("vigésima")).toBe(20);
	});

	test("ordinales compuestos", () => {
		expect(parseOrdinal("vigésima segunda")).toBe(22);
		expect(parseOrdinal("décima primera")).toBe(11);
		expect(parseOrdinal("decimoprimera")).toBe(11);
	});

	test("cardinales usados como ordinales (leyes antiguas)", () => {
		expect(parseOrdinal("cuarenta y uno")).toBe(41);
		expect(parseOrdinal("cincuenta y cuatro")).toBe(54);
		expect(parseOrdinal("trece")).toBe(13);
		expect(parseOrdinal("dieciséis")).toBe(16);
		expect(parseOrdinal("veintidós")).toBe(22);
	});

	test("formas fusionadas de la veintena", () => {
		expect(parseOrdinal("vigesimoprimera")).toBe(21);
		expect(parseOrdinal("vigesimotercera")).toBe(23);
		expect(parseOrdinal("vigesimonovena")).toBe(29);
	});

	test("centenas en palabras", () => {
		expect(parseOrdinal("ciento diez")).toBe(110);
		expect(parseOrdinal("ciento cuarenta y ocho")).toBe(148);
		expect(parseOrdinal("doscientos veintidós")).toBe(222);
		expect(parseOrdinal("cuatrocientos uno")).toBe(401);
		expect(parseOrdinal("novecientos noventa y nueve")).toBe(999);
	});

	test("ordinales en cifras", () => {
		expect(parseOrdinal("13.ª")).toBe(13);
		expect(parseOrdinal("13ª")).toBe(13);
		expect(parseOrdinal("7")).toBe(7);
	});

	test("única", () => {
		expect(parseOrdinal("única")).toBe(1);
		expect(parseOrdinal("unica")).toBe(1);
	});

	test("no es un ordinal", () => {
		expect(parseOrdinal("disposición")).toBeNull();
		expect(parseOrdinal("")).toBeNull();
	});
});

describe("parseBlockDesignation", () => {
	test("artículos", () => {
		expect(parseBlockDesignation("Artículo 5")).toEqual({
			kind: "article",
			number: 5,
			suffix: null,
		});
		expect(parseBlockDesignation("Artículo 5 bis")).toEqual({
			kind: "article",
			number: 5,
			suffix: "bis",
		});
		expect(parseBlockDesignation("Artículo 149 quáter")).toEqual({
			kind: "article",
			number: 149,
			suffix: "quater",
		});
	});

	test("disposiciones con ordinal en palabras", () => {
		expect(
			parseBlockDesignation(
				"Disposición adicional sexta. Otras medidas de fomento.",
			),
		).toEqual({ kind: "disposicion", subtype: "adicional", number: 6 });

		expect(parseBlockDesignation("Disposición final decimotercera")).toEqual({
			kind: "disposicion",
			subtype: "final",
			number: 13,
		});

		expect(parseBlockDesignation("Disposición transitoria única")).toEqual({
			kind: "disposicion",
			subtype: "transitoria",
			number: 1,
		});
	});

	test("disposiciones con ordinal en cifras", () => {
		expect(parseBlockDesignation("Disposición adicional 13.ª")).toEqual({
			kind: "disposicion",
			subtype: "adicional",
			number: 13,
		});
	});

	test("el BOE pluraliza «Disposición» y concuerda mal", () => {
		expect(parseBlockDesignation("Disposición finales tercera")).toEqual({
			kind: "disposicion",
			subtype: "final",
			number: 3,
		});
		expect(parseBlockDesignation("Disposiciones final segunda")).toEqual({
			kind: "disposicion",
			subtype: "final",
			number: 2,
		});
	});

	test("un resto de marcado al principio del título no impide leerlo", () => {
		expect(parseBlockDesignation("&#10; Artículo 7")).toEqual({
			kind: "article",
			number: 7,
			suffix: null,
		});
	});

	test("artículos con ordinal en palabras y abreviatura de código", () => {
		expect(parseBlockDesignation("Artículo cuarenta y uno")).toEqual({
			kind: "article",
			number: 41,
			suffix: null,
		});
		expect(parseBlockDesignation("Artículo trece")).toEqual({
			kind: "article",
			number: 13,
			suffix: null,
		});
		expect(parseBlockDesignation("Art 151")).toEqual({
			kind: "article",
			number: 151,
			suffix: null,
		});
		expect(parseBlockDesignation("Art. 5")).toEqual({
			kind: "article",
			number: 5,
			suffix: null,
		});
		expect(parseBlockDesignation("Artículo setenta y cinco bis")).toEqual({
			kind: "article",
			number: 75,
			suffix: "bis",
		});
		// El sufijo no forma parte del ordinal: "cuarto bis" es el 4 bis.
		expect(parseBlockDesignation("Artículo cuarto bis")).toEqual({
			kind: "article",
			number: 4,
			suffix: "bis",
		});
		expect(parseBlockDesignation("Artículo veintidós ter")).toEqual({
			kind: "article",
			number: 22,
			suffix: "ter",
		});
	});

	test("ordinales largos en palabras llegan al número completo", () => {
		expect(parseBlockDesignation("Artículo ciento cincuenta y uno")).toEqual({
			kind: "article",
			number: 151,
			suffix: null,
		});
		expect(parseBlockDesignation("Artículo doscientos veintidós")).toEqual({
			kind: "article",
			number: 222,
			suffix: null,
		});
	});

	test("la decena seguida de unidad es un ordinal compuesto, no un sufijo", () => {
		expect(parseBlockDesignation("Artículo vigésimo tercero")).toEqual({
			kind: "article",
			number: 23,
			suffix: null,
		});
		expect(parseBlockDesignation("Artículo trigésimo cuarto")).toEqual({
			kind: "article",
			number: 34,
			suffix: null,
		});
		// Tras una decena, "bis" sigue siendo sufijo.
		expect(parseBlockDesignation("Artículo vigésimo bis")).toEqual({
			kind: "article",
			number: 20,
			suffix: "bis",
		});
	});

	test("una disposición con ordinal fusionado se reconoce", () => {
		expect(
			parseBlockDesignation("Disposición adicional vigesimotercera"),
		).toEqual({
			kind: "disposicion",
			subtype: "adicional",
			number: 23,
		});
	});

	test("un bloque que agrupa artículos no es una designación", () => {
		expect(parseBlockDesignation("Arts. 158 y 159")).toBeNull();
		expect(parseBlockDesignation("Artículos 100 a 105")).toBeNull();
		expect(parseBlockDesignation("Artículo 13 al 18")).toBeNull();
		// Sin espacios: "Art 158-159" agrupa 158 y 159; no es el subnúmero -159.
		expect(parseBlockDesignation("Art 158-159")).toBeNull();
		expect(parseBlockDesignation("Arts 151-157")).toBeNull();
	});

	test("un bloque que agrupa artículos cubre su rango", () => {
		expect(parseArticleRange("Artículos 100 a 105")).toEqual([100, 105]);
		expect(parseArticleRange("Arts. 158 y 159")).toEqual([158, 159]);
		expect(parseArticleRange("Artículo 13 al 18")).toEqual([13, 18]);
		expect(
			parseArticleRange("Artículos ciento siete a ciento cuarenta y ocho"),
		).toEqual([107, 148]);
		expect(parseArticleRange("Artículo 5 bis")).toBeNull();
		expect(parseArticleRange("Artículo 5")).toBeNull();
		expect(parseArticleRange("Artículo treinta y uno")).toBeNull();
		expect(parseArticleRange("Arts 151-157")).toEqual([151, 157]);
		expect(parseArticleRange("Art 158-159")).toEqual([158, 159]);
	});

	test("subnumeración con guion (códigos catalanes)", () => {
		expect(parseBlockDesignation("Artículo 621-1")).toEqual({
			kind: "article",
			number: 621,
			suffix: "-1",
		});
		expect(designationKey(parseBlockDesignation("Artículo 111-2")!)).toBe(
			"a:111-2",
		);
		// "1.1-1" es título 1, capítulo 1, artículo 1; el punto no es apartado.
		expect(parseBlockDesignation("Artículo 1.1-1")).toEqual({
			kind: "article",
			number: 1,
			suffix: ".1-1",
		});
		// Sin guion, "5.2" es el apartado 2 del artículo 5.
		expect(designationKey(parseBlockDesignation("Artículo 5.2")!)).toBe("a:5");
		// Cero a la izquierda: "000-1" es título 000, artículo 1, no el rango 0–1.
		expect(designationKey(parseBlockDesignation("Artículo 000-1")!)).toBe(
			"a:0-1",
		);
		// El punto también separa el sufijo ("46.BIS"), no un apartado.
		expect(designationKey(parseBlockDesignation("Artículo 46.BIS")!)).toBe(
			"a:46bis",
		);
		// Encabezado duplicado por el BOE.
		expect(
			designationKey(
				parseBlockDesignation("Artículo Artículo seiscientos veinte bis")!,
			),
		).toBe("a:620bis");
		// El ordinal escrito es el sufijo moderno ("16 tercero" = "16 ter").
		expect(designationKey(parseBlockDesignation("Artículo 16 tercero")!)).toBe(
			"a:16ter",
		);
		expect(designationKey(parseBlockDesignation("Artículo 16 quinto")!)).toBe(
			"a:16quinquies",
		);
	});

	test("subnumeración tras el sufijo", () => {
		// "Artículo 504 bis 2" es el artículo 504 bis, subdividido; se marca
		// como fragmento para que no cuente como designación duplicada.
		expect(designationKey(parseBlockDesignation("Artículo 504 bis 2")!)).toBe(
			"a:504bis",
		);
		expect(isArticleFragment("Artículo 504 bis 2")).toBe(true);
		// Sin sufijo, un número pegado no es ninguna designación.
		expect(parseBlockDesignation("Artículo 10 2")).toBeNull();
	});

	test("variantes que no son la designación simple", () => {
		expect(parseBlockDesignation("Artículo 10/1")).toBeNull();
		expect(parseBlockDesignation("Artículo 30 quinques")).toBeNull();
		// Fragmento con letra: sigue siendo el artículo 588 bis.
		expect(parseBlockDesignation("Artículo 588 bis a")).toEqual({
			kind: "article",
			number: 588,
			suffix: "bis",
		});
		// La marca editorial del BOE sí representa el artículo 17.
		expect(parseBlockDesignation("Artículo 17[Sic]")).toEqual({
			kind: "article",
			number: 17,
			suffix: null,
		});
	});

	test("títulos que no son designaciones", () => {
		expect(
			parseBlockDesignation("TÍTULO I. Disposiciones generales"),
		).toBeNull();
		expect(parseBlockDesignation("")).toBeNull();
	});
});

describe("designationKey", () => {
	test("artículo y disposición no colisionan", () => {
		expect(designationKey({ kind: "article", number: 5, suffix: null })).toBe(
			"a:5",
		);
		expect(designationKey({ kind: "article", number: 5, suffix: "bis" })).toBe(
			"a:5bis",
		);
		expect(
			designationKey({
				kind: "disposicion",
				subtype: "adicional",
				number: 5,
			}),
		).toBe("d:adicional:5");
	});
});
