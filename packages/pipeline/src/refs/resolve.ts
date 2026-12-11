/**
 * Resolución de citas de norma contra el corpus.
 *
 * El corpus identifica cada norma por su `shortTitle` ("Ley 39/2015", "Real
 * Decreto 123/2001", "Orden HAP/1370/2014"). El índice reduce todos ellos a
 * una clave `rango|número/año` para poder resolver una cita sin depender de
 * espacios, guiones ni mayúsculas.
 *
 * La resolución es deliberadamente conservadora: cuando el número y el año
 * existen bajo otro rango (típico de "Ley 3/2018" frente a "Ley Orgánica
 * 3/2018") no se elige uno al azar; se marca como ambiguo y el linter no
 * informa de él. Un falso positivo aquí cuesta más que un hallazgo omitido.
 */

import { canonicalRank, type NormCitation } from "./extract.ts";

export interface NormRecord {
	readonly id: string;
	readonly shortTitle: string;
	/** Título completo del BOE, si se conoce. Desambigua entre homónimas. */
	readonly title?: string;
	readonly status: string;
	/**
	 * Código ELI de jurisdicción (`es`, `es-ar`, `es-ct`…). No basta con
	 * `country`: "Ley 5/1999" identifica siete leyes autonómicas distintas.
	 */
	readonly jurisdiction: string;
	/** Designaciones estructurales de los bloques actuales de la norma. */
	readonly designations: ReadonlySet<string>;
	/**
	 * Rutas numéricas de los bloques y sus ancestros ("13", "13-1",
	 * "13-1-1"), para comprobar la numeración jerárquica de los códigos en
	 * las citas a otra ley. Opcional: los índices construidos a mano en las
	 * pruebas solo necesitan `designations`.
	 */
	readonly designationPaths?: ReadonlySet<string>;
	/** Rutas completas de bloque, sin ancestros. */
	readonly designationPathKeys?: ReadonlySet<string>;
	/** Rangos de artículos agrupados por el BOE en un solo bloque. */
	readonly articleRanges: ReadonlyArray<readonly [number, number]>;
	/** Cuántas designaciones de cada clase existen (0 = no verificable). */
	readonly articleDesignations: number;
	readonly disposicionDesignations: number;
}

export interface NormIndex {
	readonly byId: ReadonlyMap<string, NormRecord>;
	/** `rango|número/año` → normas (una por país en el caso autonómico). */
	readonly byKey: ReadonlyMap<string, readonly NormRecord[]>;
	/** `número/año` → normas, para detectar el caso "mismo número, otro rango". */
	readonly byNumberYear: ReadonlyMap<string, readonly NormRecord[]>;
}

// El rango acaba en letra, así que el `\s+` que sigue no compite con él: un
// `[...,\s-]+?` delante de `\s+` puede retroceder sobre rachas de espacios
// (lo señaló CodeQL).
const SHORT_TITLE_NUMBER_RE =
	/^([a-záéíóúñ]+(?:[ -][a-záéíóúñ]+)*)\s+(\d{1,4})\s*\/\s*(\d{4})\b/i;
const SHORT_TITLE_ORDEN_RE =
	/^orden\s+([a-z]{2,6})\s*\/\s*(\d{1,6})\s*\/\s*(\d{4})\b/i;

function normalizeNumber(raw: string): string {
	return raw.replace(/^0+(?=\d)/, "");
}

export function normKey(rank: string, number: string, year: string): string {
	return `${rank}|${normalizeNumber(number)}/${year}`;
}

export function numberYearKey(number: string, year: string): string {
	return `${normalizeNumber(number)}/${year}`;
}

/**
 * Convierte un `shortTitle` del corpus en una cita de norma canónica.
 * Devuelve null para títulos sin número ("Ley de 17 de julio de…").
 */
export function parseNormShortTitle(shortTitle: string): NormCitation | null {
	const title = shortTitle.trim();

	const orden = SHORT_TITLE_ORDEN_RE.exec(title);
	if (orden) {
		const sigla = orden[1]!.toUpperCase();
		const number = orden[2]!;
		const year = orden[3]!;
		return {
			rank: "Orden",
			number,
			year,
			shortTitle: `Orden ${sigla}/${number}/${year}`,
		};
	}

	const match = SHORT_TITLE_NUMBER_RE.exec(title);
	if (!match) return null;

	const rank = canonicalRank(match[1]!);
	const number = match[2]!;
	const year = match[3]!;
	return { rank, number, year, shortTitle: `${rank} ${number}/${year}` };
}

export function buildNormIndex(records: Iterable<NormRecord>): NormIndex {
	const byId = new Map<string, NormRecord>();
	const byKey = new Map<string, NormRecord[]>();
	const byNumberYear = new Map<string, NormRecord[]>();

	for (const record of records) {
		byId.set(record.id, record);

		const parsed = parseNormShortTitle(record.shortTitle);
		if (!parsed) continue;

		const key = normKey(parsed.rank, parsed.number, parsed.year);
		const bucket = byKey.get(key);
		if (bucket) bucket.push(record);
		else byKey.set(key, [record]);

		const nyKey = numberYearKey(parsed.number, parsed.year);
		const nyBucket = byNumberYear.get(nyKey);
		if (nyBucket) nyBucket.push(record);
		else byNumberYear.set(nyKey, [record]);
	}

	return { byId, byKey, byNumberYear };
}

export interface Resolution {
	readonly record: NormRecord;
	/** false si se resolvió por número y año, no por rango exacto. */
	readonly exactRank: boolean;
}

/**
 * Palabras que aparecen en casi cualquier título y no identifican una norma.
 * Los meses y los ordinales tampoco: "de 3 de mayo" no distingue dos leyes.
 */
const TITLE_STOPWORDS = new Set([
	"abril",
	"adicional",
	"agosto",
	"administracion",
	"administraciones",
	"aprobado",
	"aprobada",
	"articulo",
	"articulos",
	"basica",
	"basico",
	"comun",
	"comunidad",
	"conforme",
	"constitucion",
	"decreto",
	"derecho",
	"desarrollo",
	"desde",
	"dicha",
	"dicho",
	"diciembre",
	"disposicion",
	"disposiciones",
	"entre",
	"enero",
	"espanol",
	"espanola",
	"espana",
	"establece",
	"establecido",
	"establecida",
	"estado",
	"estatal",
	"estatuto",
	"febrero",
	"funcionamiento",
	"general",
	"gobierno",
	"gestion",
	"hacienda",
	"julio",
	"junio",
	"ley",
	"marzo",
	"mayo",
	"materia",
	"mediante",
	"medidas",
	"mismo",
	"misma",
	"modificado",
	"modificada",
	"norma",
	"normas",
	"noviembre",
	"octubre",
	"organizacion",
	"orden",
	"presente",
	"prevencion",
	"proteccion",
	"publica",
	"publico",
	"real",
	"redaccion",
	"regimen",
	"reglamento",
	"relaciones",
	"sector",
	"seguridad",
	"segun",
	"septiembre",
	"servicios",
	"siguiente",
	"siguientes",
	"sistema",
	"sobre",
	"texto",
	"todas",
	"todos",
	"tramitacion",
	"refundido",
]);

function foldAccents(value: string): string {
	return value
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
}

function titleTokens(hint: string | undefined): string[] {
	if (!hint) return [];
	const tokens = foldAccents(hint)
		.split(/[^a-z0-9]+/)
		.filter((token) => token.length >= 5 && !TITLE_STOPWORDS.has(token));
	return [...new Set(tokens)];
}

/**
 * Elige la candidata cuyo título recoge lo que la cita dice de ella
 * ("de 3 de mayo, de Educación", "de Suelo y Urbanismo del País Vasco").
 * Sin una ganadora clara no se elige: el título es la única evidencia fiable
 * cuando rango, número y año coinciden entre varias leyes.
 */
function pickByTitle(
	candidates: readonly NormRecord[],
	hint: string | undefined,
): NormRecord | null {
	const tokens = titleTokens(hint);
	if (tokens.length === 0) return null;

	let best: NormRecord | null = null;
	let bestScore = 0;
	let tied = false;
	for (const candidate of candidates) {
		const haystack = foldAccents(
			`${candidate.title ?? ""} ${candidate.shortTitle}`,
		);
		const score = tokens.filter((token) => haystack.includes(token)).length;
		// Hacen falta dos palabras del título (o todas, si la pista tiene una):
		// una sola coincidencia genérica ("personal", "contratos") no
		// identifica una norma.
		if (score < Math.min(tokens.length, 2)) continue;
		if (score > bestScore) {
			best = candidate;
			bestScore = score;
			tied = false;
		} else if (score === bestScore && score > 0) {
			tied = true;
		}
	}
	return best && !tied ? best : null;
}

function titleMatches(
	record: NormRecord,
	tokens: readonly string[],
	minScore = 1,
): boolean {
	const haystack = foldAccents(`${record.title ?? ""} ${record.shortTitle}`);
	let score = 0;
	for (const token of tokens) {
		if (haystack.includes(token)) score++;
	}
	return score >= minScore;
}

/**
 * Elige entre candidatas con la misma clave. Si no hay una de la misma
 * jurisdicción ni una única candidata, no se elige: "Ley 5/1999" puede ser
 * siete leyes autonómicas distintas y adivinar produce falsos hallazgos.
 */
function pickByJurisdiction(
	candidates: readonly NormRecord[],
	preferJurisdiction: string,
): NormRecord | null {
	if (candidates.length === 0) return null;
	const same = candidates.find((c) => c.jurisdiction === preferJurisdiction);
	if (same) return same;
	if (candidates.length === 1) {
		const only = candidates[0]!;
		// Una ley estatal no cita "la Ley 17/1989" para referirse a una ley
		// autonómica: si la estatal no está en el corpus, la única candidata
		// autonómica no es ella (la "Ley 17/1989" del régimen del personal
		// militar no es la "Ley 17/1989" gallega de escalas de personal).
		if (preferJurisdiction === "es" && only.jurisdiction !== "es") return null;
		return only;
	}

	const jurisdictions = new Set(candidates.map((c) => c.jurisdiction));
	// Varias candidatas de una misma jurisdicción conocida (duplicados del
	// corpus) son la misma norma; varias de jurisdicción desconocida ("")
	// siguen siendo ambiguas.
	if (jurisdictions.size === 1 && candidates[0]!.jurisdiction !== "") {
		return candidates[0]!;
	}

	return null;
}

/**
 * Normas de la UE: se citan año/número ("Reglamento (UE) 2016/679"), al
 * revés que las españolas, y no forman parte del corpus. Sin este filtro,
 * "Reglamento (UE) 2016/679" se resolvería contra el Real Decreto 679/2016
 * por coincidir número y año.
 */
const EU_RANK_RE = /^(?:reglamento \(ue\)|directiva|decisi[oó]n|tratado)$/i;

export function resolveNormCitation(
	index: NormIndex,
	citation: NormCitation,
	preferJurisdiction: string,
): Resolution | null {
	if (EU_RANK_RE.test(citation.rank)) return null;
	const exact = index.byKey.get(
		normKey(citation.rank, citation.number, citation.year),
	);
	const alternatives =
		index.byNumberYear.get(numberYearKey(citation.number, citation.year)) ?? [];

	// 1. El título impreso desambigua dentro del rango citado. "Ley 2/2006, de
	// 3 de mayo, de Educación" no es la Ley 2/2006 de los ópticos.
	const exactByTitle = exact ? pickByTitle(exact, citation.titleHint) : null;
	if (exactByTitle) return { record: exactByTitle, exactRank: true };

	// 2. El BOE omite a veces el calificativo del rango ("Ley 5/1985" por "Ley
	// Orgánica 5/1985"). Si ninguna candidata del rango citado encaja con el
	// título, pero una de otro rango con el mismo número y año sí, es esa.
	if (exact?.length) {
		const anyByTitle = pickByTitle(alternatives, citation.titleHint);
		if (anyByTitle) {
			return { record: anyByTitle, exactRank: exact.includes(anyByTitle) };
		}
	}

	const exactMatch = exact
		? pickByJurisdiction(exact, preferJurisdiction)
		: null;
	if (exactMatch) {
		// La candidata elegida por jurisdicción no vale si el título impreso la
		// contradice. Una sola coincidencia genérica ("personal", "contratos")
		// no corrobora una homónima; menos aún una candidata cuyo título no
		// recoge nada de lo que la cita dice de ella: desde una ley balear, la
		// "Ley 9/2017, de 8 de noviembre, de contratos del sector público" no es
		// la Ley 9/2017 balear de corridas de toros. Sin pista de título se
		// mantiene la preferencia por jurisdicción: una ley autonómica cita
		// constantemente leyes estatales por su número.
		const tokens = titleTokens(citation.titleHint);
		if (
			tokens.length > 0 &&
			!titleMatches(exactMatch, tokens, Math.min(tokens.length, 2))
		) {
			return null;
		}
		return { record: exactMatch, exactRank: true };
	}

	// 3. Mismo número y año bajo otro rango: la coincidencia por sí sola no
	// identifica la norma ("Ley 11/1983" no es la "Ley Orgánica 11/1983" de
	// Reforma Universitaria). Solo se acepta con el título impreso de acuerdo.
	const anyByTitle = pickByTitle(alternatives, citation.titleHint);
	if (!anyByTitle) return null;
	return { record: anyByTitle, exactRank: false };
}

/**
 * ¿Existe el número/año bajo otro rango? Sirve para no informar como
 * "fuera del corpus" lo que probablemente sea una discrepancia de rango.
 */
export function hasNumberYearAlternative(
	index: NormIndex,
	citation: NormCitation,
): boolean {
	if (EU_RANK_RE.test(citation.rank)) return false;
	const alternatives = index.byNumberYear.get(
		numberYearKey(citation.number, citation.year),
	);
	return alternatives !== undefined && alternatives.length > 0;
}
