import { describe, expect, test } from "bun:test";
import {
	buildNormIndex,
	cachedToLintable,
	type LintableNorm,
	lintNorm,
} from "../src/refs/index.ts";

function makeNorm(
	blocks: Array<{ id: string; title: string; text: string; type?: string }>,
	overrides: Partial<LintableNorm> = {},
): LintableNorm {
	return {
		id: "BOE-A-2020-1",
		shortTitle: "Ley 1/2020",
		status: "vigente",
		jurisdiction: "es",
		blocks,
		...overrides,
	};
}

const emptyIndex = buildNormIndex([]);

describe("referencias internas", () => {
	test("una cita a un hueco del articulado es dangling", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Se remite al artículo 3.",
				},
				{ id: "a2", title: "Artículo 2", text: "Artículo 2. Objeto." },
				{ id: "a5", title: "Artículo 5", text: "Artículo 5. Plazo." },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			kind: "dangling",
			family: "reference",
			basis: "structural",
			target: "a:3",
			blockId: "a1",
		});
	});

	test("una disposición cuyo título perdió el encabezado se reconoce por su texto", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Se aplicará lo previsto en la disposición adicional tercera.",
				},
				{
					id: "da3",
					title: "Tercera",
					text: "Disposición adicional tercera. En las relaciones con la Administración.",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una subdivisión numerada de un artículo con sufijo no es duplicado", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a56",
					title: "Artículo 56 bis",
					text: "Artículo 56 bis. Objeto.",
				},
				{
					id: "a56-1",
					title: "Artículo 56 bis 1",
					text: "Artículo 56 bis 1. Subdivisión.",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("un artículo 149.1 es de la Constitución aunque no se la nombre", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Se dicta al amparo del artículo 149.1.6.ª de la competencia estatal.",
				},
				{ id: "a2", title: "Artículo 2", text: "Artículo 2. Objeto." },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una cita por encima del último artículo no se informa", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Se remite al artículo 5.",
				},
				{ id: "a2", title: "Artículo 2", text: "Artículo 2. Objeto." },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una cita por encima del articulado de la propia ley sí se informa", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Se aplicará lo dispuesto en el artículo 5 de la presente ley.",
				},
				{ id: "a2", title: "Artículo 2", text: "Artículo 2. Objeto." },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({ kind: "dangling", target: "a:5" });
	});

	test("en un reglamento una cita por encima del articulado no se informa", () => {
		const findings = lintNorm(
			makeNorm(
				[
					{
						id: "a1",
						title: "Artículo 1",
						text: "Artículo 1. Los plazos son los del artículo 9 de esta ley.",
					},
					{ id: "a2", title: "Artículo 2", text: "Artículo 2. Objeto." },
				],
				{ shortTitle: "Real Decreto 1/2020", rank: "real_decreto" },
			),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una tabla presupuestaria no genera dangling", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a1", title: "Artículo 1", text: "Artículo 1. Objeto." },
				{
					id: "anexo",
					title: "ANEXO I",
					text: "| Capítulo | Artículo | Importe |\n| --- | --- | --- |\n| 1 | Artículo 737 | 1.000 |\n| 2 | Artículo 48 | 2.000 |",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una clasificación presupuestaria del capítulo no es dangling", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Las transferencias son las de los artículos 40 a 43 del capítulo 4.",
				},
				{ id: "a2", title: "Artículo 2", text: "Artículo 2. Objeto." },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una cláusula de modificación junto a la cita no es dangling", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo primero",
					text: "Tres. El artículo 464 queda redactado como sigue: nuevo texto.",
				},
				{
					id: "a2",
					title: "Artículo segundo",
					text: "Artículo segundo. Objeto.",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una cita dentro de un bloque de rango no es dangling", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Se remite al artículo 102.",
				},
				{
					id: "ag",
					title: "Artículos 100 a 105",
					text: "Artículos 100 a 105. Texto consolidado en un solo bloque.",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una cita existente no produce hallazgo", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Se remite al artículo 2.",
				},
				{ id: "a2", title: "Artículo 2", text: "Artículo 2. Objeto." },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("los artículos 5 y 5 bis son designaciones distintas", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a5",
					title: "Artículo 5",
					text: "Artículo 5. Se remite al artículo 5 bis.",
				},
				{
					id: "a5bis",
					title: "Artículo 5 bis",
					text: "Artículo 5 bis. Plazo.",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("sin designaciones parseables no se informa de nada", () => {
		const findings = lintNorm(
			makeNorm([{ id: "a1", title: "", text: "Se remite al artículo 5." }]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("un bloque marcado (Derogado) no se lintea", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a151",
					title: "Art 151",
					text: "Arts. 151\n\n**(Derogado)**",
					type: "precepto",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("un guion numérico es el apartado del artículo, no un subartículo", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a19",
					title: "Artículo 19",
					text: "Artículo 19. Lo previsto en el artículo 19-5-3.ª se aplicará.",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("un encabezado de capítulo mal tipado no lintea su texto", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a37",
					title: "Artículo 37",
					text: "Artículo 37. Escrutinio.",
				},
				{
					id: "cv-3",
					title: "CAPÍTULO VI BIS",
					text: "Artículo 37 bis. Escrutinio general.",
					type: "precepto",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("una disposición derogatoria no produce dangling", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "dd",
					title: "Disposición derogatoria única",
					text: "Queda derogado el artículo 9.",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});
});

describe("texto entrecomillado", () => {
	test("las citas dentro de «…» se ignoran", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Queda redactado así: «El artículo 5 establece el plazo.»",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});
});

describe("designaciones duplicadas", () => {
	test("bloques de instrumentos distintos no son duplicado", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a1", title: "Artículo 1", text: "", type: "precepto" },
				{ id: "fi", title: "", text: "", type: "firma" },
				{ id: "a1-2", title: "Artículo 1", text: "", type: "precepto" },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("un encabezado de instrucciones técnicas reinicia la numeración", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a1", title: "Artículo 1", text: "", type: "precepto" },
				{
					id: "itc1",
					title: "INSTRUCCIÓN TÉCNICA COMPLEMENTARIA MI-IP 01 «REFINERIAS»",
					text: "",
					type: "encabezado",
				},
				{ id: "a1-2", title: "Artículo 1", text: "", type: "precepto" },
				{ id: "apq", title: "MIE APQ-0", text: "", type: "encabezado" },
				{ id: "a1-3", title: "Artículo 1", text: "", type: "precepto" },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("«única» y «primera» no son la misma designación", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "da",
					title: "Disposición adicional única",
					text: "",
					type: "precepto",
				},
				{
					id: "da-2",
					title: "Disposición adicional primera",
					text: "",
					type: "precepto",
				},
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("dos bloques con el mismo artículo", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a3", title: "Artículo 3", text: "" },
				{ id: "dup", title: "Artículo 3", text: "" },
			]),
			{ index: emptyIndex },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			kind: "duplicate",
			family: "numbering",
			target: "a:3",
			blockId: "dup",
		});
	});
});

describe("referencias a otras normas", () => {
	const index = buildNormIndex([
		{
			id: "BOE-A-2015-10566",
			shortTitle: "Ley 39/2015",
			status: "vigente",
			jurisdiction: "es",
			designations: new Set(["a:5", "d:final:1"]),
			articleRanges: [],
			articleDesignations: 1,
			disposicionDesignations: 1,
		},
		{
			id: "BOE-A-1990-1",
			shortTitle: "Ley 1/1990",
			status: "derogada",
			jurisdiction: "es",
			designations: new Set(["a:1"]),
			articleRanges: [],
			articleDesignations: 1,
			disposicionDesignations: 0,
		},
	]);

	test("una cita de la UE no se resuelve contra una ley española", () => {
		const euIndex = buildNormIndex([
			{
				id: "BOE-A-2016-9999",
				shortTitle: "Real Decreto 679/2016",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:1"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "Artículo 1",
					text: "Artículo 1. Lo previsto en el artículo 13 del Reglamento (UE) 2016/679.",
				},
			]),
			{ index: euIndex },
		);

		expect(findings).toHaveLength(0);
	});

	test("un artículo que no existe en la ley citada es dangling", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "",
					text: "El artículo 7 de la Ley 39/2015 regula el silencio.",
				},
			]),
			{ index },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			kind: "dangling",
			target: "Ley 39/2015#a:7",
		});
	});

	test("la norma matriz del reglamento modificado no es la norma modificada", () => {
		const trla = buildNormIndex([
			{
				id: "BOE-A-2001-14276",
				shortTitle: "Real Decreto Legislativo 1/2001",
				title:
					"Real Decreto Legislativo 1/2001, de 20 de julio, por el que se aprueba el texto refundido de la Ley de Aguas",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:1"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);

		const findings = lintNorm(
			makeNorm(
				[
					{
						id: "a1",
						title: "Artículo primero",
						text: "Artículo primero. Modificación del Reglamento del Dominio Público Hidráulico que desarrolla los títulos preliminar, I, IV, V, VI, VII y VIII del texto refundido de la Ley de Aguas, aprobado por el Real Decreto Legislativo 1/2001, de 20 de julio. El Reglamento del Dominio Público Hidráulico, aprobado por Real Decreto 849/1986, de 11 de abril, queda modificado como sigue: Uno. Se modifica el artículo 203. Dos. Se modifica el artículo 258.",
					},
				],
				{ shortTitle: "Real Decreto 665/2023" },
			),
			{ index: trla },
		);

		// El artículo 203 es del reglamento (y de un reglamento inexistente en
		// el corpus no se puede decir nada); contra la ley de aguas sería un
		// dangling inventado. Del reglamento sí se informa que falta del corpus.
		expect(
			findings.filter((finding) => finding.kind === "dangling"),
		).toHaveLength(0);
	});

	test("en el preámbulo de un decreto modificativo, otro instrumento no se comprueba", () => {
		const index = buildNormIndex([
			{
				id: "BOE-A-2011-20644",
				shortTitle: "Real Decreto 1887/2011",
				title:
					"Real Decreto 1887/2011, de 30 de diciembre, por el que se establece la estructura orgánica básica de los departamentos ministeriales",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:12"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);

		const findings = lintNorm(
			makeNorm(
				[
					{
						id: "df-1",
						title: "Disposición final primera",
						text: "Disposición final primera. Modificación del Real Decreto 1887/2011, de 30 de diciembre.\n\nSe modifica el Real Decreto 1887/2011, que recoge en su artículo 12 las funciones de la Dirección General.\n\nEl Reglamento del Registro Civil de 1958, tras detallar los diferentes procedimientos de cambio de nombres y apellidos en los artículos 205 a 215, contiene una Subsección Sexta titulada «Reglas comunes de los expedientes de cambio».",
						type: "precepto",
					},
				],
				{ shortTitle: "Real Decreto 122/2013" },
			),
			{ index },
		);

		// El artículo 12 sí es del decreto modificado (y existe); los artículos
		// 205 a 215 son del Reglamento del Registro Civil.
		expect(
			findings.filter((finding) => finding.kind === "dangling"),
		).toHaveLength(0);
	});

	test("en una disposición modificativa las citas se comprueban contra la ley modificada", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "df-4",
					title: "Disposición final cuarta",
					text: "Disposición final cuarta. Modificación de la Ley 39/2015. Se modifica la Ley 39/2015 en los términos siguientes: Uno. Se modifica el artículo 5. Dos. Se modifica el artículo 35.",
					type: "precepto",
				},
			]),
			{ index },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			kind: "dangling",
			target: "Ley 39/2015#a:35",
		});
	});

	test("un artículo que existe en la ley citada no produce hallazgo", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "",
					text: "El artículo 5 de la Ley 39/2015 regula el silencio.",
				},
			]),
			{ index },
		);

		expect(findings).toHaveLength(0);
	});

	test("el título impreso elige entre leyes con el mismo número y año", () => {
		const ambiguous = buildNormIndex([
			{
				id: "BOE-A-2006-5283",
				shortTitle: "Ley 2/2006",
				title:
					"Ley 2/2006, de 23 de marzo, por la que se crea el Consejo General de Colegios de Ópticos-Optometristas",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:1", "a:2"]),
				articleRanges: [],
				articleDesignations: 2,
				disposicionDesignations: 0,
			},
			{
				id: "BOE-A-2006-7899",
				shortTitle: "Ley Orgánica 2/2006",
				title: "Ley Orgánica 2/2006, de 3 de mayo, de Educación",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:6"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);

		const findings = lintNorm(
			makeNorm([
				{
					id: "a7",
					title: "Artículo 7",
					text: "Artículo 7. Conforme establece el artículo 6 de la Ley 2/2006, de 3 de mayo, de Educación, el Gobierno fijará las enseñanzas mínimas.",
				},
			]),
			{ index: ambiguous },
		);

		expect(findings).toHaveLength(0);
	});

	test("una norma ausente del corpus no se sustituye por otra del mismo número y año", () => {
		const homonyms = buildNormIndex([
			{
				id: "BOE-A-1983-17283",
				shortTitle: "Ley 11/1983",
				title:
					"Ley 11/1983, de 16 de agosto, de medidas financieras de estímulo a la inversión",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:1"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);

		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "",
					text: "Lo previsto en el artículo 54.3, a), de la Ley Orgánica 11/1983, de 25 de agosto, de Reforma Universitaria, se aplicará.",
				},
			]),
			{ index: homonyms },
		);

		expect(findings).toHaveLength(0);
	});

	test("una ley de otra jurisdicción no se toma por la citada", () => {
		const otherJurisdiction = buildNormIndex([
			{
				id: "BOE-A-1985-12768",
				shortTitle: "Ley 17/1985",
				title:
					"Ley 17/1985, de 1 de julio, sobre objetos fabricados con metales preciosos",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:1"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);

		const findings = lintNorm(
			makeNorm(
				[
					{
						id: "a1",
						title: "",
						text: "La promoción interna se rige por los artículos 57 y 58 de la Ley 17/1985, de 23 de julio, reguladora de la Función Pública de la Administración de la Generalidad.",
					},
				],
				{ jurisdiction: "es-ct" },
			),
			{ index: otherJurisdiction },
		);

		expect(findings).toHaveLength(0);
	});

	test("una sola palabra genérica del título no corrobora una homónima de otra comunidad", () => {
		const other = buildNormIndex([
			{
				id: "BOE-A-1989-28937",
				shortTitle: "Ley 17/1989",
				title:
					"Ley 17/1989, de 4 de diciembre, de ordenación del personal al servicio de la Administración de la Comunidad Autónoma de Galicia",
				status: "vigente",
				jurisdiction: "es-ga",
				designations: new Set(["a:1"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);

		const findings = lintNorm(
			makeNorm(
				[
					{
						id: "a1",
						title: "",
						text: "El artículo 5 de la Ley 17/1989, de 23 de julio, del personal funcionario se aplicará.",
					},
				],
				{ jurisdiction: "es-ct" },
			),
			{ index: other },
		);

		expect(findings).toHaveLength(0);
	});

	test("una homónima de la misma comunidad no vale si el título la contradice", () => {
		const index = buildNormIndex([
			{
				id: "BOE-A-2017-10542",
				shortTitle: "Ley 9/2017",
				title:
					"Ley 9/2017, de 3 de agosto, de regulación de las corridas de toros y de protección de los animales de las Illes Balears",
				status: "vigente",
				jurisdiction: "es-ib",
				designations: new Set(["a:1"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
			{
				id: "BOE-A-2017-12902",
				shortTitle: "Ley 9/2017",
				title:
					"Ley 9/2017, de 8 de noviembre, de Contratos del Sector Público, por la que se transponen al ordenamiento jurídico español las Directivas del Parlamento Europeo y del Consejo 2014/23/UE y 2014/24/UE",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:1", "a:42"]),
				articleRanges: [],
				articleDesignations: 2,
				disposicionDesignations: 0,
			},
		]);

		// La pista ("contratos") elige la ley estatal de contratos y descarta la
		// balear de corridas de toros, aunque la cita venga de una ley balear: la
		// preferencia por jurisdicción no puede imponer una homónima cuyo título
		// no dice nada de lo que la cita dice de ella.
		const findings = lintNorm(
			makeNorm(
				[
					{
						id: "a1",
						title: "",
						text: "El crédito se reconoce conforme al artículo 42 de la Ley 9/2017, de 8 de noviembre, de contratos del sector público.",
					},
				],
				{ jurisdiction: "es-ib", shortTitle: "Ley 2/2020" },
			),
			{ index },
		);

		expect(
			findings.filter((finding) => finding.kind === "dangling"),
		).toHaveLength(0);
	});

	test("sin la ley estatal, una autonómica con el mismo número no es ella", () => {
		const gallega = buildNormIndex([
			{
				id: "BOE-A-1990-3457",
				shortTitle: "Ley 17/1989",
				title:
					"Ley 17/1989, de 23 de octubre, de Creación de Escalas del Personal de las Fuerzas Armadas de Galicia",
				status: "vigente",
				jurisdiction: "es-ga",
				designations: new Set(["d:final:6"]),
				articleRanges: [],
				articleDesignations: 0,
				disposicionDesignations: 1,
			},
		]);

		// La ley estatal de régimen del personal militar profesional no está en
		// el corpus. La gallega homónima no la sustituye: informar contra ella
		// da un dangling inventado.
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "",
					text: "Se prorroga el plazo previsto en la disposición final sexta de la Ley 17/1989, de 19 de julio. Reguladora del Régimen del Personal Militar Profesional.",
				},
			]),
			{ index: gallega },
		);

		expect(
			findings.filter((finding) => finding.kind === "dangling"),
		).toHaveLength(0);
	});

	test("el título impreso confirma una cita a una ley estatal desde una autonómica", () => {
		const state = buildNormIndex([
			{
				id: "BOE-A-2015-10566",
				shortTitle: "Ley 39/2015",
				title:
					"Ley 39/2015, de 1 de octubre, del Procedimiento Administrativo Común de las Administraciones Públicas",
				status: "vigente",
				jurisdiction: "es",
				designations: new Set(["a:5"]),
				articleRanges: [],
				articleDesignations: 1,
				disposicionDesignations: 0,
			},
		]);

		const findings = lintNorm(
			makeNorm(
				[
					{
						id: "a1",
						title: "Article 1",
						text: "El silencio se rige por el artículo 7 de la Ley 39/2015, de 1 de octubre, del Procedimiento Administrativo Común.",
					},
				],
				{ jurisdiction: "es-ct", shortTitle: "Llei 1/2020" },
			),
			{ index: state },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			kind: "dangling",
			target: "Ley 39/2015#a:7",
		});
	});

	test("un artículo que se añade a otra ley no se informa", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a2",
					title: "Artículo 2",
					text: "2. Se añade un nuevo artículo, el artículo 44 bis, a la Ley 39/2015, con la siguiente redacción.",
				},
			]),
			{ index },
		);

		expect(findings).toHaveLength(0);
	});

	test("una norma citada que no está en el corpus es coverage", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a1", title: "", text: "Según la Ley 42/1978, se aplica." },
			]),
			{ index },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			kind: "not-in-corpus",
			family: "coverage",
			basis: "mechanical",
			target: "Ley 42/1978",
		});
	});

	test("una norma citada derogada es target-derogated", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a1", title: "", text: "Conforme a la Ley 1/1990, se aplica." },
			]),
			{ index },
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			kind: "target-derogated",
			family: "currency",
			target: "Ley 1/1990",
		});
	});

	test("sin índice no se comprueban las referencias externas", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1",
					title: "",
					text: "El artículo 7 de la Ley 39/2015 regula el silencio.",
				},
			]),
		);

		expect(findings).toHaveLength(0);
	});
});

describe("bloques caducados (fecha_caducidad)", () => {
	// Regression test for BOE-A-2003-1813: the BOE keeps the pre-renumbering
	// articulado in the XML marked with `fecha_caducidad`. Linting it as
	// current produced 18 "numeración repetida" findings (artículos 18–35)
	// that no reader can see on the BOE.
	const file = {
		metadata: {
			id: "BOE-A-2003-1813",
			title:
				"Ley 11/2002, de 12 de diciembre, de Colegios y de Consejos de Colegios Profesionales de Extremadura",
			shortTitle: "Ley 11/2002",
			status: "vigente",
			country: "es",
			department: "Comunidad Autónoma de Extremadura",
			source: "https://www.boe.es/eli/es-ex/l/2002/12/12/11",
		},
		articles: [
			{
				blockId: "a1-13",
				blockType: "precepto",
				title: "Artículo 18",
				currentText: "Artículo 18. De la elaboración.",
			},
			{
				blockId: "a1-10",
				blockType: "precepto",
				title: "Artículo 18",
				currentText:
					"Artículo 18. Del ejercicio de las profesiones colegiadas.",
				expiresAt: "2020-11-23",
			},
		],
	};

	test("un bloque caducado no llega al linter", () => {
		const norm = cachedToLintable(file)!;
		expect(norm.blocks.map((b) => b.id)).toEqual(["a1-13"]);
	});

	test("la numeración repetida desaparece cuando el bloque caducó", () => {
		const norm = cachedToLintable(file)!;
		const duplicates = lintNorm(norm).filter((f) => f.kind === "duplicate");
		expect(duplicates).toHaveLength(0);
	});
});

describe("numeración jerárquica de los códigos", () => {
	// Los códigos catalanes y valencianos numeran "1.1-3" en el encabezado y
	// "artículo 1.1.3" en el texto. La lectura de siempre (los puntos son
	// apartados) convertía cada cita en un "artículo 1" inexistente.
	test("una cita a 1.1.3 casa con el bloque «Artículo 1.1-3»", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a113",
					title: "Artículo 1.1-3. Régimen presupuestario.",
					text: "Artículo 1.1-3. Régimen presupuestario. 1. Los ingresos…",
				},
				{
					id: "a825",
					title: "Artículo 8.2-5. Afectación.",
					text: "Artículo 8.2-5. Afectación. De conformidad con el artículo 1.1.3, los ingresos…",
				},
			]),
			{ index: emptyIndex },
		);
		expect(findings).toHaveLength(0);
	});

	test("el encabezado interior del propio bloque no se denuncia", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a313",
					title: "Artículo 3.1-3. Exención.",
					// El BOE repite el encabezado dentro del bloque, con puntos
					// donde el título lleva guion.
					text: "Artículo 3.1.3 Exención. 1. Los sujetos pasivos…",
				},
			]),
			{ index: emptyIndex },
		);
		expect(findings).toHaveLength(0);
	});

	test("una cita al nivel padre vale si existen sus subartículos", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "a1311",
					title: "Artículo 13.1-1. Hecho imponible.",
					text: "",
				},
				{
					id: "a1321",
					title: "Artículo 13.2-1. Sujeto pasivo.",
					text: "",
				},
				{
					id: "a14",
					title: "Artículo 14. Exenciones.",
					text: "Artículo 14. Se aplica lo dispuesto en el artículo 13.",
				},
			]),
			{ index: emptyIndex },
		);
		expect(findings).toHaveLength(0);
	});

	test("28.1.1 y 28.1.4 no son la misma numeración repetida", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a2811", title: "Artículo 28.1.1 Sujeto pasivo.", text: "" },
				{ id: "a2812", title: "Artículo 28.1.2 Base imponible.", text: "" },
				{ id: "a2813", title: "Artículo 28.1.3 Tipo.", text: "" },
				{ id: "a2814", title: "Artículo 28.1.4 Cuota.", text: "" },
			]),
			{ index: emptyIndex },
		);
		expect(findings.filter((f) => f.kind === "duplicate")).toHaveLength(0);
	});

	test("la numeración repetida real sigue saliendo", () => {
		const findings = lintNorm(
			makeNorm([
				{ id: "a3511", title: "Artículo 35.1-1. Hecho imponible.", text: "" },
				{
					id: "a3511b",
					title: "Artículo 35.1-1 [sic]. Hecho imponible.",
					text: "",
				},
			]),
			{ index: emptyIndex },
		);
		const duplicates = findings.filter((f) => f.kind === "duplicate");
		expect(duplicates).toHaveLength(1);
		expect(duplicates[0]).toMatchObject({
			citation: "artículo 35.1-1",
			target: "a:35-1-1",
		});
	});

	test("un bloque que agrupa subrutas no cuenta como un artículo más", () => {
		const findings = lintNorm(
			makeNorm([
				{
					id: "grupo",
					title: "Artículos 3 bis.2-1 a 3 bis.2-8",
					text: "",
				},
				{ id: "a321", title: "Artículo 3 bis.2-1. Hecho imponible.", text: "" },
				{ id: "a322", title: "Artículo 3 bis.2-2. Sujeto pasivo.", text: "" },
			]),
			{ index: emptyIndex },
		);
		expect(findings.filter((f) => f.kind === "duplicate")).toHaveLength(0);
	});
});
