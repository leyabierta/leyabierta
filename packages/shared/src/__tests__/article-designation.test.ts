import { describe, expect, test } from "bun:test";
import {
	ARTICLE_DESIGNATION_RE,
	legacyArticleDesignation,
	parseArticleDesignation,
	parseDesignationBody,
} from "../article-designation.ts";
import { articleAnchor, headingAnchor, renderLawHtml } from "../law-text.ts";

describe("parseArticleDesignation", () => {
	test("rutas jerárquicas de los códigos", () => {
		expect(parseArticleDesignation("Artículo 3.1-3. Exención.")).toEqual({
			raw: "3.1-3",
			path: "3-1-3",
			number: 3,
		});
		expect(
			parseArticleDesignation("Artículo 1.1-3. Régimen presupuestario."),
		).toMatchObject({ path: "1-1-3" });
		expect(
			parseArticleDesignation("Artículo 12.10-1. Hecho imponible."),
		).toMatchObject({ path: "12-10-1" });
		// Separados con espacios alrededor del guion, como en algún original.
		expect(parseArticleDesignation("Artículo 4.4 - 2. Cuota.")).toMatchObject({
			path: "4-4-2",
		});
	});

	test("sufijos latinos", () => {
		expect(
			parseArticleDesignation("Artículo 61 bis. Requisitos."),
		).toMatchObject({
			path: "61-bis",
		});
		expect(
			parseArticleDesignation("Artículo 5 quáter. Cuantía."),
		).toMatchObject({
			path: "5-quater",
		});
		expect(
			parseArticleDesignation("Artículo 103 tricies. Devengo."),
		).toMatchObject({ path: "103-tricies" });
		// El sufijo puede ir antes de la ruta (códigos catalanes).
		expect(parseArticleDesignation("Artículo 3 bis.1-2. X.")).toMatchObject({
			path: "3-bis-1-2",
		});
		// O pegado con punto en vez de espacio.
		expect(
			parseArticleDesignation("Artículo 9.bis. Evaluación."),
		).toMatchObject({
			path: "9-bis",
		});
	});

	test("no se come la primera palabra del título", () => {
		expect(parseArticleDesignation("Artículo 5. Objeto.")).toMatchObject({
			path: "5",
			raw: "5",
		});
		expect(
			parseArticleDesignation("Artículo 5 Objeto de la ley"),
		).toMatchObject({
			path: "5",
		});
		// "Bisagra" empieza por bis pero no es el sufijo bis.
		expect(parseArticleDesignation("Artículo 5 Bisagra")).toMatchObject({
			path: "5",
		});
		expect(parseArticleDesignation("Artículo 30 sexies más")).toMatchObject({
			path: "30-sexies",
		});
	});

	test("grados constitucionales y apartados", () => {
		expect(
			parseArticleDesignation("Artículo 149.1.6.ª Competencias"),
		).toMatchObject({
			path: "149-1-6",
		});
		// Un apartado tras el punto no es un encabezado de artículo completo,
		// pero el número base sigue siendo el del artículo.
		expect(parseArticleDesignation("Artículo 5.2 El plazo")).toMatchObject({
			path: "5-2",
		});
	});

	test("sin designación numérica", () => {
		expect(parseArticleDesignation("Artículo único")).toBeNull();
		expect(parseArticleDesignation("Disposición adicional primera")).toBeNull();
		expect(parseDesignationBody("Disposición adicional")).toBeNull();
	});
});

describe("ARTICLE_DESIGNATION_RE", () => {
	test("expone la designación escrita, sin normalizar", () => {
		expect(ARTICLE_DESIGNATION_RE.exec("Artículo 3 bis.1-2. X")?.[1]).toBe(
			"3 bis.1-2",
		);
	});
});

describe("articleAnchor", () => {
	test("conserva la ruta completa", () => {
		expect(articleAnchor("Artículo 90. Derecho a la intimidad.")).toBe(
			"articulo-90",
		);
		expect(articleAnchor("Artículo 1 bis. Vacaciones.")).toBe("articulo-1-bis");
		expect(articleAnchor("Artículo 3.1-3. Exención.")).toBe("articulo-3-1-3");
		expect(articleAnchor("Artículo 12.10-1. Hecho imponible.")).toBe(
			"articulo-12-10-1",
		);
		expect(articleAnchor("Artículo 3 bis.1-2. Exención.")).toBe(
			"articulo-3-bis-1-2",
		);
	});

	test("los no artículos siguen siendo un slug", () => {
		expect(headingAnchor("Disposición adicional primera")).toBe(
			"disposicion-adicional-primera",
		);
	});
});

describe("legacyArticleDesignation", () => {
	test("regla anterior, para enlaces ya publicados", () => {
		expect(legacyArticleDesignation("Artículo 3.1-3. Exención.")).toBe(
			"articulo-3-1",
		);
		expect(legacyArticleDesignation("Artículo 90. Igualdad.")).toBe(
			"articulo-90",
		);
	});
});

describe("renderLawHtml heading ids", () => {
	const BODY = `## TÍTULO I. Tasas

### Artículo 3.1-1. Hecho imponible.

Texto.

### Artículo 3.1-2. Sujeto pasivo.

Texto.

### Artículo 3.1.3 Exención.

Texto.

### Artículo 4.4-1. Cuota.

Texto.
`;

	test("cada artículo jerárquico conserva su id, sin contadores por posición", () => {
		const html = renderLawHtml(BODY);
		expect(html).toContain('id="articulo-3-1-1"');
		expect(html).toContain('id="articulo-3-1-2"');
		expect(html).toContain('id="articulo-3-1-3"');
		expect(html).toContain('id="articulo-4-4-1"');
		// Ya no hay un articulo-3-1 que apunte al primero de la serie.
		expect(html).not.toContain('id="articulo-3-1"');
	});

	test("expone el ancla antigua solo cuando cambia", () => {
		const html = renderLawHtml(BODY);
		expect(html).toContain('data-legacy-anchor="articulo-3-1"');
		expect(html).toContain('data-legacy-anchor="articulo-4-4"');
		// Un artículo de numeración simple no lleva atributo.
		const simple = renderLawHtml("### Artículo 90. Igualdad.\n\nTexto.\n");
		expect(simple).toContain('id="articulo-90"');
		expect(simple).not.toContain("data-legacy-anchor");
	});

	test("un número repetido por el BOE sigue teniendo id propio por orden", () => {
		const html = renderLawHtml(
			"### Artículo 35.1-1. A.\n\nUno.\n\n### Artículo 35.1-1 [sic]. B.\n\nDos.\n",
		);
		expect(html).toContain('id="articulo-35-1-1"');
		expect(html).toContain('id="articulo-35-1-1-2"');
	});
});
