/**
 * Designaciones de la ley española: artículos y disposiciones.
 *
 * Una designación es la identidad *estructural* de un bloque, independiente
 * de cómo el BOE lo numere internamente (`a5`, `da-2`, …). Sirve para dos
 * cosas:
 *
 *  - comparar una cita ("artículo 5 bis", "disposición adicional sexta")
 *    con los bloques que existen hoy en la norma;
 *  - detectar designaciones repetidas o escritas de dos maneras
 *    ("decimotercera" frente a "13.ª").
 *
 * No se intenta interpretar el contenido: solo la identidad del bloque.
 */

export type DisposicionSubtype =
	| "adicional"
	| "transitoria"
	| "derogatoria"
	| "final";

export interface ArticleDesignation {
	readonly kind: "article";
	readonly number: number;
	/** "bis", "ter", "quáter"… cuando el artículo no tiene número simple. */
	readonly suffix: string | null;
}

export interface DisposicionDesignation {
	readonly kind: "disposicion";
	readonly subtype: DisposicionSubtype;
	readonly number: number;
}

export type Designation = ArticleDesignation | DisposicionDesignation;

/** Clave estable para comparar designaciones. */
export function designationKey(d: Designation): string {
	return d.kind === "article"
		? `a:${d.number}${d.suffix ?? ""}`
		: `d:${d.subtype}:${d.number}`;
}

/** Minúsculas, sin acentos, sin espacios sobrantes. */
function normalizeWord(raw: string): string {
	return (
		raw
			.normalize("NFD")
			// Marcas diacríticas combinantes: se escriben con escapes para que el
			// rango sea visible y revisable (mismo criterio que norm-reference.ts).
			.replace(/[\u0300-\u036f]/g, "")
			.toLowerCase()
			.replace(/[ªº]/g, "")
			.replace(/\s+/g, " ")
			.trim()
	);
}

/** Unidades que también aparecen en compuestos ("vigésima primera"). */
const ORDINAL_UNITS: Readonly<Record<string, number>> = {
	unica: 1,
	primero: 1,
	primera: 1,
	segundo: 2,
	segunda: 2,
	tercero: 3,
	tercera: 3,
	cuarto: 4,
	cuarta: 4,
	quinto: 5,
	quinta: 5,
	sexto: 6,
	sexta: 6,
	septimo: 7,
	septima: 7,
	octavo: 8,
	octava: 8,
	noveno: 9,
	novena: 9,
};

/** Decenas y formas ya compuestas en una sola palabra. */
const ORDINAL_TENS: Readonly<Record<string, number>> = {
	decimo: 10,
	decima: 10,
	undecimo: 11,
	undecima: 11,
	duodecimo: 12,
	duodecima: 12,
	decimoprimero: 11,
	decimoprimera: 11,
	decimosegundo: 12,
	decimosegunda: 12,
	decimotercero: 13,
	decimotercera: 13,
	decimocuarto: 14,
	decimocuarta: 14,
	decimoquinto: 15,
	decimoquinta: 15,
	decimosexto: 16,
	decimosexta: 16,
	decimoseptimo: 17,
	decimoseptima: 17,
	decimoctavo: 18,
	decimoctava: 18,
	decimonoveno: 19,
	decimonovena: 19,
	vigesimo: 20,
	vigesima: 20,
	// Formas fusionadas ("Disposición adicional vigesimotercera"), frecuentes
	// en el BOE moderno.
	vigesimoprimero: 21,
	vigesimoprimera: 21,
	vigesimosegundo: 22,
	vigesimosegunda: 22,
	vigesimotercero: 23,
	vigesimotercera: 23,
	vigesimocuarto: 24,
	vigesimocuarta: 24,
	vigesimoquinto: 25,
	vigesimoquinta: 25,
	vigesimosexto: 26,
	vigesimosexta: 26,
	vigesimoseptimo: 27,
	vigesimoseptima: 27,
	vigesimoctavo: 28,
	vigesimoctava: 28,
	vigesimonoveno: 29,
	vigesimonovena: 29,
	trigesimo: 30,
	trigesima: 30,
	cuadragesimo: 40,
	cuadragesima: 40,
	quincuagesimo: 50,
	quincuagesima: 50,
	sexagesimo: 60,
	sexagesima: 60,
	septuagesimo: 70,
	septuagesima: 70,
	octogesimo: 80,
	octogesima: 80,
	nonagesimo: 90,
	nonagesima: 90,
	centesimo: 100,
	centesima: 100,
};

/**
 * Los textos antiguos numeran con cardinales ("artículo cuarenta y uno")
 * donde los modernos usan ordinales ("artículo 41").
 */
const CARDINAL_UNITS: Readonly<Record<string, number>> = {
	uno: 1,
	una: 1,
	dos: 2,
	tres: 3,
	cuatro: 4,
	cinco: 5,
	seis: 6,
	siete: 7,
	ocho: 8,
	nueve: 9,
};

/** Centenas en palabras ("doscientos veintidós", "cuatrocientos uno"). */
const CARDINAL_HUNDREDS: Readonly<Record<string, number>> = {
	doscientos: 200,
	doscientas: 200,
	trescientos: 300,
	trescientas: 300,
	cuatrocientos: 400,
	cuatrocientas: 400,
	quinientos: 500,
	quinientas: 500,
	seiscientos: 600,
	seiscientas: 600,
	setecientos: 700,
	setecientas: 700,
	ochocientos: 800,
	ochocientas: 800,
	novecientos: 900,
	novecientas: 900,
};

const CARDINAL_TENS: Readonly<Record<string, number>> = {
	diez: 10,
	once: 11,
	doce: 12,
	trece: 13,
	catorce: 14,
	quince: 15,
	dieciseis: 16,
	diecisiete: 17,
	dieciocho: 18,
	diecinueve: 19,
	veinte: 20,
	veintiuno: 21,
	veintiun: 21,
	veintiuna: 21,
	veintidos: 22,
	veintitres: 23,
	veinticuatro: 24,
	veinticinco: 25,
	veintiseis: 26,
	veintisiete: 27,
	veintiocho: 28,
	veintinueve: 29,
	treinta: 30,
	cuarenta: 40,
	cincuenta: 50,
	sesenta: 60,
	setenta: 70,
	ochenta: 80,
	noventa: 90,
	ciento: 100,
	cien: 100,
};

/**
 * Número de un ordinal escrito en palabras o cifras:
 * "primera" → 1, "decimotercera" → 13, "vigésima segunda" → 22, "13.ª" → 13,
 * "cuarenta y uno" → 41.
 * Devuelve null cuando no es un ordinal reconocible.
 */
export function parseOrdinal(raw: string): number | null {
	const cleaned = normalizeWord(raw).replace(/\./g, "");
	if (/^\d+$/.test(cleaned)) return Number(cleaned);

	const parts = cleaned.split(" ").filter(Boolean);
	if (parts.length === 0) return null;

	const single =
		ORDINAL_TENS[cleaned] ??
		ORDINAL_UNITS[cleaned] ??
		CARDINAL_UNITS[cleaned] ??
		CARDINAL_TENS[cleaned];
	if (single !== undefined) return single;

	// Centenas: "ciento cuarenta y ocho", "doscientos veintidós". El resto
	// se delega en las reglas de decenas y unidades de abajo.
	const hundreds =
		CARDINAL_HUNDREDS[parts[0]!] ??
		(parts[0] === "ciento" || parts[0] === "cien" ? 100 : undefined);
	if (hundreds !== undefined) {
		if (parts.length === 1) return hundreds;
		const rest = parseOrdinal(parts.slice(1).join(" "));
		if (rest !== null && rest > 0 && rest < 100) return hundreds + rest;
	}

	if (parts.length === 2) {
		const tens = ORDINAL_TENS[parts[0]!] ?? CARDINAL_TENS[parts[0]!] ?? 0;
		const units = ORDINAL_UNITS[parts[1]!] ?? CARDINAL_UNITS[parts[1]!] ?? 0;
		if (tens >= 10 && tens % 10 === 0 && units >= 1 && units <= 9) {
			return tens + units;
		}
	}

	// "cuarenta y uno", "cincuenta y cuatro": tres palabras con "y".
	if (parts.length === 3 && parts[1] === "y") {
		const tens = CARDINAL_TENS[parts[0]!] ?? ORDINAL_TENS[parts[0]!] ?? 0;
		const units = ORDINAL_UNITS[parts[2]!] ?? CARDINAL_UNITS[parts[2]!] ?? 0;
		if (tens >= 10 && tens % 10 === 0 && units >= 1 && units <= 9) {
			return tens + units;
		}
	}

	// "décima primera" (11) y similares: decena + unidad.
	if (parts.length === 2 && parts[0] === "decima") {
		const units = ORDINAL_UNITS[parts[1]!];
		if (units !== undefined && units >= 1 && units <= 9) return 10 + units;
	}

	return null;
}

/**
 * El BOE deja restos de marcado al principio de algunos títulos
 * ("&#10; Artículo 7"); se ignoran antes de leer el encabezado.
 */
function stripMarkup(title: string): string {
	return title.replace(/^(?:&#\d+;|&[a-z]+;|\s)+/i, "");
}

const ARTICLE_HEAD_RE = /^\s*(?:Art[íi]culos?|Arts?\.?)\s+/i;
const ARTICLE_NUMBER_RE =
	/^(\d+)((?:\.\d+)*)(?:-(\d+))?(?:\s+(bis|ter|tercero|qu[áa]ter|quater|cuarto|quinquies|quinto|sexies|sexto|septies|s[ée]ptimo|octies|octavo|nonies|noveno|decies|d[ée]cimo))?(?![a-záéíóúüñ])/i;
/**
 * "Artículo primero", "Artículo vigésimo quinto", "Artículo cuarenta y uno"
 * (leyes antiguas). El tercer término cubre las decenas con "y".
 */
const ARTICLE_ORDINAL_RE =
	/^([a-záéíóúüñ]+(?:\s+(?!bis\b|ter\b|tercero\b|qu[áa]ter\b|quater\b|cuarto\b|quinquies\b|quinto\b|sexies\b|sexto\b|septies\b|s[ée]ptimo\b|octies\b|octavo\b|nonies\b|noveno\b|decies\b|d[ée]cimo\b)[a-záéíóúüñ]+){0,5})(?=[\s.,;:]|$)/i;
/** Unidad que sigue a una decena: "vigésimo tercero" = 23. */
const ORDINAL_UNIT_FOLLOW_RE =
	/^\s+(primero|segundo|tercero|cuarto|quinto|sexto|s[ée]ptimo|octavo|noveno|primera|segunda|tercera|cuarta|quinta|sexta|s[ée]ptima|octava|novena)\b/i;
/** Resto que indica un bloque que agrupa varios artículos ("100 a 105"). */
const ARTICLE_GROUP_RE = /^\s*(?:y|e|a|al|,|-|–)\s*\S/i;

const DISPOSICION_TITLE_RE =
	/^\s*Disposici[oó]n(?:es)?\s+(adicional(?:es)?|transitoria(?:s)?|derogatoria(?:s)?|final(?:es)?)\s+([^\n]+)/i;

const DISPOSICION_SUBTYPES: Readonly<Record<string, DisposicionSubtype>> = {
	adicional: "adicional",
	transitoria: "transitoria",
	derogatoria: "derogatoria",
	final: "final",
};

/**
 * "Disposición finales primera" (el BOE concuerda mal el plural), "Disposición
 * adicional tercera. En las relaciones…": designación de disposición a partir
 * de un encabezado.
 */
export function parseDisposicionDesignation(
	title: string,
): DisposicionDesignation | null {
	const disposicion = DISPOSICION_TITLE_RE.exec(title);
	if (!disposicion) return null;
	// "Disposición adicional sexta. Otras medidas." → "sexta"
	const rawTail = disposicion[2]!;
	const tail = (rawTail.split(".")[0] ?? rawTail).trim();
	const number = parseOrdinal(tail);
	if (number === null) return null;
	// "Disposición final decimotercera.bis" es la 13 bis: una designación con
	// sufijo que este modelo no representa; tomarla por la 13 la duplica.
	const rest = rawTail.slice(rawTail.indexOf(tail) + tail.length);
	if (
		/^[\s.]*(?:bis|ter|tercero|qu[áa]ter|quater|cuarto|quinquies|quinto|sexies|sexto|septies|s[ée]ptimo|octies|octavo|nonies|noveno|decies|d[ée]cimo)\b/i.test(
			rest,
		)
	) {
		return null;
	}
	const subtype =
		DISPOSICION_SUBTYPES[
			disposicion[1]!.toLowerCase().replace(/(?:es|s)$/, "")
		];
	if (!subtype) return null;
	return { kind: "disposicion", subtype, number };
}

/**
 * Equivalencias de los sufijos escritos como ordinal: las leyes antiguas
 * numeran "artículo 16 tercero, cuarto, quinto…", que es el mismo artículo
 * que la cita moderna llama "16 ter, quáter, quinquies".
 */
const SUFFIX_ALIASES: Record<string, string> = {
	tercero: "ter",
	cuarto: "quater",
	quinto: "quinquies",
	sexto: "sexies",
	septimo: "septies",
	octavo: "octies",
	noveno: "nonies",
	decimo: "decies",
};

/** Normaliza el sufijo de un artículo ("quáter" → "quater", "tercero" → "ter"). */
export function normalizeArticleSuffix(raw: string): string {
	const word = normalizeWord(raw);
	return SUFFIX_ALIASES[word] ?? word;
}

/**
 * Bloques que no son el artículo completo sino un fragmento suyo partido por
 * el BOE ("Artículo 588 bis a", "Artículo 398.a"). Su designación es la del
 * artículo, pero no cuentan como duplicados entre sí.
 */
export function isArticleFragment(title: string): boolean {
	const clean = stripMarkup(title);
	const head = ARTICLE_HEAD_RE.exec(clean);
	if (!head) return false;
	const rest = clean.slice(head[0].length);
	const numeric = ARTICLE_NUMBER_RE.exec(rest);
	if (!numeric) return false;
	const after = rest.slice(numeric[0].length);
	// "Artículo 56 bis 8": subdivisión numerada del artículo con sufijo, no un
	// artículo distinto.
	if (numeric[4] && /^\s+\d/.test(after)) return true;
	return /^(?:\s+[a-z]\)|\s+[a-z]\.?\s*$|\.\s*[a-z]\b)/i.test(after);
}

/**
 * Rango de artículos que un bloque agrupa ("Artículos 100 a 105", "Arts. 158
 * y 159", "Artículo 13 al 18"). El BOE consolida así los artículos que no
 * tienen bloque propio: sus números existen dentro del bloque agrupado y una
 * cita a ellos no está rota, aunque no se pueda apuntar al bloque exacto.
 */
// `\S` en el grupo: si empezara en `.+`, el `\s+` anterior y el punto podrían
// repartirse la misma racha de espacios y retroceder sobre ella.
const ARTICLE_RANGE_HEAD_RE = /^(?:Art[íi]culos?|Arts?\.?)\s+(\S.*)$/i;
/** Palabras que separan los dos extremos de un rango ("100 a 105"). */
const RANGE_SEPARATORS = new Set(["hasta", "al", "a", "y", "e"]);

/** Parte "100 a 105" (o "151-157") en sus dos extremos, o null. */
function splitRange(text: string): readonly [string, string] | null {
	const dash = text.search(/[-–]/);
	if (dash > 0 && dash < text.length - 1) {
		return [text.slice(0, dash).trim(), text.slice(dash + 1).trim()];
	}
	const words = text.split(" ");
	for (let i = 1; i < words.length - 1; i++) {
		if (RANGE_SEPARATORS.has(words[i]!.toLowerCase())) {
			return [words.slice(0, i).join(" "), words.slice(i + 1).join(" ")];
		}
	}
	return null;
}

export function parseArticleRange(
	title: string,
): readonly [number, number] | null {
	// "Artículo treinta y uno" es un artículo, no el rango 1–30: si el título
	// tiene designación propia, no se interpreta como grupo.
	if (parseBlockDesignation(title)) return null;
	// Se colapsa el espaciado antes de partir el título: el original llega del
	// HTML del BOE y puede traer secuencias largas de espacios.
	const clean = title
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[.;:]$/, "");
	const head = ARTICLE_RANGE_HEAD_RE.exec(clean);
	if (!head) return null;
	const parts = splitRange(head[1]!);
	if (!parts) return null;
	const from = parseOrdinal(parts[0].replace(/\./g, "").trim());
	const to = parseOrdinal(parts[1].replace(/\./g, "").trim());
	if (from === null || to === null) return null;
	const low = Math.min(from, to);
	const high = Math.max(from, to);
	return low === high ? null : [low, high];
}

/**
 * Designación estructural de un bloque a partir de su título oficial:
 * "Artículo 5 bis" → article 5 bis; "Disposición adicional decimotercera"
 * → disposición adicional 13.
 */
export function parseBlockDesignation(title: string): Designation | null {
	title = stripMarkup(title);
	const head = ARTICLE_HEAD_RE.exec(title);
	if (head) {
		// El BOE duplica el encabezado en algún título ("Artículo Artículo
		// seiscientos veinte bis"): sin quitarlo, el ordinal no parsea.
		const rest = title
			.slice(head[0].length)
			.replace(/^\s*(?:Art[íi]culos?|Arts?\.?)\s+/i, "");
		const numeric = ARTICLE_NUMBER_RE.exec(rest);
		if (numeric) {
			// "Arts. 158 y 159", "Artículos 100 a 105": un bloque que agrupa
			// varios artículos (típico de los códigos antiguos) no es la
			// designación de uno solo; tomarlo por tal duplica designaciones.
			const after = rest.slice(numeric[0].length);
			// "Artículo 504 bis 2": una subnumeración que no es la designación
			// "504 bis"; inventar la equivalencia produce duplicados falsos.
			// "Artículo 10/1", "Artículo 30 quinques": el bloque es otro
			// artículo o una variante mal escrita; no es el artículo 30. Las
			// letras sueltas sí se aceptan: "Artículo 588 bis a" es un
			// fragmento de ese artículo (ver isArticleFragment).
			// "Artículo 56 bis 8": una subdivisión numerada de ese mismo artículo
			// (se marca como fragmento para no duplicarlo). Un número tras el
			// número sin sufijo ("Artículo 10 2") no designa nada reconocible.
			if (
				ARTICLE_GROUP_RE.test(after) ||
				(/^\s*\d/.test(after) && !numeric[4]) ||
				/^\s*[/\\]/.test(after) ||
				/^\s*[a-záéíóúüñ]{2,}/i.test(after)
			) {
				return null;
			}
			// "Art 158-159" es un bloque que agrupa dos artículos, no el
			// subnúmero -159 del 158. Los subnúmeros de código van hacia
			// abajo ("621-1", "1.1-1"); un segundo número mayor es un rango.
			// El cero a la izquierda delata numeración jerárquica ("000-1" es
			// título 000, artículo 1), no un rango.
			if (
				numeric[3] &&
				!numeric[2] &&
				!/^0\d/.test(numeric[1]!) &&
				Number(numeric[3]) > Number(numeric[1]!)
			) {
				return null;
			}
			// "Artículo 46.BIS": el punto separa el sufijo, no un apartado.
			const dottedSuffix =
				/^\.(bis|ter|tercero|qu[áa]ter|quater|cuarto|quinquies|quinto|sexies|sexto|septies|s[ée]ptimo|octies|octavo|nonies|noveno|decies|d[ée]cimo)\b/i.exec(
					after,
				);
			return {
				kind: "article",
				number: Number(numeric[1]),
				// "Artículo 621-1", "Artículo 1.1-1": subnúmero del código, no un
				// rango. Sin guion, los puntos son apartados y no cambian la
				// designación ("artículo 5.2" sigue siendo el artículo 5).
				suffix: numeric[3]
					? `${numeric[2] ?? ""}-${numeric[3]}`
					: numeric[4]
						? normalizeArticleSuffix(numeric[4])
						: dottedSuffix
							? normalizeArticleSuffix(dottedSuffix[1]!)
							: null,
			};
		}

		const ordinal = ARTICLE_ORDINAL_RE.exec(rest);
		if (ordinal) {
			// La frase puede ser larga ("ciento cuarenta y ocho"): se prueba el
			// prefijo más largo que parsea, no solo las dos primeras palabras.
			const tokens = ordinal[1]!.split(/\s+/);
			let number: number | null = null;
			let phrase = ordinal[1]!;
			for (let end = tokens.length; end >= 1; end--) {
				const candidate = tokens.slice(0, end).join(" ");
				const parsed = parseOrdinal(candidate);
				if (parsed !== null) {
					number = parsed;
					phrase = candidate;
					break;
				}
			}
			let after = rest.slice(phrase.length);
			// "Artículo vigésimo tercero" es el 23, no el 20 ter: tras una
			// decena, la unidad que sigue forma el ordinal. El regex no la
			// incluye en la frase porque esas palabras también son sufijos
			// ("artículo 16 tercero" = 16 ter), pero tras "veinte/vigésimo…"
			// la lectura compuesta es la única posible.
			if (number !== null && number % 10 === 0) {
				const unit = ORDINAL_UNIT_FOLLOW_RE.exec(after);
				const unitValue = unit ? parseOrdinal(unit[1]!) : null;
				if (unit && unitValue !== null && unitValue >= 1 && unitValue <= 9) {
					number += unitValue;
					after = after.slice(unit[0].length);
				}
			}
			if (ARTICLE_GROUP_RE.test(after)) return null;
			if (number !== null) {
				// "Artículo setenta y cinco bis"
				const suffix =
					/^\s+(bis|ter|tercero|qu[áa]ter|quater|cuarto|quinquies|quinto|sexies|sexto|septies|s[ée]ptimo|octies|octavo|nonies|noveno|decies|d[ée]cimo)\b/i.exec(
						after,
					);
				return {
					kind: "article",
					number,
					suffix: suffix ? normalizeArticleSuffix(suffix[1]!) : null,
				};
			}
		}
	}

	return parseDisposicionDesignation(title);
}
