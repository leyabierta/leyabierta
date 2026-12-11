/**
 * El linter estructural de referencias.
 *
 * Cuatro comprobaciones, todas verificables sin interpretar el contenido:
 *
 *  - reference / dangling        una cita a un artículo o disposición que no
 *                                existe en la norma (propia o de otra ley).
 *  - numbering / duplicate       dos bloques con la misma designación.
 *  - currency / target-derogated la norma citada figura como derogada.
 *  - coverage / not-in-corpus    la norma citada no está en el corpus.
 *
 * Las dos primeras son estructurales: o el bloque existe o no. Las dos
 * últimas dependen de metadatos (estado, cobertura) y se marcan como
 * "mechanical". Ninguna afirma nada sobre el significado de una frase.
 *
 * Salvaguardas contra falsos positivos (cada una corresponde a un patrón
 * observado en el corpus):
 *
 *  - texto entre «…»: pertenece a la norma reformada, no a la que lo inserta;
 *  - disposiciones derogatorias y frases con "deroga": una referencia a algo
 *    que se deroga no es una referencia rota;
 *  - "nuevo artículo N": el artículo se está creando, no se está citando;
 *  - normas sin designaciones parseables: no se comprueba lo que no se puede
 *    verificar.
 */

import { parseArticleDesignation } from "../../../shared/src/article-designation.ts";
import {
	type Designation,
	type DisposicionDesignation,
	type DisposicionSubtype,
	designationKey,
	isArticleFragment,
	parseArticleRange,
	parseBlockDesignation,
	parseDisposicionDesignation,
} from "./designations.ts";
import {
	type Citation,
	extractCitations,
	type NormCitation,
} from "./extract.ts";
import {
	hasNumberYearAlternative,
	type NormIndex,
	resolveNormCitation,
} from "./resolve.ts";

export type FindingFamily = "reference" | "numbering" | "currency" | "coverage";

export type FindingKind =
	| "dangling"
	| "duplicate"
	| "target-derogated"
	| "not-in-corpus";

export type FindingBasis = "structural" | "mechanical";

export interface RefFinding {
	readonly normId: string;
	readonly blockId: string;
	readonly family: FindingFamily;
	readonly kind: FindingKind;
	readonly basis: FindingBasis;
	/** Texto de la cita tal como aparece. */
	readonly citation: string;
	/** Destino normalizado: clave de designación o `Ley 39/2015#a:5`. */
	readonly target: string;
	readonly message: string;
	readonly offset: number;
	readonly context: string;
}

export interface LintBlock {
	readonly id: string;
	readonly title: string;
	readonly text: string;
	/** Tipo de bloque del BOE (`precepto`, `preambulo`, …). */
	readonly type?: string;
}

export interface LintableNorm {
	readonly id: string;
	readonly shortTitle: string;
	/** Título completo del BOE, cuando se conoce. */
	readonly title?: string;
	readonly status: string;
	readonly jurisdiction: string;
	/** Rango del BOE (`ley`, `real_decreto`, `orden`…), cuando se conoce. */
	readonly rank?: string;
	readonly blocks: readonly LintBlock[];
}

export interface LintOptions {
	/** Índice del corpus; sin él solo se comprueban referencias internas. */
	readonly index?: NormIndex;
}

export interface DesignationSummary {
	/** Clave de designación → ids de bloque que la usan. */
	readonly byKey: ReadonlyMap<string, readonly string[]>;
	/** Id de bloque → su designación. */
	readonly own: ReadonlyMap<string, Designation>;
	/**
	 * Id de bloque → ruta numérica completa, cuando el título la tiene
	 * ("Artículo 3.1-3" → `3-1-3`). `own` sigue guardando la lectura de
	 * siempre (artículo 3, sufijo ".1-3"); la ruta es la que distingue 28.1.1
	 * de 28.1.4 y la que casa la cita "artículo 1.1.3" con el bloque.
	 */
	readonly articlePath: ReadonlyMap<
		string,
		{ readonly path: string; readonly raw: string }
	>;
	/**
	 * Todas las rutas de bloque y sus ancestros por segmento ("13", "13-1",
	 * "13-1-1"): una cita al artículo 13 vale si existe su 13.1-1.
	 */
	readonly articlePaths: ReadonlySet<string>;
	/** Rutas completas de bloque, sin los ancestros: `3-1-3`, no `3-1`. */
	readonly articlePathKeys: ReadonlySet<string>;
	/** Bloques que son un fragmento de un artículo, no el artículo entero. */
	readonly fragments: ReadonlySet<string>;
	/** Rangos de artículos agrupados en un único bloque por el BOE. */
	readonly articleRanges: ReadonlyArray<readonly [number, number]>;
	readonly articleCount: number;
	readonly disposicionCount: number;
	/** Número del último artículo del articulado (incluye rangos agrupados). */
	readonly maxArticle: number;
	/** Último número de artículo, también con sufijo o subnúmero (`552-6`). */
	readonly maxArticleAny: number;
	/** Última disposición de cada subtipo. */
	readonly dispositionMax: Readonly<Record<DisposicionSubtype, number>>;
}

/** ¿El número cae dentro de un bloque que agrupa varios artículos? */
export function coveredByArticleRange(
	ranges: DesignationSummary["articleRanges"],
	designation: Designation,
): boolean {
	if (designation.kind !== "article" || designation.suffix !== null) {
		return false;
	}
	return ranges.some(
		([low, high]) => designation.number >= low && designation.number <= high,
	);
}

export function summarizeDesignations(
	blocks: readonly {
		readonly id: string;
		readonly title: string;
		readonly text?: string;
	}[],
): DesignationSummary {
	const byKey = new Map<string, string[]>();
	const own = new Map<string, Designation>();
	const fragments = new Set<string>();
	const articleRanges: Array<readonly [number, number]> = [];
	const dispositionMax: Record<DisposicionSubtype, number> = {
		adicional: 0,
		transitoria: 0,
		derogatoria: 0,
		final: 0,
	};
	const articlePath = new Map<string, { path: string; raw: string }>();
	const articlePathKeys = new Set<string>();
	const articlePaths = new Set<string>();
	let articleCount = 0;
	let disposicionCount = 0;
	let maxArticle = 0;
	let maxArticleAny = 0;
	// Designaciones que solo constan al principio del texto porque el título
	// perdió el encabezado ("Tercera"). Se aplican al final y solo si el título
	// no dio otra y no repiten una ya registrada: una disposición «única» que
	// pasa a «primera» no es dos disposiciones.
	const textFallbacks: Array<{
		readonly block: { readonly id: string };
		readonly designation: DisposicionDesignation;
	}> = [];

	for (const block of blocks) {
		// La ruta numérica se registra aunque el título no sea una designación
		// reconocible: "Artículo 3.1.3 Exención" (sin punto tras el número) no
		// entra en `byKey`, pero sí existe como bloque 3-1-3.
		const parsedPath = parseArticleDesignation(block.title);
		if (parsedPath) {
			articlePath.set(block.id, {
				path: parsedPath.path,
				raw: parsedPath.raw,
			});
			articlePathKeys.add(parsedPath.path);
			let prefix = "";
			for (const segment of parsedPath.path.split("-")) {
				prefix = prefix ? `${prefix}-${segment}` : segment;
				articlePaths.add(prefix);
			}
		}
		const range = parseArticleRange(block.title);
		if (range) {
			articleRanges.push(range);
			maxArticle = Math.max(maxArticle, range[1]);
			maxArticleAny = Math.max(maxArticleAny, range[1]);
		}
		const designation = parseBlockDesignation(block.title);
		if (!designation) {
			const fallback = block.text
				? parseDisposicionDesignation(block.text.slice(0, 80))
				: null;
			if (fallback) textFallbacks.push({ block, designation: fallback });
			continue;
		}
		if (designation.kind === "article") {
			articleCount++;
			maxArticleAny = Math.max(maxArticleAny, designation.number);
			if (designation.suffix === null) {
				maxArticle = Math.max(maxArticle, designation.number);
			}
		} else {
			disposicionCount++;
			dispositionMax[designation.subtype] = Math.max(
				dispositionMax[designation.subtype],
				designation.number,
			);
		}
		if (isArticleFragment(block.title)) fragments.add(block.id);

		own.set(block.id, designation);
		const key = designationKey(designation);
		const bucket = byKey.get(key);
		if (bucket) bucket.push(block.id);
		else byKey.set(key, [block.id]);
	}

	for (const { block, designation } of textFallbacks) {
		const key = designationKey(designation);
		if (byKey.has(key)) continue;
		disposicionCount++;
		dispositionMax[designation.subtype] = Math.max(
			dispositionMax[designation.subtype],
			designation.number,
		);
		own.set(block.id, designation);
		byKey.set(key, [block.id]);
	}

	return {
		byKey,
		own,
		articlePath,
		articlePathKeys,
		articlePaths,
		fragments,
		articleRanges,
		articleCount,
		disposicionCount,
		maxArticle,
		maxArticleAny,
		dispositionMax,
	};
}

function designationLabel(designation: Designation): string {
	if (designation.kind !== "article") {
		return `disposición ${designation.subtype} ${designation.number}`;
	}
	const suffix = designation.suffix
		? designation.suffix.startsWith("-")
			? designation.suffix
			: ` ${designation.suffix}`
		: "";
	return `artículo ${designation.number}${suffix}`;
}

/**
 * Etiqueta de una cita con ruta escrita ("artículo 3.1.9"); sin ruta, la
 * designación leída de siempre ("artículo 5 bis").
 */
function citationLabel(citation: Citation, designation: Designation): string {
	return citation.pathRaw
		? `artículo ${citation.pathRaw}`
		: designationLabel(designation);
}

function contextWindow(text: string, start: number, end: number): string {
	const from = Math.max(0, start - 90);
	const to = Math.min(text.length, end + 110);
	const slice = text.slice(from, to).replace(/\s+/g, " ").trim();
	return `${from > 0 ? "…" : ""}${slice}${to < text.length ? "…" : ""}`;
}

const DEROGATION_RE = /\bderog\w*/i;
const PREVIOUS_NEW_RE = /\b(?:nuevo|nueva|nuevos|nuevas)\s*$/i;
/** Marca editorial del BOE en bloques ya derogados: "(Derogado)"/"(Derogada)". */
const DEROGATED_MARK_RE = /\(\s*Derogad[oa]s?\s*\)/i;
/**
 * Cláusula de remisión/renumeración: "Las referencias normativas contenidas en
 * otras disposiciones a los artículos 50 a 61 se entenderán…". Los artículos
 * citados son los de la numeración anterior, no bloques actuales.
 */
const RENUMBERING_RE =
	/\breferencias?\s+normativas?\s+(?:contenidas|realizadas|hechas)\s+en\s+otras\s+disposiciones/i;

/**
 * Bloque que modifica otra norma, sea disposición final o artículo único
 * ("Artículo 1. Modificación de la Ley X… Se modifica la Ley X … en los
 * términos siguientes"). A partir de ahí, "el artículo 9" es de la ley
 * modificada; comprobarlo contra los bloques de la norma actual da un falso
 * positivo sistemático.
 */
const AMENDMENT_CUE =
	/modificaci(?:[oó]n|ones)\s+(?:de\s+(?:la\s+|el\s+|los\s+|las\s+)?|del\s+)?(?:ley|real\s+decreto|decreto|orden|reglamento|texto\s+refundido|texto\s+articulado|c[oó]digo(?:\s+(?:civil|penal|de\s+comercio))?)|\bse\s+modifica\b/i;

function amendingTargetOf(
	block: LintBlock,
	citations: readonly Citation[],
): Citation | null {
	const cue = AMENDMENT_CUE.exec(block.text);
	if (!cue) return null;
	// La norma modificada es la que nombra la cláusula de modificación
	// ("Se modifica la Ley X", "El Reglamento …, aprobado por el Real Decreto
	// 849/1986, queda modificado como sigue"), no la primera cita numérica:
	// antes puede nombrarse solo la norma matriz del instrumento modificado
	// ("Reglamento … del texto refundido de la Ley de Aguas, aprobado por el
	// Real Decreto Legislativo 1/2001").
	const from = cue.index;
	const afterCue = cue.index + cue[0].length;
	const tail = block.text.slice(afterCue, afterCue + 700);
	const clause =
		/(?:quedan?|quedará)\s+modificad[oa]s?|\bse\s+modifican?\b|en\s+los\s+t[ée]rminos\s+siguientes/i.exec(
			tail,
		);
	const limit = clause ? afterCue + clause.index : afterCue + 160;
	return (
		citations
			.filter(
				(citation) =>
					citation.kind === "norm" &&
					citation.norm !== undefined &&
					citation.start >= from &&
					citation.start <= limit,
			)
			.at(-1) ?? null
	);
}

/** Comprueba una designación citada contra los bloques de otra norma. */
/**
 * "Se añade un nuevo artículo, el artículo 44 bis, a la mencionada Ley X":
 * el precepto se está creando, así que no puede existir todavía en la norma
 * citada. Solo se excluye la adición, no la modificación: "se modifica el
 * artículo 35" sí es una cita comprobable (y su ausencia, un hallazgo).
 */
const ADDITION_NEAR_RE =
	/\b(?:se\s+a[ñn]ade(?:n)?|nuev[oa]s?\s+(?:art[íi]culos?|disposiciones?)|adici[oó]n\s+de)\b/i;

function nearAddition(text: string, start: number): boolean {
	return ADDITION_NEAR_RE.test(
		text.slice(Math.max(0, start - 90), Math.min(text.length, start + 50)),
	);
}

function checkExternalDesignation(
	findings: RefFinding[],
	norm: LintableNorm,
	block: LintBlock,
	citation: Citation,
	designation: Designation,
	linked: NormCitation,
	seen: Set<string>,
	index: NormIndex | undefined,
): void {
	if (!index) return;
	if (nearAddition(block.text, citation.start)) return;

	const resolution = resolveNormCitation(index, linked, norm.jurisdiction);
	if (!resolution) return;

	const target = resolution.record;
	const verifiable =
		designation.kind === "article"
			? target.articleDesignations > 0
			: target.disposicionDesignations > 0;
	if (!verifiable) return;

	const key = designationKey(designation);
	if (target.designations.has(key)) return;
	// Ruta jerárquica completa ("artículo 1.1.3" del código citado) y cita a
	// su nivel padre ("artículo 13" con bloques 13.1-1…): la norma citada
	// puede numerar así, y `designation` no ve más allá del primer punto.
	if (citation.path !== undefined) {
		if (target.designationPaths?.has(citation.path)) return;
		if (/-\d+$/.test(citation.pathRaw ?? "")) {
			const parent = citation.path.slice(0, citation.path.lastIndexOf("-"));
			if (target.designationPathKeys?.has(parent)) return;
		}
	}
	// Mismo caso que en la resolución interna: "329-2" puede ser el apartado 2
	// del artículo 329, no un subartículo inexistente.
	const hyphenBase = /^(a:\d+)-\d+$/.exec(key);
	if (hyphenBase && target.designations.has(hyphenBase[1]!)) return;
	if (coveredByArticleRange(target.articleRanges, designation)) return;

	const before = block.text.slice(
		Math.max(0, citation.start - 25),
		citation.start,
	);
	if (PREVIOUS_NEW_RE.test(before)) return;

	pushOnce(findings, seen, {
		normId: norm.id,
		blockId: block.id,
		family: "reference",
		kind: "dangling",
		basis: "structural",
		citation: citation.raw,
		target: `${linked.shortTitle}#${
			citation.path !== undefined ? `a:${citation.path}` : key
		}`,
		message: `«${citationLabel(citation, designation)}» no aparece en «${target.shortTitle}».`,
		offset: citation.start,
		context: contextWindow(block.text, citation.start, citation.end),
	});
}

function nearDerogation(text: string, start: number): boolean {
	return DEROGATION_RE.test(text.slice(Math.max(0, start - 70), start));
}

/**
 * Cláusula de modificación junto a la cita ("El artículo 464 queda redactado
 * como sigue", "se añade un apartado", "se suprime…"): el artículo citado
 * pertenece a la norma modificada, aunque la frase no la nombre. Comprobar
 * esa cita contra los bloques de la ley modificadora da un falso positivo.
 */
const AMENDMENT_NEAR_RE =
	/\b(?:queda(?:n)?\s+redactad[oa]s?|quedar[áa]n?\s+redactad[oa]s?|nueva\s+redacci[oó]n|tendr[áa]n?\s+la\s+siguiente\s+redacci[oó]n|pasa(?:n)?\s+a\s+tener\s+la\s+siguiente\s+redacci[oó]n|adici[oó]n\s+de\b|se\s+(?:modifica|a[ñn]ade|adiciona|incorpora|introduce|suprime|deroga)\b|se\s+redacta(?:n)?\s+(?:del?|en\s+los?)\s+siguiente|(?:nuev[oa]s?|nuevos)\s+(?:art[íi]culos?|disposiciones?)\b)/i;

function nearAmendment(text: string, start: number): boolean {
	return AMENDMENT_NEAR_RE.test(
		text.slice(Math.max(0, start - 60), start + 90),
	);
}

/**
 * ¿El texto anterior a la cita nombra ya esta norma? "Se modifica la Ley
 * 39/2015 … el artículo 35" sí; "artículo 271 del RDPH" no nombra el texto
 * refundido de la Ley de Aguas que el bloque modifica.
 */
function mentionsNormBefore(
	text: string,
	start: number,
	norm: NormCitation,
): boolean {
	const before = text.slice(Math.max(0, start - 300), start);
	return (
		before.includes(norm.shortTitle) ||
		before.includes(`${norm.number}/${norm.year}`)
	);
}

/**
 * En el preámbulo de un decreto modificativo, una frase puede hablar de otro
 * instrumento sin número ("El Reglamento del Registro Civil de 1958 … los
 * artículos 205 a 215") y sus artículos no son los de la norma modificada.
 * Si la propia frase nombra la norma modificada ("El Reglamento …, aprobado
 * por Real Decreto 849/1986, queda modificado"), la cita sí es suya.
 */
const OTHER_INSTRUMENT_RE =
	/\b(?:reglamento|c[oó]digo|ley\s+de\s+(?:\d|[a-záéíóúñ])|texto\s+refundido|constituci[oó]n|tratado|estatutos?|convenio)\b/i;

function namesOtherInstrument(
	text: string,
	start: number,
	amending: NormCitation,
): boolean {
	const before = text.slice(Math.max(0, start - 500), start);
	const sentences = before.split(/(?<=[.;!?])\s+|\n+/).slice(-2);
	const target = `${amending.number}/${amending.year}`;
	return sentences.some((sentence) => {
		if (!OTHER_INSTRUMENT_RE.test(sentence)) return false;
		// "El Reglamento …, aprobado por Real Decreto 849/1986, queda
		// modificado": esa frase sí habla de la norma modificada.
		return !(
			sentence.includes(amending.shortTitle) || sentence.includes(target)
		);
	});
}

function isDerogatoriaBlock(title: string): boolean {
	return /^\s*Disposici[oó]n\s+derogatoria/i.test(title);
}

/**
 * Encabezado que abre un instrumento distinto dentro del mismo JSON: un
 * anexo, un reglamento anejo ("ESTATUTOS…", "REGLAMENTO…"), un pliego o unas
 * instrucciones técnicas complementarias ("INSTRUCCIÓN TÉCNICA COMPLEMENTARIA
 * MI-IP 01", "MIE APQ-0"). Cada instrumento vuelve a numerar desde el
 * artículo 1 y esa repetición no es un duplicado.
 */
const INSTRUMENT_HEADER_RE =
	/^\s*(?:anexo\b|ap[eé]ndice\b|ESTATUTOS?|REGLAMENTO|ORDENANZAS?|BASES|NORMAS|INSTRUCCI[OÓ]N(?:ES)?\s+T[EÉ]CNICA|MIE\s|MI-IP|PLIEGO)/i;

/** "Disposición adicional única" / "Artículo único": designación singular. */
const UNIQUE_DESIGNATION_RE = /(?:^|\s)[úu]nic[oa](?=[\s.,;:]|$)/i;

/**
 * Quita los espacios y las comillas que rodean un título de instrumento. Se
 * recorre a mano: `[\s...]+$` sin anclar obliga al motor a probar cada
 * posición y retroceder sobre rachas largas (lo señaló CodeQL).
 */
function stripTitleEdges(text: string): string {
	const isEdge = (ch: string): boolean =>
		ch === '"' ||
		ch === "'" ||
		ch === "“" ||
		ch === "”" ||
		ch === "«" ||
		ch === "»" ||
		/\s/.test(ch);
	let start = 0;
	let end = text.length;
	while (start < end && isEdge(text[start]!)) start++;
	while (end > start && isEdge(text[end - 1]!)) end--;
	return text.slice(start, end);
}

function isInstrumentHeader(block: LintBlock): boolean {
	// El BOE rodea algunos títulos de instrumento con comillas: "\"MIE APQ-4\"".
	return INSTRUMENT_HEADER_RE.test(stripTitleEdges(block.title));
}

/**
 * Autrorreferencia expresa ("de la presente ley", "conforme a esta ley").
 * Solo la ley/norma: "el presente Decreto-ley" no basta, porque en una ley
 * modificativa el artículo citado suele ser el de la norma que se modifica.
 */
const SELF_REFERENCE_RE =
	/(?:de|en|a|conforme\s+a|seg[uú]n)\s+(?:la\s+)?(?:presente|esta)\s+(?:ley|norma)\b/i;

function selfReferenceNear(text: string, start: number, end: number): boolean {
	return SELF_REFERENCE_RE.test(
		text.slice(Math.max(0, start - 140), Math.min(text.length, end + 90)),
	);
}

/**
 * Rangos cuyo articulado es propio de una norma con rango de ley. En un
 * reglamento, una cita interna a un artículo que no existe casi siempre es
 * una remisión a la ley que desarrolla, escrita sin nombrarla.
 */
function isLawLikeRank(rank: string | undefined): boolean {
	if (!rank) return true;
	return /^(?:ley|real_decreto_ley|real_decreto_legislativo)/i.test(rank);
}

/**
 * Norma que reforma otra: su articulado es el de la norma modificada. Una
 * cita a un artículo que no existe en este texto es de aquella, aunque la
 * frase diga «de esta Ley» (el BOE conserva la voz del texto insertado).
 */
const REFORM_TITLE_RE =
	/modificaci[oó]n\s+de\b|por\s+la\s+que\s+se\s+(?:modifica|reforma)|ley\s+de\s+reforma|reforma\s+de\s+la\b/i;

function isReformTitle(title: string | undefined): boolean {
	return !!title && REFORM_TITLE_RE.test(title);
}

/**
 * ¿La posición cae dentro de una fila de cuadro? En una tabla de ingresos o
 * gastos, «Artículo 737» es una línea de clasificación, no una remisión al
 * articulado. Se mira la línea, no el bloque: un precepto puede llevar una
 * tabla al final y citar normas de verdad en su prosa.
 */
function isTableCell(text: string, pos: number): boolean {
	const from = text.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
	const to = text.indexOf("\n", pos);
	const line = text.slice(from, to === -1 ? text.length : to);
	return line.split("|").length - 1 >= 2;
}

/** "artículos 40 a 43 del capítulo 4": clasificación presupuestaria. */
const BUDGET_CLASSIFICATION_RE =
	/^[\s:;,.]*(?:del|de\s+la)\s+(?:cap[ií]tulo|concepto|programa|servicio)\b/i;

export function lintNorm(
	norm: LintableNorm,
	options: LintOptions = {},
): RefFinding[] {
	const findings: RefFinding[] = [];
	const summary = summarizeDesignations(norm.blocks);
	const { index } = options;

	// Un JSON consolidado puede contener varios instrumentos (un reglamento
	// anejo, un texto articulado tras la firma). Sus numeraciones se repiten
	// por diseño y no son un duplicado. Los preámbulos, firmas y anexos
	// delimitan los segmentos, igual que un encabezado que titula un
	// instrumento completo ("ESTATUTOS DEL CONSEJO…", todo en mayúsculas) o
	// unas instrucciones técnicas complementarias, cada una con su propia
	// numeración desde el artículo 1.
	const segmentOf = new Map<string, number>();
	let segment = 0;
	for (const block of norm.blocks) {
		if (
			block.type === "preambulo" ||
			block.type === "firma" ||
			block.type === "anexo" ||
			isInstrumentHeader(block)
		) {
			segment++;
		}
		segmentOf.set(block.id, segment);
	}

	const titleOf = new Map(norm.blocks.map((block) => [block.id, block.title]));

	for (const [key, blockIds] of summary.byKey) {
		if (blockIds.length < 2) continue;
		// Bloques con rutas jerárquicas distintas no comparten designación:
		// "Artículo 28.1.1" y "Artículo 28.1.4" caían ambos en `a:28` y se
		// denunciaban como la misma numeración repetida cuatro veces.
		const byPath = new Map<string, string[]>();
		for (const blockId of blockIds) {
			// "Artículos 800" o "Artículos 3 bis.2-1 a 3 bis.2-8": el encabezado
			// en plural agrupa articulado, no es un artículo más de la serie.
			// Sin esto, los bloques de rango se denunciaban como el mismo
			// "artículo 3 bis" repetido y la serie "3 bis" desaparecía.
			if (/^\s*(?:Art[ií]culos|Arts\.)/i.test(titleOf.get(blockId) ?? ""))
				continue;
			const route = summary.articlePath.get(blockId)?.path ?? key;
			const bucket = byPath.get(route);
			if (bucket) bucket.push(blockId);
			else byPath.set(route, [blockId]);
		}
		// "Disposición adicional única" y "Disposición adicional primera" no
		// son la misma designación: el BOE numera como única la disposición
		// que no tiene hermanas y la conserva al añadir otras. Colapsarlas a
		// "1" produce un duplicado que el documento no tiene.
		const bySegment = new Map<string, string[]>();
		for (const ids of byPath.values()) {
			if (ids.length < 2) continue;
			for (const blockId of ids) {
				// Los fragmentos ("Artículo 398.a") no duplican el artículo entero.
				if (summary.fragments.has(blockId)) continue;
				const seg = segmentOf.get(blockId) ?? 0;
				const variant = UNIQUE_DESIGNATION_RE.test(titleOf.get(blockId) ?? "")
					? "unica"
					: "ordinaria";
				const bucketKey = `${seg}|${variant}`;
				const bucket = bySegment.get(bucketKey);
				if (bucket) bucket.push(blockId);
				else bySegment.set(bucketKey, [blockId]);
			}
		}

		for (const ids of bySegment.values()) {
			if (ids.length < 2) continue;
			// Un hallazgo por designación, no uno por bloque repetido: un
			// texto con 85 "artículo 1" es un problema, no 84. Se ancla en
			// la primera repetición y el mensaje dice cuántos bloques la usan,
			// sin enumerar ids internos: el lector de la web no puede hacer
			// nada con «a1-13» y el id ya viaja en `blockId` para quien depura.
			const blockId = ids[1]!;
			const designation = summary.own.get(blockId)!;
			const route = summary.articlePath.get(blockId);
			const label = route
				? `artículo ${route.raw}`
				: designationLabel(designation);
			findings.push({
				normId: norm.id,
				blockId,
				family: "numbering",
				kind: "duplicate",
				basis: "structural",
				citation: label,
				target: route ? `a:${route.path}` : key,
				message: `«${label}» aparece ${ids.length} veces en el texto.`,
				offset: 0,
				context: label,
			});
		}
	}

	for (const block of norm.blocks) {
		if (!block.text) continue;
		// Los preámbulos citan la Constitución, el Estatuto u otras leyes de
		// forma histórica y retórica; no son referencias operativas y su
		// comprobación genera ruido sin valor de consolidación.
		if (block.type === "preambulo") continue;
		// El ingestor a veces tipa como precepto un encabezado de capítulo que
		// arrastra el texto completo ("CAPÍTULO VI BIS"): sus citas no son una
		// remisión de la norma, sino el contenido mal segmentado del BOE.
		if (
			/^\s*(?:CAP[ÍI]TULO|SECCI[ÓO]N|SUBSECCI[ÓO]N|T[ÍI]TULO)\b/i.test(
				block.title,
			)
		) {
			continue;
		}
		if (RENUMBERING_RE.test(block.text.slice(0, 400))) continue;
		// Bloque de renumeración: sus designaciones son las antiguas.
		if (/renumeraci[oó]n/i.test(block.title)) continue;
		// El BOE conserva el texto de los bloques derogados con esta marca
		// ("(Derogado)" en artículos, "(Derogada)" en disposiciones):
		// sus referencias son históricas, no vigentes.
		if (DEROGATED_MARK_RE.test(block.text)) continue;

		const own = summary.own.get(block.id);
		const derogatoria = isDerogatoriaBlock(block.title);
		const seen = new Set<string>();
		const citations = extractCitations(block.text);
		const amendingTarget = amendingTargetOf(block, citations);
		// "Se modifica el título V del Código Civil…": la cláusula nombra la
		// norma modificada, pero el corpus no sabe resolverla como cita
		// (códigos y nombres sin número). Las citas internas del bloque son
		// suyas, así que no se comprueban contra esta ley.
		const amendingUnresolved =
			!amendingTarget &&
			AMENDMENT_CUE.test(`${block.title}\n${block.text.slice(0, 400)}`);

		for (const citation of citations) {
			if (citation.quoted) continue;
			if (citation.kind === "norm") {
				lintNormCitation(
					findings,
					norm,
					block,
					citation,
					seen,
					index,
					derogatoria,
				);
				continue;
			}

			const designation = citation.designation;
			if (!designation) continue;

			// Una celda de cuadro presupuestario no remite al articulado: ni
			// siquiera cuando lleva el nombre de la norma en la cabecera.
			if (isTableCell(block.text, citation.start)) continue;
			// "artículo 149.1.6.ª" es la Constitución aunque no se la nombre: las
			// competencias del Estado se citan así en las leyes sectoriales.
			if (/^art[íi]culos?\s+(?:148|149)\.1\b/i.test(citation.raw.trim())) {
				continue;
			}

			// El texto del bloque repite su propio título ("Artículo 5. …").
			// En los códigos el título y el encabezado interior no siempre se
			// escriben igual ("Artículo 3.1-3" / "Artículo 3.1.3"): la ruta
			// manda, y sin ella el bloque se denunciaba a sí mismo.
			if (own && citation.start <= block.title.length + 2) {
				const ownPath = summary.articlePath.get(block.id)?.path;
				if (
					designationKey(designation) === designationKey(own) ||
					(citation.path !== undefined && citation.path === ownPath)
				) {
					continue;
				}
			}

			if (derogatoria || nearDerogation(block.text, citation.start)) continue;
			// "Artículo 35, modificación del primer párrafo…": la cita es el
			// encabezado del precepto ajeno que se modifica, no una remisión.
			if (
				/^[\s,.;:]*modificaci[oó]n\b/i.test(
					block.text.slice(citation.end, citation.end + 60),
				)
			) {
				continue;
			}

			const key = designationKey(designation);

			if (citation.scope === "internal") {
				// Dentro de una disposición modificativa, "el artículo 9" es de
				// la norma que se modifica, no de la norma actual.
				const amending = amendingTarget?.norm;
				if (!amending && amendingUnresolved) continue;
				if (!amending && nearAmendment(block.text, citation.start)) continue;
				if (amending) {
					if (namesOtherInstrument(block.text, citation.start, amending))
						continue;
					checkExternalDesignation(
						findings,
						norm,
						block,
						citation,
						designation,
						amending,
						seen,
						index,
					);
					continue;
				}

				const verifiable =
					designation.kind === "article"
						? summary.articleCount > 0
						: summary.disposicionCount > 0;
				if (!verifiable) continue;
				// "artículos 40 a 43 del capítulo 4": en las leyes de presupuestos
				// el número es una clasificación dentro de un capítulo o concepto.
				if (
					BUDGET_CLASSIFICATION_RE.test(
						block.text.slice(citation.end, citation.end + 40),
					)
				) {
					continue;
				}
				if (summary.byKey.has(key)) continue;
				// Ruta jerárquica: "artículo 1.1.3" contra el bloque "Artículo
				// 1.1-3". La lectura de `designation` no ve más allá del primer
				// punto (para no confundir un apartado con un artículo), así
				// que la ruta es la que decide aquí. Incluye los ancestros:
				// "el artículo 13" remite al 13.1-1…13.1-9 entero.
				if (
					citation.path !== undefined &&
					summary.articlePaths.has(citation.path)
				) {
					continue;
				}
				// "artículo 4.1.2-3": el último tramo con guion puede ser el
				// apartado 3 del artículo 4.1-2 (mismo criterio que
				// `hyphenBase` abajo, sobre la ruta escrita con puntos).
				if (
					citation.path !== undefined &&
					/-\d+$/.test(citation.pathRaw ?? "")
				) {
					const parent = citation.path.slice(0, citation.path.lastIndexOf("-"));
					if (summary.articlePathKeys.has(parent)) continue;
				}
				// Una cita interna a un número superior al último de la norma casi
				// nunca señala un bloque roto de esta norma: es la remisión a la
				// ley que se modifica o se desarrolla, escrita sin nombrarla ("el
				// artículo 437 del texto articulado", "la disposición adicional
				// octava del mismo texto legal"). En un reglamento, siempre: su
				// articulado no puede llegar más lejos. Solo se informa si la
				// propia ley dice que habla de sí misma.
				const beyondLast =
					designation.kind === "article"
						? designation.number >
							(designation.suffix === null
								? summary.maxArticle
								: summary.maxArticleAny)
						: designation.number > summary.dispositionMax[designation.subtype];
				if (
					beyondLast &&
					(!isLawLikeRank(norm.rank) ||
						isReformTitle(norm.title) ||
						isReformTitle(norm.shortTitle) ||
						!selfReferenceNear(block.text, citation.start, citation.end))
				) {
					continue;
				}
				// "artículo 19-5-3.ª" en textos antiguos: el guion numera
				// apartados del artículo 19, no un subartículo. Si el artículo
				// base existe, la cita no está rota aunque falte el subnúmero.
				const hyphenBase = /^(a:\d+)-\d+$/.exec(key);
				if (hyphenBase && summary.byKey.has(hyphenBase[1]!)) continue;
				// "Artículos 107 a 148": el BOE agrupa en un bloque los artículos
				// que no tienen bloque propio. El número existe dentro del grupo.
				if (coveredByArticleRange(summary.articleRanges, designation)) {
					continue;
				}

				pushOnce(findings, seen, {
					normId: norm.id,
					blockId: block.id,
					family: "reference",
					kind: "dangling",
					basis: "structural",
					citation: citation.raw,
					target: citation.path !== undefined ? `a:${citation.path}` : key,
					message: `«${citationLabel(citation, designation)}» no aparece en esta ley.`,
					offset: citation.start,
					context: contextWindow(block.text, citation.start, citation.end),
				});
				continue;
			}

			// Cita externa: "el artículo 5 de la Ley 39/2015". Si no enlaza su
			// norma, dentro de una cláusula de modificación puede pertenecer a
			// la norma modificada, pero solo cuando el bloque la ha nombrado
			// antes de la cita: "artículo 271 del RDPH" o "artículos 123 a 127
			// del Reglamento de la Ley …" son de otro instrumento y contra la
			// ley modificada darían un dangling sistemático.
			const linked =
				citation.linkedNorm ??
				(amendingTarget?.norm &&
				mentionsNormBefore(block.text, citation.start, amendingTarget.norm) &&
				!namesOtherInstrument(block.text, citation.start, amendingTarget.norm)
					? amendingTarget.norm
					: undefined);
			if (!linked) continue;

			checkExternalDesignation(
				findings,
				norm,
				block,
				citation,
				designation,
				linked,
				seen,
				index,
			);
		}
	}

	return findings;
}

function lintNormCitation(
	findings: RefFinding[],
	norm: LintableNorm,
	block: LintBlock,
	citation: Citation,
	seen: Set<string>,
	index: NormIndex | undefined,
	derogatoria: boolean,
): void {
	const cited = citation.norm;
	if (!cited) return;
	if (derogatoria || nearDerogation(block.text, citation.start)) return;

	if (!index) return;

	const resolution = resolveNormCitation(index, cited, norm.jurisdiction);

	if (!resolution) {
		// Directivas y reglamentos de la UE no forman parte del corpus español.
		if (cited.rank === "Directiva" || cited.rank === "Reglamento (UE)") return;
		// Mismo número y año bajo otro rango: discrepancia probable, no hueco.
		if (hasNumberYearAlternative(index, cited)) return;

		pushOnce(findings, seen, {
			normId: norm.id,
			blockId: block.id,
			family: "coverage",
			kind: "not-in-corpus",
			basis: "mechanical",
			citation: citation.raw,
			target: cited.shortTitle,
			message: `«${cited.shortTitle}» no está entre las leyes que analizamos; no podemos comprobar la cita.`,
			offset: citation.start,
			context: contextWindow(block.text, citation.start, citation.end),
		});
		return;
	}

	const target = resolution.record;
	if (!resolution.exactRank || target.id === norm.id) return;
	if (target.status !== "derogada") return;

	pushOnce(findings, seen, {
		normId: norm.id,
		blockId: block.id,
		family: "currency",
		kind: "target-derogated",
		basis: "mechanical",
		citation: citation.raw,
		target: cited.shortTitle,
		message: `«${target.shortTitle}», citada aquí, figura como derogada en el corpus.`,
		offset: citation.start,
		context: contextWindow(block.text, citation.start, citation.end),
	});
}

function pushOnce(
	findings: RefFinding[],
	seen: Set<string>,
	finding: RefFinding,
): void {
	const key = `${finding.kind}|${finding.target}`;
	if (seen.has(key)) return;
	seen.add(key);
	findings.push(finding);
}

export function lintCorpus(
	norms: Iterable<LintableNorm>,
	options: LintOptions = {},
): RefFinding[] {
	const findings: RefFinding[] = [];
	for (const norm of norms) findings.push(...lintNorm(norm, options));
	return findings;
}
