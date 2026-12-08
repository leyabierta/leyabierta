import { describe, expect, test } from "bun:test";
import { extractCitations } from "../src/refs/extract.ts";

function articles(text: string): number[] {
	return extractCitations(text)
		.filter((citation) => citation.kind === "article")
		.map((citation) => citation.designation!.number);
}

function dispositions(text: string) {
	return extractCitations(text)
		.filter((citation) => citation.kind === "disposicion")
		.map((citation) => citation.designation);
}

function norms(text: string) {
	return extractCitations(text)
		.filter((citation) => citation.kind === "norm")
		.map((citation) => citation.norm!.shortTitle);
}

describe("citas de artículo", () => {
	test("una cita simple es interna por defecto", () => {
		const [citation] = extractCitations("El artículo 5 establece el plazo.");
		expect(citation?.designation).toEqual({
			kind: "article",
			number: 5,
			suffix: null,
		});
		expect(citation?.scope).toBe("internal");
		expect(citation?.quoted).toBe(false);
	});

	test("lista con comas y conjunción", () => {
		expect(articles("Los artículos 34, 36 y 37 regulan la materia.")).toEqual([
			34, 36, 37,
		]);
	});

	test("lista con apartados (36.3)", () => {
		expect(articles("Los artículos 34, 36.3 y 37 se aplican.")).toEqual([
			34, 36, 37,
		]);
	});

	test("rango", () => {
		expect(articles("Los artículos 5 a 9 regulan el procedimiento.")).toEqual([
			5, 6, 7, 8, 9,
		]);
	});

	test("sufijo escrito como ordinal", () => {
		const [citation] = extractCitations(
			"El artículo 16 tercero regula la materia.",
		);
		expect(citation?.designation).toEqual({
			kind: "article",
			number: 16,
			suffix: "ter",
		});
	});

	test("sufijo bis", () => {
		const [citation] = extractCitations(
			"El artículo 5 bis regula el silencio.",
		);
		expect(citation?.designation).toEqual({
			kind: "article",
			number: 5,
			suffix: "bis",
		});
	});

	test("abreviatura art.", () => {
		expect(articles("Según el art. 14, todos son iguales.")).toEqual([14]);
	});

	test("un apartado tras coma no es un segundo artículo", () => {
		expect(
			articles("lo previsto en el artículo 32, 2, de la Ley 8/1972"),
		).toEqual([32]);
	});

	test("una cita con «de la Ley» remite a otra norma", () => {
		const [citation] = extractCitations(
			"El artículo 312 de la Ley se sustituirá.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("una cita de la Constitución es externa", () => {
		const [citation] = extractCitations(
			"El artículo 149 de la Constitución atribuye la competencia.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("una cita de varios Reglamentos de la UE es externa", () => {
		const [citation] = extractCitations(
			"Los fondos se rigen por los artículos 6 y 12 de los Reglamentos (UE) 2014/1 y (UE) 2014/2.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("una cita de los Estatutos de otra entidad es externa", () => {
		const [citation] = extractCitations(
			"Su régimen es el del artículo 12 de los Estatutos de la Universidad.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("«esta última Ley» remite a otra norma", () => {
		const [citation] = extractCitations(
			"El plazo del artículo 24 de esta última Ley no se aplica.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("una sigla pegada a la cita la hace externa", () => {
		const [citation] = extractCitations(
			"Se aplicará lo previsto en el artículo 420.2 LOPJ.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("una cita de otra ley enlaza su norma", () => {
		const [citation] = extractCitations(
			"El artículo 5 de la Ley 39/2015 regula el silencio.",
		);
		expect(citation?.scope).toBe("external");
		expect(citation?.linkedNorm?.shortTitle).toBe("Ley 39/2015");
	});

	test("un instrumento intermedio impide enlazar la ley que sigue", () => {
		const [codigo] = extractCitations(
			"El artículo 107 del Código civil, modificado por la Ley 11/2003, regula la separación.",
		);
		expect(codigo?.scope).toBe("external");
		expect(codigo?.linkedNorm).toBeUndefined();

		const [reglamento] = extractCitations(
			"El artículo 96.3 del Reglamento de la Ley Orgánica 4/2000 habilita la residencia.",
		);
		expect(reglamento?.linkedNorm).toBeUndefined();

		const [tratado] = extractCitations(
			"El artículo 102 del Tratado de la Unión Europea y de la Ley 3/2013 se aplican.",
		);
		expect(tratado?.linkedNorm).toBeUndefined();
	});

	test("una sigla en el hueco impide enlazar la norma numerada", () => {
		const [citation] = extractCitations(
			"El artículo 54 del TRLA, por lo dispuesto en el Real Decreto 1620/2007, regula el vertido.",
		);
		expect(citation?.scope).toBe("external");
		expect(citation?.linkedNorm).toBeUndefined();
	});

	test("un conector introduce otra norma y no la del artículo", () => {
		const [citation] = extractCitations(
			"El artículo 110, de conformidad con lo previsto en la Ley 11/1997, regula los envases.",
		);
		expect(citation?.linkedNorm).toBeUndefined();
	});

	test("«estos Estatutos» en el hueco impide enlazar la ley que sigue", () => {
		const citations = extractCitations(
			"Los artículos 33 a 35 de estos Estatutos y de lo establecido en la Ley 2/2007 se aplican.",
		).filter((citation) => citation.kind === "article");
		expect(citations.length).toBeGreaterThan(1);
		expect(
			citations.every((citation) => citation.linkedNorm === undefined),
		).toBe(true);
	});

	test("la cita conserva el título impreso de la norma", () => {
		const [citation] = extractCitations(
			"Conforme establece el artículo 6 de la Ley 2/2006, de 3 de mayo, de Educación, el Gobierno fijará las enseñanzas mínimas.",
		);
		expect(citation?.linkedNorm?.shortTitle).toBe("Ley 2/2006");
		expect(citation?.linkedNorm?.titleHint).toBe("de Educación");
	});

	test("un subnúmero con guion forma parte de la designación", () => {
		const [citation] = extractCitations(
			"El artículo 621-1 regula la compraventa.",
		);
		expect(citation?.designation).toEqual({
			kind: "article",
			number: 621,
			suffix: "-1",
		});
	});

	test("la numeración jerárquica con guion conserva los puntos", () => {
		const [citation] = extractCitations(
			"Según el artículo 1.1-1 de esta ley, el objeto es regular las tasas.",
		);
		expect(citation?.designation).toEqual({
			kind: "article",
			number: 1,
			suffix: ".1-1",
		});
	});

	test("un apartado con punto no cambia la designación", () => {
		const [citation] = extractCitations("Lo dispuesto en el artículo 5.2.");
		expect(citation?.designation).toEqual({
			kind: "article",
			number: 5,
			suffix: null,
		});
	});

	test("un «bis» tras el apartado no convierte el artículo en bis", () => {
		const [citation] = extractCitations(
			"Lo previsto en el artículo 13.3 bis de la Ley 38/2003 se aplicará.",
		);
		expect(citation?.designation).toEqual({
			kind: "article",
			number: 13,
			suffix: null,
		});
		// En "artículo 92 bis.10" el bis sí es del artículo.
		const [suffixed] = extractCitations(
			"El artículo 92 bis.10 de la Ley 27/2013 se aplicará.",
		);
		expect(suffixed?.designation).toEqual({
			kind: "article",
			number: 92,
			suffix: "bis",
		});
	});

	test("«de esta orden» es la propia norma", () => {
		const [citation] = extractCitations(
			"Las condiciones previstas en el artículo 32.a) de esta orden se aplicarán.",
		);
		expect(citation?.scope).toBe("internal");
	});

	test("una lista hereda el alcance externo de su final", () => {
		const citations = extractCitations(
			"Los derechos de los artículos 15 a 22 del Reglamento (UE) 2016/679.",
		).filter((citation) => citation.kind === "article");
		expect(citations.length).toBeGreaterThan(1);
		expect(citations.every((citation) => citation.scope === "external")).toBe(
			true,
		);
	});

	test("una cita de una norma citada por siglas es externa", () => {
		const [citation] = extractCitations(
			"De conformidad con el artículo 91 del RDPH, se determina la asignación.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("una anáfora con siglas («el TRLA, en su artículo 92») es externa", () => {
		const [citation] = extractCitations(
			"Con el fin de dar cumplimiento al TRLA, su artículo 92 bis fija objetivos.",
		);
		expect(citation?.scope).toBe("external");
		const [anaphora] = extractCitations(
			"El TRLA, en su artículo 92, fija los objetivos medioambientales.",
		);
		expect(anaphora?.scope).toBe("external");
	});

	test("«de su Reglamento» remite a otra norma", () => {
		const [citation] = extractCitations(
			"El control se ejerce conforme a lo previsto en el artículo 146 de su Reglamento.",
		);
		expect(citation?.scope).toBe("external");
	});

	test("de la presente ley es interno", () => {
		const [citation] = extractCitations(
			"El artículo 5 de la presente ley regula el plazo.",
		);
		expect(citation?.scope).toBe("internal");
	});

	test("gana la mención de norma más cercana, no el orden de comprobación", () => {
		// "de la Constitución" está antes que "la presente Ley Orgánica": la
		// cita es constitucional aunque la autrorreferencia aparezca después.
		const [constitucion] = extractCitations(
			"El derecho reconocido en el artículo 21 de la Constitución, se ejercerá conforme a lo dispuesto en la presente Ley Orgánica.",
		);
		expect(constitucion?.scope).toBe("external");

		const [codigo] = extractCitations(
			"Conforme a los artículos 93 del Código de Comercio, se aplicará esta Ley.",
		);
		expect(codigo?.scope).toBe("external");
	});
});

describe("texto entrecomillado", () => {
	test("una cita dentro de «…» se marca como quoted", () => {
		const [citation] = extractCitations(
			"Queda redactado así: «El artículo 5 establece el plazo.»",
		);
		expect(citation?.quoted).toBe(true);
	});
});

describe("citas de disposición", () => {
	test("disposición adicional", () => {
		expect(
			dispositions("La disposición adicional sexta regula el régimen."),
		).toEqual([{ kind: "disposicion", subtype: "adicional", number: 6 }]);
	});

	test("disposiciones finales en lista", () => {
		expect(
			dispositions(
				"Las disposiciones finales primera y segunda entran en vigor.",
			),
		).toEqual([
			{ kind: "disposicion", subtype: "final", number: 1 },
			{ kind: "disposicion", subtype: "final", number: 2 },
		]);
	});

	test("disposición derogatoria única", () => {
		expect(
			dispositions(
				"La disposición derogatoria única deroga la norma anterior.",
			),
		).toEqual([{ kind: "disposicion", subtype: "derogatoria", number: 1 }]);
	});
});

describe("citas de norma", () => {
	test("ley", () => {
		expect(norms("Según la Ley 39/2015, el plazo es de un mes.")).toEqual([
			"Ley 39/2015",
		]);
	});

	test("ley orgánica", () => {
		expect(norms("La Ley Orgánica 3/2018 protege los datos.")).toEqual([
			"Ley Orgánica 3/2018",
		]);
	});

	test("real decreto-ley", () => {
		expect(norms("El Real Decreto-ley 14/1999 aprobó medidas.")).toEqual([
			"Real Decreto-ley 14/1999",
		]);
	});

	test("real decreto legislativo", () => {
		expect(
			norms("El Real Decreto Legislativo 1/2013 aprueba el texto."),
		).toEqual(["Real Decreto Legislativo 1/2013"]);
	});

	test("decreto ley escrito con espacio", () => {
		expect(norms("El Decreto Ley 7/2020 regula el régimen.")).toEqual([
			"Decreto-ley 7/2020",
		]);
	});

	test("orden con sigla", () => {
		expect(norms("La Orden HAP/1370/2014 regula el modelo.")).toEqual([
			"Orden HAP/1370/2014",
		]);
	});

	test("reglamento de la Unión Europea", () => {
		expect(norms("El Reglamento (UE) 2016/679 es el RGPD.")).toEqual([
			"Reglamento (UE) 2016/679",
		]);
	});
});
