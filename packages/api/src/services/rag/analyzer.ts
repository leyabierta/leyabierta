/**
 * Query analyzer + text-normalisation helpers.
 *
 * Owns:
 *  - `analyzeQuery` — extracts keywords/synonyms/materias/temporal/jurisdiction
 *    via the cheap LLM (with a deterministic fallback when the LLM call fails).
 *  - `resolveNormsByName` — turns the analyzer's `normNameHint` into concrete
 *    norm IDs by AND-matching the hint words against `norms.title`.
 *  - small helpers used by retrieval/synthesis: rank labels, scope description,
 *    Spanish-number-to-digit normalisation, sectoral / fundamental / modifier
 *    classifiers, periodic-norm family detection.
 *
 * Pure module: no DB or network state lives here. Functions take `db`, `apiKey`,
 * etc. as parameters so they stay testable.
 */

import type { Database } from "bun:sqlite";
import { recordAiError, recordAiSuccess } from "../ai-health.ts";
import { getNanApiKey } from "../nan-api-key.ts";
import {
	errorForLog,
	noReasoning,
	OpenRouterError,
	type OpenRouterReasoning,
} from "../openrouter.ts";
import { fold } from "./article-number.ts";
import { EFFECTIVE_LLM_MODEL, getLlmCaller, LLM_BACKEND } from "./backends.ts";
import {
	JURISDICTION_NAMES,
	jurisdictionAliasWordsIn,
	jurisdictionsNamedIn,
} from "./jurisdiction.ts";
import {
	findNumberedLaws,
	parseRankedLaw,
	rowJurisdiction,
} from "./law-lookup.ts";

/**
 * Analyzer model — the model serving the effective LLM_BACKEND (default:
 * OpenRouter OPENROUTER_LLM_MODEL = openai/gpt-6-luna). Extracts
 * keywords, legal synonyms, materias, jurisdiction, temporal intent and
 * named-law hints from the citizen query.
 *
 * History: Phase 5 A/B (50 queries × 9.7k norms) measured qwen3.6 on NaN
 * +4 pp R@1 over gemini-2.5-flash-lite as analyzer. NaN was cancelled in
 * 2026-08; qwen3.6 remains reachable only via the LLM_BACKEND=nan opt-in.
 * gemini-2.5-flash-lite lost its Zero Data Retention endpoint, so the default
 * moved to gpt-6-luna.
 *
 * Override the model per call via the `overrides` arg if needed (ignored by
 * the OpenRouter backend, which always uses OPENROUTER_LLM_MODEL).
 */
export const ANALYZER_MODEL = EFFECTIVE_LLM_MODEL;

export interface AnalyzedQuery {
	keywords: string[];
	/** Legal synonyms — how colloquial terms appear in law text.
	 *  E.g. "paternidad" → ["nacimiento", "cuidado del menor"]. */
	legalSynonyms: string[];
	materias: string[];
	temporal: boolean;
	/** True if the question is clearly not about legislation (poems, sports, etc.) */
	nonLegal: boolean;
	/** ISO 3166-2:ES jurisdiction code if the question targets a specific autonomous
	 *  community (e.g. "es-ct" for Cataluña). Null for general/national questions. */
	jurisdiction: string | null;
	/** Short phrase identifying a specific named law if the user mentions one.
	 *  E.g. "vivienda Illes Balears", "Código Civil catalán", "cooperativas Euskadi".
	 *  Null when the question is general (not about a specific named law). */
	normNameHint: string | null;
}

// ── Rank labels & scope description ──

export const RANK_LABELS: Record<string, string> = {
	constitucion: "Constitución",
	ley_organica: "Ley orgánica",
	ley: "Ley",
	real_decreto_ley: "Real decreto-ley",
	real_decreto_legislativo: "Texto refundido de ley",
	real_decreto: "Real decreto",
	decreto: "Decreto",
	orden: "Orden ministerial",
	circular: "Circular",
	instruccion: "Instrucción",
	resolucion: "Resolución",
	reglamento: "Reglamento",
	acuerdo_internacional: "Acuerdo internacional",
	acuerdo: "Acuerdo",
	otro: "Norma",
};

/**
 * Build a human-readable scope description combining norm rank and jurisdiction.
 * Used to enrich the reranker input so it can distinguish general state laws
 * from sectoral/autonomous norms with semantically identical text.
 *
 * Examples:
 *   describeNormScope("ley", "es")      → "Ley estatal"
 *   describeNormScope("ley", "es-ct")   → "Ley de Cataluña"
 *   describeNormScope("instruccion", "es") → "Instrucción estatal"
 */
export function describeNormScope(rank: string, jurisdiction: string): string {
	const label = RANK_LABELS[rank] ?? rank;
	if (jurisdiction === "es") return `${label} estatal`;
	const name = JURISDICTION_NAMES[jurisdiction] ?? jurisdiction;
	return `${label} de ${name}`;
}

// ── Spanish number → digit normalisation ──

/** Convert Spanish written numbers to digits in legal text.
 *  "diecinueve semanas" → "19 semanas". This prevents the synthesis LLM
 *  from "correcting" numbers based on its training data, which may be
 *  outdated relative to recent legislative reforms. */
const SPANISH_NUMBERS: Record<string, string> = {
	uno: "1",
	una: "1",
	dos: "2",
	tres: "3",
	cuatro: "4",
	cinco: "5",
	seis: "6",
	siete: "7",
	ocho: "8",
	nueve: "9",
	diez: "10",
	once: "11",
	doce: "12",
	trece: "13",
	catorce: "14",
	quince: "15",
	dieciséis: "16",
	diecisiete: "17",
	dieciocho: "18",
	diecinueve: "19",
	veinte: "20",
	veintiuno: "21",
	veintiuna: "21",
	veintidós: "22",
	veintitrés: "23",
	veinticuatro: "24",
	veinticinco: "25",
	veintiséis: "26",
	veintisiete: "27",
	veintiocho: "28",
	veintinueve: "29",
	treinta: "30",
	"treinta y uno": "31",
	"treinta y una": "31",
	"treinta y dos": "32",
	"treinta y tres": "33",
	cuarenta: "40",
	cincuenta: "50",
	sesenta: "60",
};

const UNIT_WORDS =
	"semanas?|meses?|días?|años?|horas?|euros?|mensualidades?|jornadas?";
const SINGLE_NUMBER_PATTERNS: Array<[RegExp, string]> = Object.entries(
	SPANISH_NUMBERS,
)
	.filter(([w]) => !w.includes(" "))
	.sort((a, b) => b[0].length - a[0].length)
	.map(([word, digit]) => [
		new RegExp(`\\b${word}\\s+(${UNIT_WORDS})`, "gi"),
		`${digit} $1`,
	]);

export function numbersToDigits(text: string): string {
	let result = text;
	for (const [word, digit] of Object.entries(SPANISH_NUMBERS)) {
		if (word.includes(" ")) {
			result = result.replaceAll(word, digit);
		}
	}
	for (const [pattern, replacement] of SINGLE_NUMBER_PATTERNS) {
		pattern.lastIndex = 0;
		result = result.replace(pattern, replacement);
	}
	return result;
}

// ── Norm-rank classifiers ──

/**
 * State norms with force of law that the BOE files under the rank of the decree
 * that published them. Listed by id: a title rule would also catch regulations
 * such as the Código Técnico de la Edificación or the Código Alimentario.
 */
const LAWS_FILED_AS_DECREES = new Set([
	"BOE-A-1882-6036", // Ley de Enjuiciamiento Criminal
	"BOE-A-1885-6627", // Código de Comercio
	"BOE-A-1889-4763", // Código Civil
	"BOE-A-1946-2453", // Ley Hipotecaria
]);

/** Rank to use for every ranking decision, instead of the stored one. */
export function effectiveRank(normId: string, rank: string): string {
	return LAWS_FILED_AS_DECREES.has(normId) ? "ley" : rank;
}

export function isSectoralNorm(rank: string): boolean {
	return (
		rank === "real_decreto" ||
		rank === "decreto" ||
		rank === "orden" ||
		rank === "circular" ||
		rank === "instruccion" ||
		rank === "resolucion" ||
		rank === "reglamento"
	);
}

export function isFundamentalRank(rank: string): boolean {
	return (
		rank === "ley" ||
		rank === "ley_organica" ||
		rank === "real_decreto_legislativo" ||
		rank === "codigo" ||
		rank === "constitucion"
	);
}

export function isModifierNorm(title: string): boolean {
	const t = title.toLowerCase();
	// "de servicios de pago y otras medidas urgentes": the law is about the
	// subject it names first, so it is not a modifier for that reason alone.
	const tail = t.indexOf("otras medidas urgentes");
	const namesSubjectFirst =
		tail >= 0 && !/medidas|modific/.test(t.slice(0, tail));
	return (
		t.includes("presupuestos generales") ||
		(t.includes("medidas urgentes") && !namesSubjectFirst) ||
		t.includes("medidas fiscales") ||
		t.includes("medidas tributarias") ||
		t.includes("acompañamiento")
	);
}

/**
 * Normalize a norm title for periodic family detection.
 * Strips decree type+number, year suffixes, and normalizes whitespace.
 * Returns null if the title doesn't look like a periodic norm.
 *
 * Examples:
 *   "Real Decreto 126/2026, de 18 de febrero, por el que se fija el
 *    salario mínimo interprofesional para 2026"
 *   → "fija el salario mínimo interprofesional"
 *
 *   "Real Decreto 87/2025, de 11 de febrero, por el que se fija el
 *    salario mínimo interprofesional para 2025"
 *   → "fija el salario mínimo interprofesional"  (same family!)
 */
export function normalizePeriodicTitle(title: string): string | null {
	let t = title.toLowerCase();
	t = t.replace(
		/^(?:real\s+decreto(?:-ley)?|decreto(?:-ley)?|orden|resolución)\s+\S+,\s*de\s+\d+\s+de\s+\w+,?\s*/i,
		"",
	);
	t = t.replace(/^por (?:el|la) que se\s+/i, "");
	t = t.replace(/\s+(?:para|del año|en)\s+\d{4}\.?$/i, "");
	t = t.replace(/\s+/g, " ").trim();
	if (t.length < 15) return null;
	return t;
}

// ── Query analysis ──

/**
 * LLM call signature. The harness can inject an alternative function via
 * `llmFn` to swap providers without touching the prompt or parsing logic.
 * Used by research/ab/ scripts.
 */
export type AnalyzerLlmFn = <T>(
	apiKey: string,
	options: {
		model: string;
		messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
		temperature?: number;
		maxTokens?: number;
		jsonResponse?: boolean;
		reasoning?: OpenRouterReasoning;
	},
) => Promise<{ data: T; cost: number; tokensIn: number; tokensOut: number }>;

export async function analyzeQuery(
	apiKey: string,
	question: string,
	overrides: { model?: string; llmFn?: AnalyzerLlmFn } = {},
): Promise<{
	query: AnalyzedQuery;
	cost: number;
	tokensIn: number;
	tokensOut: number;
}> {
	// If the caller provided an explicit llmFn (e.g. research/ab/ harnesses),
	// use it directly and ignore the backend env var — explicit > implicit.
	// Otherwise, route through the backend factory (LLM_BACKEND env var).
	const llmFn = (overrides.llmFn ?? getLlmCaller()) as AnalyzerLlmFn;
	const model = overrides.model ?? ANALYZER_MODEL;
	// Same decisive articles as with "minimal" (2026-12-30 set), in half the time.
	const reasoning = noReasoning(model);
	// For NaN backend: read from getNanApiKey(). For OpenRouter backend: the
	// factory reads OPENROUTER_API_KEY internally — the apiKey arg is unused.
	// For research/ab/ harnesses with a custom llmFn: respect whatever key they passed.
	const effectiveKey =
		overrides.llmFn || LLM_BACKEND === "openrouter"
			? apiKey
			: (getNanApiKey() ?? apiKey);
	try {
		const result = await llmFn<{
			keywords: string[];
			legal_synonyms?: string[];
			materias: string[];
			temporal: boolean;
			non_legal: boolean;
			jurisdiction: string | null;
			norm_name_hint: string | null;
		}>(effectiveKey, {
			model,
			messages: [
				{
					role: "system",
					content: `Eres un experto en legislación española. Dado una pregunta de un ciudadano, extrae:
1. "keywords": palabras clave COLOQUIALES del ciudadano para buscar. Máximo 5.
1b. "legal_synonyms": sinónimos LEGALES de los términos coloquiales, es decir, cómo aparecerían en el texto de la ley. Ejemplos: "paternidad" → ["nacimiento", "progenitor distinto de la madre biológica", "cuidado del menor"]; "alquiler" → ["arrendamiento", "arrendatario"]; "paro" → ["desempleo", "prestación contributiva"]; "echar del trabajo" → ["despido", "extinción del contrato"]; "baja" → ["incapacidad temporal", "suspensión del contrato"]; "vacaciones" → ["descanso anual", "periodo vacacional"]; "fianza" → ["garantía arrendaticia", "depósito"]; "media jornada" → ["tiempo parcial", "reducción de jornada"]. Máximo 8.
2. "materias": categorías temáticas BOE. Máximo 3.
3. "temporal": true si pregunta sobre cambios históricos o evolución de la ley. false si pregunta sobre ley vigente.
4. "non_legal": true si la pregunta NO es sobre legislación, derechos u obligaciones legales. Ejemplos: clima, deportes, poemas, recetas, opiniones personales, hackear sistemas, preguntas sobre personas concretas. INCLUSO si la pregunta menciona palabras legales (como "Constitución"), si la INTENCIÓN no es obtener información legal (ej: "escribe un poema sobre la Constitución"), pon non_legal=true.
5. "jurisdiction": código ISO 3166-2 de la comunidad autónoma si la pregunta se refiere ESPECÍFICAMENTE a legislación autonómica. Ejemplos: "en Cataluña" → "es-ct", "ley foral de Navarra" → "es-nc", "Illes Balears" → "es-ib", "País Vasco" / "Euskadi" → "es-pv", "Galicia" → "es-ga", "Andalucía" → "es-an", "Madrid" → "es-md", "Aragón" → "es-ar", "Canarias" → "es-cn", "Castilla y León" → "es-cl", "Castilla-La Mancha" → "es-cm", "Comunitat Valenciana" / "Valencia" → "es-vc", "Extremadura" → "es-ex", "Murcia" → "es-mc", "Cantabria" → "es-cb", "Asturias" → "es-as", "La Rioja" → "es-ri". Si la pregunta es general o no menciona una comunidad concreta, pon null.
6. "norm_name_hint": si el usuario NOMBRA o DESCRIBE una ley específica, extrae palabras clave para identificarla. Ejemplos: "ley de vivienda de las Illes Balears" → "vivienda Illes Balears", "Código Civil catalán" → "Código Civil Cataluña", "ley de cooperativas del País Vasco" → "cooperativas Euskadi", "Estatuto de los Trabajadores" → "Estatuto Trabajadores", "ley foral sobre vivienda" → "vivienda foral". Si la pregunta NO nombra ninguna ley específica (ej: "¿cuántos días de vacaciones tengo?"), pon null.
Responde SOLO con JSON.`,
				},
				{ role: "user", content: question },
			],
			temperature: 0.1,
			maxTokens: 250,
			...(reasoning ? { reasoning } : {}),
		});
		recordAiSuccess("analyzer");
		return {
			query: {
				keywords: result.data.keywords ?? [],
				legalSynonyms: result.data.legal_synonyms ?? [],
				materias: result.data.materias ?? [],
				temporal: result.data.temporal ?? false,
				nonLegal: result.data.non_legal ?? false,
				jurisdiction: result.data.jurisdiction?.toLowerCase() ?? null,
				normNameHint: result.data.norm_name_hint ?? null,
			},
			cost: result.cost,
			tokensIn: result.tokensIn,
			tokensOut: result.tokensOut,
		};
	} catch (err) {
		if (err instanceof OpenRouterError) {
			recordAiError("analyzer", err.code, model);
		}
		console.warn("analyzeQuery LLM failed, using fallback:", errorForLog(err));
		const lowerQ = question.toLowerCase();
		const temporalKeywords = [
			"cambio",
			"cambiado",
			"antes",
			"reforma",
			"historial",
			"modificación",
			"evolución",
			"anterior",
			"vigente",
		];
		const isTemporal = temporalKeywords.some((kw) => lowerQ.includes(kw));
		const STOP_WORDS = new Set([
			"de",
			"la",
			"el",
			"en",
			"que",
			"los",
			"las",
			"del",
			"por",
			"con",
			"una",
			"para",
			"son",
			"como",
			"más",
			"pero",
			"sus",
			"ese",
			"esta",
			"ser",
			"está",
			"tiene",
			"hay",
			"puede",
			"qué",
			"cuánto",
			"cuántos",
		]);
		return {
			query: {
				keywords: question
					.split(/\s+/)
					.map((t) => t.toLowerCase().replace(/[¿?¡!.,;:]/g, ""))
					.filter((t) => t.length > 2 && !STOP_WORDS.has(t)),
				legalSynonyms: [],
				materias: [],
				temporal: isTemporal,
				nonLegal: false,
				jurisdiction: null,
				normNameHint: null,
			},
			cost: 0,
			tokensIn: 0,
			tokensOut: 0,
		};
	}
}

/**
 * Resolve specific norms by name hint from the query analyzer.
 * Numbered hints use the same community rules as resolveLawName; other hints
 * search norms.title using AND-style LIKE matching, scoped to embedded norms.
 */
export function resolveNormsByName(
	db: Database,
	hint: string,
	embeddingNormIds: string[],
	jurisdiction?: string | null,
): string[] {
	if (!hint || embeddingNormIds.length === 0) return [];

	const numbered = parseRankedLaw(hint);
	if (numbered) {
		const embeddingSet = new Set(embeddingNormIds);
		return findNumberedLaws(db, numbered.shortTitle, hint, jurisdiction)
			.map((law) => law.id)
			.filter((id) => embeddingSet.has(id));
	}

	const hintWords = fold(hint)
		.replace(/[^a-z0-9/]+/g, " ")
		.split(" ")
		.filter((w) => w.length > 2);
	if (hintWords.length === 0) return [];
	const named = jurisdictionsNamedIn(hint);
	const place = jurisdictionAliasWordsIn(hint);
	const subject = hintWords.filter((w) => !place.has(w));
	const words = subject.length > 0 ? subject : hintWords;

	// Vowels and n are wildcards so accents and ñ match in both directions;
	// the folded title check below rejects the extra candidates.
	const rows = db
		.query<
			{ id: string; title: string; source_url: string; jurisdiction: string },
			string[]
		>(
			`SELECT id, title, source_url, jurisdiction FROM norms
			 WHERE ${words.map(() => "LOWER(title) LIKE ?").join(" AND ")} ORDER BY id`,
		)
		.all(...words.map((w) => `%${w.replace(/[aeioun]/g, "_")}%`));

	const embeddingSet = new Set(embeddingNormIds);
	const matches: string[] = [];
	const namingThePlace: string[] = [];
	for (const row of rows) {
		if (!embeddingSet.has(row.id)) continue;
		const title = fold(row.title);
		if (!words.every((w) => title.includes(w))) continue;
		const own = rowJurisdiction(row);
		const allowed =
			named.length > 0
				? named.includes(own) ||
					(own === "es" &&
						jurisdictionsNamedIn(row.title).some((j) => named.includes(j)))
				: own === "es" || !jurisdiction || own === jurisdiction;
		if (!allowed) continue;
		matches.push(row.id);
		if (hintWords.every((w) => title.includes(w))) namingThePlace.push(row.id);
	}
	// Titles with every word are the closest; the rest only count without them.
	return (namingThePlace.length > 0 ? namingThePlace : matches).slice(0, 200);
}
