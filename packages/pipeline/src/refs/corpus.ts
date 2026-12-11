/**
 * Lectura del corpus cacheado (`data/json/*.json`) para el linter.
 *
 * Dos recorridos separados a propósito:
 *
 *  1. `buildIndexFromCache` lee solo metadatos y títulos de bloque y devuelve
 *     el índice de resolución.
 *  2. `forEachCachedNorm` vuelve a leer cada fichero para lintarlo.
 *
 * Con 12.000 normas y 2,3 GB de JSON, retener todos los textos en memoria no
 * es viable. Releer desde disco cuesta menos que mantener el corpus entero
 * en el proceso, y el JSON cache es la única fuente que tiene a la vez
 * `currentText` y el título de cada bloque.
 */

import { Glob } from "bun";
import { resolveJurisdiction } from "../spain/jurisdictions.ts";
import {
	type DesignationSummary,
	type LintableNorm,
	type LintBlock,
	summarizeDesignations,
} from "./lint.ts";
import { buildNormIndex, type NormIndex, type NormRecord } from "./resolve.ts";

/**
 * Bloques que no son texto normativo: notas editoriales, firmas y
 * encabezados. Se conservan para las designaciones (un título "Artículo 5"
 * en un encabezado sigue siendo la designación del artículo), pero no se
 * lintean.
 */
const NON_LEGISLATIVE_TYPES = new Set([
	"nota_inicial",
	"encabezado",
	"firma",
	"cabecera",
	"instrumento",
]);

interface CachedMetadata {
	id?: unknown;
	title?: unknown;
	shortTitle?: unknown;
	status?: unknown;
	country?: unknown;
	source?: unknown;
	department?: unknown;
	rank?: unknown;
}

interface CachedArticle {
	blockId?: unknown;
	blockType?: unknown;
	title?: unknown;
	currentText?: unknown;
	/** Fecha ISO de caducidad del bloque (`fecha_caducidad` del BOE). */
	expiresAt?: unknown;
}

export interface CachedNormFile {
	metadata?: CachedMetadata;
	articles?: CachedArticle[];
}

function asString(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

/**
 * Un bloque caducado no forma parte del texto vigente: el BOE lo conserva
 * solo para no perder el texto anterior (p. ej. el artículo que una reforma
 * renumeró). Si se lintea como vigente, el linter denuncia una numeración
 * repetida que el lector nunca ve en el BOE, y si se cuenta como
 * designación existente, una cita a ese artículo deja de detectarse como
 * rota.
 */
function isExpired(article: CachedArticle): boolean {
	return asString(article.expiresAt) !== "";
}

/**
 * Jurisdicción canónica (`es`, `es-ct`, `es-ar`…). `resolveJurisdiction` lanza
 * cuando una norma autonómica no se puede resolver; aquí se devuelve "" en vez
 * de "es" para que el resolver no la confunda con una norma estatal. El
 * linter analiza 12.000 normas: una norma inclasificable no debe abortar la
 * ejecución entera.
 */
function jurisdictionOf(
	metadata: CachedMetadata | undefined,
	id: string,
): string {
	try {
		return resolveJurisdiction({
			id,
			source: asString(metadata?.source),
			department: asString(metadata?.department),
			country: asString(metadata?.country, "es"),
		});
	} catch {
		return "";
	}
}

export async function listCachedNormFiles(jsonDir: string): Promise<string[]> {
	const glob = new Glob("*.json");
	const files: string[] = [];
	for await (const path of glob.scan(jsonDir)) {
		files.push(`${jsonDir}/${path}`);
	}
	return files.sort();
}

export function cachedToLintable(raw: CachedNormFile): LintableNorm | null {
	const metadata = raw.metadata;
	const id = asString(metadata?.id);
	if (!id) return null;

	const articles = Array.isArray(raw.articles) ? raw.articles : [];
	const blocks: LintBlock[] = [];
	for (const article of articles) {
		const blockId = asString(article.blockId);
		if (!blockId) continue;
		if (isExpired(article)) continue;
		const blockType = asString(article.blockType);
		const text = NON_LEGISLATIVE_TYPES.has(blockType)
			? ""
			: asString(article.currentText);
		blocks.push({
			id: blockId,
			title: asString(article.title),
			type: blockType,
			text,
		});
	}

	return {
		id,
		shortTitle: asString(metadata?.shortTitle, id),
		title: asString(metadata?.title),
		status: asString(metadata?.status, "vigente"),
		jurisdiction: jurisdictionOf(metadata, id),
		rank: asString(metadata?.rank),
		blocks,
	};
}

export function readCachedNorm(raw: CachedNormFile): LintableNorm | null {
	const norm = cachedToLintable(raw);
	return norm && norm.blocks.length > 0 ? norm : null;
}

export async function buildIndexFromCache(
	jsonDir: string,
	options: { readonly files?: readonly string[] } = {},
): Promise<NormIndex> {
	const files = options.files ?? (await listCachedNormFiles(jsonDir));
	const records: NormRecord[] = [];

	for (const file of files) {
		let raw: CachedNormFile;
		try {
			raw = (await Bun.file(file).json()) as CachedNormFile;
		} catch {
			continue;
		}

		const metadata = raw.metadata;
		const id = asString(metadata?.id);
		if (!id) continue;

		const articles = Array.isArray(raw.articles) ? raw.articles : [];
		const summary: DesignationSummary = summarizeDesignations(
			articles
				.filter((article) => !isExpired(article))
				.map((article) => ({
					id: asString(article.blockId),
					title: asString(article.title),
				}))
				.filter((block) => block.id !== ""),
		);

		records.push({
			id,
			shortTitle: asString(metadata?.shortTitle, id),
			title: asString(metadata?.title),
			status: asString(metadata?.status, "vigente"),
			jurisdiction: jurisdictionOf(metadata, id),
			designations: new Set(summary.byKey.keys()),
			designationPaths: summary.articlePaths,
			designationPathKeys: summary.articlePathKeys,
			articleRanges: summary.articleRanges,
			articleDesignations: summary.articleCount,
			disposicionDesignations: summary.disposicionCount,
		});
	}

	return buildNormIndex(records);
}

export interface CachedNormResult {
	readonly file: string;
	readonly norm: LintableNorm;
}

/**
 * Recorre las normas cacheadas y entrega cada una ya convertida. El
 * consumidor decide si la lintea y la descarta.
 */
export async function forEachCachedNorm(
	files: readonly string[],
	visit: (result: CachedNormResult) => boolean | Promise<boolean>,
): Promise<number> {
	let count = 0;
	for (const file of files) {
		let raw: CachedNormFile;
		try {
			raw = (await Bun.file(file).json()) as CachedNormFile;
		} catch {
			continue;
		}
		const norm = readCachedNorm(raw);
		if (!norm) continue;
		const shouldContinue = await visit({ file, norm });
		count++;
		if (shouldContinue === false) break;
	}
	return count;
}
