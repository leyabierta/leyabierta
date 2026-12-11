/**
 * Extracción de citas del texto legal español.
 *
 * Tres clases de cita:
 *
 *  - `article`:     "artículo 5", "artículos 34, 36.3", "artículos 5 a 9",
 *                   "art. 5 bis".
 *  - `disposicion`: "disposición adicional sexta", "disposiciones finales
 *                   primera y segunda".
 *  - `norm`:        "Ley 39/2015", "Real Decreto-ley 14/1999", "Orden
 *                   HAP/1370/2014", "Reglamento (UE) 2016/679".
 *
 * Dos señales gobiernan la resolución posterior:
 *
 *  - `scope`: "internal" cuando la cita apunta a la propia norma (por
 *    defecto, que es la convención del BOE) y "external" cuando el texto
 *    añade "de la Constitución", "de la Ley 39/2015", "del Real Decreto…".
 *  - `quoted`: la cita está dentro de un entrecomillado «…». En las leyes de
 *    reforma el texto entre comillas pertenece a la norma reformada, no a la
 *    ley que lo inserta; el linter no la resuelve contra la ley actual.
 *
 * Esto no es un parser jurídico: es un extractor de patrones con las dos
 * salvaguardas que evitan la mayor parte de los falsos positivos. Lo que no
 * se resuelve con confianza se deja fuera, no se inventa.
 */

import { parseDesignationBody } from "../../../shared/src/article-designation.ts";
import {
	type Designation,
	normalizeArticleSuffix,
	parseOrdinal,
} from "./designations.ts";

export type CitationKind = "article" | "disposicion" | "norm";

export interface NormCitation {
	readonly rank: string;
	readonly number: string;
	readonly year: string;
	/** Referencia canónica usada para resolver contra `norms.short_title`. */
	readonly shortTitle: string;
	/**
	 * Cómo sigue la cita en el texto ("de 3 de mayo, de Educación"). Varias
	 * leyes comparten rango, número y año; el título impreso es lo que decide
	 * cuál se está citando.
	 */
	readonly titleHint?: string;
}

/**
 * Texto descriptivo que acompaña a una cita de norma. El BOE escribe
 * "Ley 39/2015, de 1 de octubre, del Procedimiento Administrativo Común";
 * "Ley 2/2006 de Suelo y Urbanismo del País Vasco". Se corta en la primera
 * coma tras el título o en el primer punto y coma para no arrastrar la frase
 * siguiente ("de Educación, el Gobierno fijará…").
 */
function normTitleHint(text: string, end: number): string {
	const tail = text
		.slice(end, end + 160)
		.replace(/\s+/g, " ")
		.replace(/^[\s,;:]+/, "");
	const dated = /^de\s+\d{1,2}\s+de\s+[a-záéíóúñ]+\s*,?\s*(.*)$/i.exec(tail);
	// Sin fecha, solo es título lo que empieza como un título ("del
	// Procedimiento Administrativo…", "sobre el Suelo…"); el resto es la
	// frase que sigue a la cita ("regula el silencio") y no identifica nada.
	const continuable =
		/^(?:de\s|del\s|sobre\s|para\s|por\s|que\s|regulador[ae]s?\s|relativ[oa]s?\s)/i.test(
			tail,
		);
	const hint = dated ? dated[1]! : continuable ? tail : "";
	return (hint.split(/[,.;|"“”«»]/)[0] ?? "").trim().slice(0, 120);
}

export interface Citation {
	readonly kind: CitationKind;
	readonly raw: string;
	/** Offset del inicio de la cita en el texto del bloque. */
	readonly start: number;
	/** Offset del final del destino citado (no de la ventana). */
	readonly end: number;
	readonly quoted: boolean;
	readonly scope: "internal" | "external";
	readonly designation?: Designation;
	/**
	 * Ruta numérica completa de la designación, ya normalizada ("3-1-3" para
	 * "3.1-3", "3.1.3" o "3-1-3"). El linter compara rutas, no apartados:
	 * sin esto, "artículo 3.1.3" y "artículo 3.1.4" eran el mismo artículo 3.
	 */
	readonly path?: string;
	/** La ruta tal como se escribió en la cita ("3.1.3"), para los mensajes. */
	readonly pathRaw?: string;
	readonly norm?: NormCitation;
	/** Norma a la que pertenece un artículo/disposición citado en otra ley. */
	readonly linkedNorm?: NormCitation;
}

/** Rangos de texto entre «…», ambos inclusive. */
function quotedRanges(text: string): Array<readonly [number, number]> {
	const ranges: Array<readonly [number, number]> = [];
	let open = -1;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === "«") {
			if (open === -1) open = i;
		} else if (ch === "»") {
			if (open !== -1) {
				ranges.push([open, i] as const);
				open = -1;
			}
		}
	}
	return ranges;
}

function isQuoted(
	ranges: ReadonlyArray<readonly [number, number]>,
	pos: number,
): boolean {
	return ranges.some(([from, to]) => pos >= from && pos <= to);
}

/**
 * Normas ajenas citadas con nombre y número junto a la referencia. Se mira
 * solo la ventana inmediatamente posterior para no confundir una cita
 * interna con una mención lejana en el mismo párrafo.
 */
const OTHER_NORM_SCOPE =
	/\b(?:de|en|a|al|del|conforme\s+al|seg[uú]n)\s+(?:(?:la|el|los|las|su|sus|dicha|dicho|citada|citado)\s+)?(?:constituci[oó]n(?:\s+espa[ñn]ola)?|estatutos?(?:\s+(?:de\s+autonom[ií]a|b[aá]sico))?|leyes?(?:\s+(?:org[áa]nicas|forales|generales|articuladas|reguladoras|hipotecarias|b[aá]sicas|estatales|concordantes))?\s+\d|leyes?\s+(?:org[áa]nica|foral|general|articulada|reguladora|hipotecaria|b[aá]sica|estatal|concordante)\b|real\s+decretos?[\s-]*(?:ley|legislativo)?\s+(?:\d|[a-záéíóúñ])|decretos?[\s-]*(?:ley|legislativo)?\s+(?:\d|[a-záéíóúñ])|orden\s+[a-z]{2,6}\s*\/|orden\s+(?:de|del)\s+(?:\d|ministerio)|reglamentos?\s+(?:\(|general|[a-záéíóúñ])|directiva|tratado|c[oó]digo(?:\s+(?:civil|penal|de\s+comercio))?|texto\s+refundido|plan\s+[a-záéíóúñ]|programa\s+[a-záéíóúñ]|convenio\s+[a-záéíóúñ]|acuerdo\s+[a-záéíóúñ]|la\s+misma\s+ley|dicha\s+ley|la\s+citada\s+ley|(?:esta|este)\s+[úu]ltim[oa]\s+(?:ley|norma|real\s+decreto|decreto|reglamento)|leyes?\s+(?:org[áa]nica\s+)?(?:del|de)\s+[a-záéíóúñ]|de\s+la\s+misma\b|ley\b|reglamento\b)/i;

/**
 * Sigla pegada a la cita, como aposición: "(artículo 420.2 LOPJ)",
 * "[art. 146.1 a), LRHL]". El BOE abrevia así la norma citada cuando ya la
 * nombró en el mismo apartado.
 */
const ADJACENT_ACRONYM =
	/^[\s)\]]*[,;]?\s*([A-ZÁÉÍÓÚÑ]{2,7}[0-9]*)(?=$|[\s,.;:)])/;

/** Palabras usuales que también se escriben en mayúscula tras una cita. */
const ACRONYM_STOPWORDS =
	/^(?:T[ÍI]TULOS?|CAP[ÍI]TULOS?|SECCI[ÓO]N|SECCIONES|ANEXOS?|ART[ÍI]CULOS?|DISPOSICI[ÓO]N|DISPOSICIONES|NO|S[ÍI]|SER[ÁA]N?|SE|LO|LAS?|LOS|DEL?|AL?)$/i;

/**
 * Otras normas citadas por siglas en mayúscula ("del TRLA", "del RPH", "de
 * la LRSAL"). El BOE abrevia así las normas que ya nombró antes; sin esta
 * regla el artículo citado se comprueba contra la norma actual y aparece
 * como roto. Se exigen dos letras o más y una conexión de cita (de/del/
 * conforme/según), para no confundir «artículo 5 de la ley» con una sigla.
 */
const OTHER_NORM_ACRONYM =
	/\b(?:de|del|conforme\s+al|seg[uú]n)\s+(?:(?:la|el|citad[oa]s?|dich[oa]s?)\s+)?[A-ZÁÉÍÓÚÑ]{2,7}[0-9]*\b/;

/**
 * Anáfora hacia una sigla antes de la cita: "El TRLA, en su artículo 92".
 * El acrónimo y "en su" quedan justo antes del inicio de la cita.
 */
const BACKWARD_ACRONYM_MENTION =
	/\b[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9]{2,6}\s*,\s*(?:en\s+)?(?:su|el|los?|las?)\s*$/;

/**
 * Nombres propios de norma con mayúscula ("la Ley General Tributaria", "el
 * Reglamento General", "la Ley Articulada de Funcionarios"). Las
 * autrorreferencias van en minúscula ("la presente ley", "esta ley"), así que
 * la caja distingue ambos casos sin heurísticas frágiles. Regex sensible a
 * mayúsculas a propósito.
 */
const OTHER_NAMED_NORM =
	/\b(?:de|en|a|al|del|conforme\s+al|seg[uú]n)\s+(?:(?:la|el)\s+)?(?:Ley|Reglamento|Real\s+Decreto|Decreto|Orden)\s+[A-ZÁÉÍÓÚÑ]/;

/**
 * "de la Constitución" sin boundary inicial: el BOE a veces pega el apartado
 * con la preposición ("149.1.25.ade la Constitución").
 */
const CONSTITUCION_DE = /de\s+la\s+constituci[oó]n(?:\s+espa[ñn]ola)?/i;

/** "de esta ley", "del presente reglamento"…: sin duda, la propia norma. */
const SAME_NORM_SCOPE =
	/\b(?:de|en|del|a|al)\s+(?:la\s+presente\s+(?:ley|norma|orden|resoluci[oó]n)|esta\s+ley|este\s+estatuto|el\s+presente\s+estatuto|esta\s+orden|la\s+presente\s+orden|este\s+reglamento|el\s+presente\s+reglamento|este\s+real\s+decreto|el\s+presente\s+real\s+decreto|este\s+decreto|el\s+presente\s+decreto|esta\s+resoluci[oó]n|la\s+presente\s+resoluci[oó]n|este\s+acuerdo|el\s+presente\s+acuerdo|este\s+texto\s+refundido|el\s+presente\s+texto\s+refundido|este\s+c[oó]digo|el\s+presente\s+c[oó]digo|la\s+presente\s+disposici[oó]n)\b/i;

/**
 * Mención de otra norma *antes* de la cita: "La Constitución Española, en su
 * artículo 130.1", "el Estatuto de Autonomía de Aragón … en su artículo 35".
 * La anáfora es la causa principal de falsos positivos internos, así que la
 * ventana es amplia (dos frases): preferimos no comprobar una cita a inventar
 * un hallazgo.
 */
const BACKWARD_NORM_MENTION = new RegExp(
	"\\b(?:la\\s+)?(?:" +
		[
			"constituci[oó]n(?:\\s+espa[ñn]ola)?",
			"estatuto(?:\\s+(?:de\\s+autonom[ií]a|b[aá]sico))?",
			"ley(?:\\s+(?:org[áa]nica|foral))?\\s+\\d{1,4}\\s*\\/\\s*\\d{4}",
			"ley\\s+de\\s+\\d{1,4}",
			"ley\\s+(?:de|del)\\s+[a-záéíóúñ]{3,}",
			"real\\s+decreto(?:-ley|\\s+legislativo)?\\s+\\d{1,4}\\s*\\/\\s*\\d{4}",
			"decreto(?:-ley|\\s+legislativo)?\\s+\\d{1,4}\\s*\\/\\s*\\d{4}",
			"c[oó]digo\\s+(?:civil|penal|de\\s+comercio)",
			"texto\\s+refundido",
		].join("|") +
		")\\b",
	"i",
);

function classifyScope(
	text: string,
	start: number,
	end: number,
): "internal" | "external" {
	// Las comillas tipográficas envuelven el nombre de la norma citada ("de la
	// «Ley 39/2015»"); se sustituyen por espacios, sin mover posiciones, para
	// que las señales de alcance encajen con y sin comillas.
	const after = text.slice(end, end + 160).replace(/["«»“”']/g, " ");
	// Gana la señal más cercana, no el orden de comprobación: en "reconocido
	// en el artículo 21 de la Constitución, se ejercerá conforme a la presente
	// Ley Orgánica" la autrorreferencia está más lejos que la Constitución y
	// no debe convertir la cita en interna.
	const signals: Array<{ at: number; scope: "internal" | "external" }> = [];
	const same = SAME_NORM_SCOPE.exec(after);
	if (same) signals.push({ at: same.index, scope: "internal" });
	const named = OTHER_NAMED_NORM.exec(after);
	if (named) signals.push({ at: named.index, scope: "external" });
	const other = OTHER_NORM_SCOPE.exec(after);
	if (other) signals.push({ at: other.index, scope: "external" });
	const acronym = OTHER_NORM_ACRONYM.exec(after);
	if (acronym) signals.push({ at: acronym.index, scope: "external" });
	const constitucion = CONSTITUCION_DE.exec(after);
	if (constitucion) signals.push({ at: constitucion.index, scope: "external" });
	const adjacent = ADJACENT_ACRONYM.exec(after);
	if (adjacent && !ACRONYM_STOPWORDS.test(adjacent[1]!)) {
		signals.push({ at: adjacent.index, scope: "external" });
	}
	if (signals.length > 0) {
		signals.sort((a, b) => a.at - b.at);
		return signals[0]!.scope;
	}

	const before = text.slice(Math.max(0, start - 400), start);
	if (BACKWARD_NORM_MENTION.test(before)) return "external";
	if (BACKWARD_ACRONYM_MENTION.test(before)) return "external";

	return "internal";
}

interface ArticleItem {
	readonly number: number;
	readonly suffix: string | null;
	readonly start: number;
	readonly end: number;
	/** Ruta numérica completa ("3-1-3") y su forma escrita ("3.1.3"). */
	readonly path?: string;
	readonly pathRaw?: string;
}

// "artículo 5" (sin punto) o "art. 5" / "arts. 5"; "artículo. 7" es el final
// de una frase seguido de la lista numerada del apartado siguiente, no una
// cita.
const ARTICLE_HEAD = /\b(?:art[íi]culos?|arts?\.?)\s+/gi;
const ARTICLE_NUMBER =
	/^(\d{1,3})((?:\.\d+)*)(?:-(\d{1,3}))?(?:\s*(bis|ter|tercero|qu[áa]ter|quater|cuarto|quinquies|quinto|sexies|sexto|septies|s[ée]ptimo|octies|octavo|nonies|noveno|decies|d[ée]cimo))?/i;

function skipSpaces(text: string, from: number): number {
	let i = from;
	while (i < text.length && /\s/.test(text[i]!)) i++;
	return i;
}

function parseArticleNumber(text: string, from: number): ArticleItem | null {
	const start = skipSpaces(text, from);
	const match = ARTICLE_NUMBER.exec(text.slice(start));
	if (!match) return null;
	// "Artículo 621-1", "Artículo 1.1-1" (códigos catalanes): el subnúmero
	// forma parte de la designación, igual que en el título del bloque. Sin
	// guion, "artículo 5.2" es el apartado 2 del artículo 5, no otra entidad.
	// "artículo 13.3 bis" es el apartado 3 bis del artículo 13: el bis no
	// convierte el artículo en 13 bis. "Artículo 92 bis.10" sí es el 92 bis.
	const suffix = match[3]
		? `${match[2] ?? ""}-${match[3]}`
		: match[4] && !match[2]
			? normalizeArticleSuffix(match[4])
			: null;
	// La ruta completa se lee del texto original, no del match de arriba: el
	// match corta en el sufijo y deja fuera la cola de la ruta
	// ("3 bis.1-2"). Si no hay ruta, se usa el número solo.
	const body = parseDesignationBody(text.slice(start));
	return {
		number: Number(match[1]),
		suffix,
		start,
		end: start + match[0].length,
		path: body?.path ?? String(Number(match[1])),
		pathRaw: body?.raw ?? match[1]!,
	};
}

/**
 * Lee la lista que sigue a "artículo(s)": números separados por comas o "y",
 * y rangos "5 a 9" (se expanden hasta 100 elementos).
 */
function parseArticleList(
	text: string,
	from: number,
	pluralHead: boolean,
): { items: ArticleItem[]; end: number } {
	const items: ArticleItem[] = [];
	let i = from;

	while (items.length < 100) {
		const item = parseArticleNumber(text, i);
		if (!item) break;
		items.push(item);
		i = item.end;

		const separator = /^\s*(,|y|e|a|al|hasta)\s*/i.exec(text.slice(i));
		if (!separator) break;

		const token = separator[1]!.toLowerCase();
		// "el artículo 32, 2": el 2 es un apartado, no un segundo artículo.
		if (token === "," && !pluralHead) break;
		i += separator[0].length;

		if (token === "a" || token === "al" || token === "hasta") {
			const last = parseArticleNumber(text, i);
			if (!last) break;
			const firstNumber = item.number;
			const lastNumber = last.number;
			if (lastNumber > firstNumber && lastNumber - firstNumber <= 100) {
				for (let n = firstNumber + 1; n <= lastNumber; n++) {
					items.push({
						number: n,
						suffix: null,
						start: item.start,
						end: last.end,
						path: String(n),
						pathRaw: String(n),
					});
				}
			} else {
				items.push(last);
			}
			i = last.end;
			// "artículos 5 a 9 y 12": tras el rango puede seguir una lista.
			const afterRange = /^\s*(?:,|y|e)\s*/i.exec(text.slice(i));
			if (afterRange) i += afterRange[0].length;
		}
	}

	return { items, end: i };
}

function extractArticleCitations(
	text: string,
	quotes: ReadonlyArray<readonly [number, number]>,
): Citation[] {
	const citations: Citation[] = [];
	ARTICLE_HEAD.lastIndex = 0;

	let head: RegExpExecArray | null = ARTICLE_HEAD.exec(text);
	while (head !== null) {
		const pluralHead = /\b(?:art[íi]culos|arts\.)/i.test(head[0]);
		const list = parseArticleList(
			text,
			head.index + head[0].length,
			pluralHead,
		);
		// La lista entera comparte alcance: "artículos 15 a 22 del Reglamento
		// (UE)" es externa para todos sus números, no solo para el último.
		const scope = classifyScope(text, head.index, list.end);
		for (const item of list.items) {
			citations.push({
				kind: "article",
				raw: text.slice(head.index, item.end).replace(/\s+/g, " ").trim(),
				start: head.index,
				end: item.end,
				quoted: isQuoted(quotes, head.index),
				scope,
				designation: {
					kind: "article",
					number: item.number,
					suffix: item.suffix,
				},
				path: item.path,
				pathRaw: item.pathRaw,
			});
		}
		// `exec` con /g avanza aunque el cuerpo no lo haga; forzamos avance si
		// la lista no consumió nada (no debería ocurrir: la cabeza ya avanzó).
		head = ARTICLE_HEAD.exec(text);
	}

	return citations;
}

const DISPOSICION_HEAD =
	/\bdisposici[oó]n(?:es)?\s+(adicional(?:es)?|transitori(?:a|as)|derogatori(?:a|as)|final(?:es)?)\s+/gi;

const DISPOSICION_NUMBER =
	/^(?:\d{1,2}(?:\.?\s*[ªº])?|[a-záéíóúüñ]+(?:\s+[a-záéíóúüñ]+)?)/i;

function parseDisposicionNumber(
	text: string,
	from: number,
): { number: number; end: number } | null {
	const start = skipSpaces(text, from);
	const match = DISPOSICION_NUMBER.exec(text.slice(start));
	if (!match) return null;

	const full = match[0];
	const end = start + full.length;
	const direct = parseOrdinal(full);
	if (direct !== null) return { number: direct, end };

	// La regex captura hasta dos palabras ("primera de", "segunda y"); si no
	// es un ordinal, probamos con la primera palabra.
	const firstWord = full.split(/\s+/)[0] ?? full;
	const single = parseOrdinal(firstWord);
	if (single !== null) {
		return { number: single, end: start + firstWord.length };
	}
	return null;
}

function canonicalDisposicionSubtype(
	raw: string,
): "adicional" | "transitoria" | "derogatoria" | "final" {
	const normalized = raw.toLowerCase();
	if (normalized.startsWith("adicional")) return "adicional";
	if (normalized.startsWith("transitori")) return "transitoria";
	if (normalized.startsWith("derogatori")) return "derogatoria";
	return "final";
}

function extractDisposicionCitations(
	text: string,
	quotes: ReadonlyArray<readonly [number, number]>,
): Citation[] {
	const citations: Citation[] = [];
	DISPOSICION_HEAD.lastIndex = 0;

	let head: RegExpExecArray | null = DISPOSICION_HEAD.exec(text);
	while (head !== null) {
		const subtype = canonicalDisposicionSubtype(head[1]!);
		let i = head.index + head[0].length;

		// "disposiciones adicionales primera y segunda" → dos citas.
		for (let count = 0; count < 20; count++) {
			const item = parseDisposicionNumber(text, i);
			if (!item) break;
			citations.push({
				kind: "disposicion",
				raw: text.slice(head.index, item.end).replace(/\s+/g, " ").trim(),
				start: head.index,
				end: item.end,
				quoted: isQuoted(quotes, head.index),
				scope: classifyScope(text, head.index, item.end),
				designation: {
					kind: "disposicion",
					subtype,
					number: item.number,
				},
			});
			i = item.end;

			const separator = /^\s*(,|y|e)\s*/i.exec(text.slice(i));
			if (!separator) break;
			i += separator[0].length;
		}

		head = DISPOSICION_HEAD.exec(text);
	}

	return citations;
}

const NORM_CITATION =
	/\b(ley(?:\s+(?:org[áa]nica|foral))?|real\s+decreto(?:[\s-]+ley|[\s-]+legislativo)?|decreto(?:[\s-]+ley|[\s-]+legislativo)?|orden|resoluci[oó]n)\s+(\d{1,4})\/(\d{4})\b/gi;

/** Las normas de la UE se citan año/número: "Reglamento (UE) 2016/679". */
const EU_NORM_CITATION =
	/\b(reglamento\s+\(ue\)|directiva(?:\s+\(ue\))?)\s+(\d{4})\/(\d{1,4})\b/gi;

const ORDEN_CITATION =
	/\borden\s+([a-z]{2,6})\s*\/\s*(\d{1,6})\s*\/\s*(\d{4})\b/gi;

export function canonicalRank(raw: string): string {
	const normalized = raw
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();

	if (normalized.includes("ley") && normalized.includes("foral")) {
		return "Ley Foral";
	}
	if (normalized.includes("ley") && normalized.includes("organica")) {
		return "Ley Orgánica";
	}
	if (normalized.startsWith("ley")) return "Ley";
	if (/real decreto[\s-]*ley/.test(normalized)) return "Real Decreto-ley";
	if (/real decreto[\s-]*legislativo/.test(normalized)) {
		return "Real Decreto Legislativo";
	}
	if (normalized.startsWith("real decreto")) return "Real Decreto";
	if (/^decreto[\s-]*ley/.test(normalized)) return "Decreto-ley";
	if (/decreto[\s-]*legislativo/.test(normalized)) {
		return "Decreto Legislativo";
	}
	if (normalized.startsWith("decreto")) return "Decreto";
	if (normalized.startsWith("orden")) return "Orden";
	if (normalized.startsWith("resolucion")) return "Resolución";
	if (normalized.startsWith("reglamento")) return "Reglamento (UE)";
	if (normalized.startsWith("directiva")) return "Directiva";
	return raw.trim();
}

function extractNormCitations(
	text: string,
	quotes: ReadonlyArray<readonly [number, number]>,
): Citation[] {
	const citations: Citation[] = [];
	NORM_CITATION.lastIndex = 0;
	ORDEN_CITATION.lastIndex = 0;
	EU_NORM_CITATION.lastIndex = 0;

	let match: RegExpExecArray | null = NORM_CITATION.exec(text);
	while (match !== null) {
		const rank = canonicalRank(match[1]!);
		const number = match[2]!;
		const year = match[3]!;
		citations.push({
			kind: "norm",
			raw: match[0],
			start: match.index,
			end: match.index + match[0].length,
			quoted: isQuoted(quotes, match.index),
			scope: "external",
			norm: {
				rank,
				number,
				year,
				shortTitle: `${rank} ${number}/${year}`,
				titleHint: normTitleHint(text, match.index + match[0].length),
			},
		});
		match = NORM_CITATION.exec(text);
	}

	let orden: RegExpExecArray | null = ORDEN_CITATION.exec(text);
	while (orden !== null) {
		const sigla = orden[1]!.toUpperCase();
		const number = orden[2]!;
		const year = orden[3]!;
		citations.push({
			kind: "norm",
			raw: orden[0],
			start: orden.index,
			end: orden.index + orden[0].length,
			quoted: isQuoted(quotes, orden.index),
			scope: "external",
			norm: {
				rank: "Orden",
				number,
				year,
				shortTitle: `Orden ${sigla}/${number}/${year}`,
				titleHint: normTitleHint(text, orden.index + orden[0].length),
			},
		});
		orden = ORDEN_CITATION.exec(text);
	}

	let eu: RegExpExecArray | null = EU_NORM_CITATION.exec(text);
	while (eu !== null) {
		const rank = canonicalRank(eu[1]!);
		const year = eu[2]!;
		const number = eu[3]!;
		citations.push({
			kind: "norm",
			raw: eu[0],
			start: eu.index,
			end: eu.index + eu[0].length,
			quoted: isQuoted(quotes, eu.index),
			scope: "external",
			norm: {
				rank,
				number,
				year,
				shortTitle: `${rank} ${year}/${number}`,
				titleHint: normTitleHint(text, eu.index + eu[0].length),
			},
		});
		eu = EU_NORM_CITATION.exec(text);
	}

	return citations;
}

/**
 * Entre el artículo y la ley numerada puede nombrarse otro instrumento sin
 * número: "artículo 107 del Código civil … operada por la Ley 11/2003",
 * "artículo 96.3 del Reglamento de la Ley Orgánica 4/2000", "artículo 102 del
 * Tratado de Funcionamiento de la Unión Europea … y de la Ley 3/2013". El
 * artículo pertenece a ese instrumento; enlazarlo con la ley que sigue da un
 * dangling contra la norma equivocada.
 */
const CONTAINER_NORM_GAP =
	/\b(?:reglamentos?|c[oó]digos?|tratados?|estatutos?|constituciones?|constituci[oó]n|texto\s+refundido|directivas?|convenios?|acuerdos?|ordenanzas?|(?:dicha|la\s+misma|la\s+citada|esta)\s+ley|ley\s+(?:de|del|sobre|para|org[áa]nica\s+de|foral\s+de)\s+[a-záéíóúñ]|de\s+conformidad\s+con|de\s+acuerdo\s+con|en\s+relaci[oó]n\s+con|sin\s+perjuicio\s+de|a\s+los\s+efectos\s+de|y\s+en\b)\b/i;

/**
 * Una sigla entre el artículo y la norma numerada ("del TRLA, por lo
 * dispuesto en el Real Decreto 1620/2007") identifica otra norma: el
 * artículo es de la sigla, no de la que sigue.
 */
const GAP_ACRONYM = /\b[A-ZÁÉÍÓÚÑ]{2,7}[0-9]*\b/;

/**
 * "El artículo 5 de la Ley 39/2015": asocia la cita de artículo con la norma
 * que aparece a continuación, para poder comprobar el artículo en su ley.
 * Solo se enlaza a menos de 60 caracteres y sin otra cita en medio; fuera de
 * ese patrón la referencia no se puede atribuir con seguridad.
 */
function linkNormTargets(citations: Citation[], text: string): void {
	for (let i = 0; i < citations.length; i++) {
		const citation = citations[i]!;
		if (citation.kind === "norm") continue;
		if (citation.scope !== "external" || citation.quoted) continue;

		for (let j = i + 1; j < citations.length; j++) {
			const next = citations[j]!;
			if (next.start < citation.end) continue; // misma cabeza de lista
			if (next.start - citation.end > 60) break;
			if (next.kind === "norm" && next.norm) {
				const gap = text.slice(citation.end, next.start);
				if (!CONTAINER_NORM_GAP.test(gap) && !GAP_ACRONYM.test(gap)) {
					(citation as { linkedNorm?: NormCitation }).linkedNorm = next.norm;
				}
			}
			break;
		}
	}
}

/** Extrae todas las citas de un bloque, en orden de aparición. */
export function extractCitations(text: string): Citation[] {
	if (!text) return [];
	const quotes = quotedRanges(text);

	const citations = [
		...extractArticleCitations(text, quotes),
		...extractDisposicionCitations(text, quotes),
		...extractNormCitations(text, quotes),
	].sort((a, b) => a.start - b.start || a.end - b.end);

	linkNormTargets(citations, text);
	return citations;
}
