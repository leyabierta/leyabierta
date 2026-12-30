/**
 * Temporal resolution for RAG.
 *
 * Enriches retrieved articles with version history from the `versions` table.
 * When an article has been modified over time, includes the historical context
 * in the evidence packet so the LLM can explain how the law changed.
 */

import type { Database } from "bun:sqlite";
import { articleLabel } from "./article-number.ts";

export interface ArticleVersion {
	date: string;
	sourceId: string;
	text: string;
}

export interface TemporalContext {
	normId: string;
	blockId: string;
	blockTitle: string;
	currentText: string;
	versions: ArticleVersion[];
	hasChanges: boolean;
	/** Summary of changes for the evidence packet */
	changeSummary: string;
}

/**
 * Enrich articles with temporal context.
 * For each article, checks if it has multiple versions and builds a change summary.
 */
export function enrichWithTemporalContext(
	db: Database,
	articles: Array<{
		normId: string;
		blockId: string;
		blockTitle: string;
		text: string;
	}>,
): TemporalContext[] {
	if (articles.length === 0) return [];

	// Batch query: fetch all versions for all articles in one query
	const pairs = articles.map((a) => [a.normId, a.blockId] as const);
	const conditions = pairs
		.map(() => "(norm_id = ? AND block_id = ?)")
		.join(" OR ");
	const params = pairs.flat();

	const allVersions = db
		.query<
			{
				norm_id: string;
				block_id: string;
				date: string;
				source_id: string;
				text: string;
			},
			string[]
		>(
			`SELECT norm_id, block_id, date, source_id, text FROM versions
         WHERE ${conditions}
         ORDER BY date ASC`,
		)
		.all(...params);

	// Group by article key
	const versionMap = new Map<string, ArticleVersion[]>();
	for (const v of allVersions) {
		const key = `${v.norm_id}:${v.block_id}`;
		let arr = versionMap.get(key);
		if (!arr) {
			arr = [];
			versionMap.set(key, arr);
		}
		arr.push({ date: v.date, sourceId: v.source_id, text: v.text });
	}

	return articles.map((article) => {
		const versions =
			versionMap.get(`${article.normId}:${article.blockId}`) ?? [];

		const hasChanges = versions.length > 1;

		let changeSummary = "";
		if (hasChanges && versions.length >= 2) {
			const firstVersion = versions[0]!;
			const lastVersion = versions[versions.length - 1]!;
			changeSummary =
				`[HISTORIAL: Este artículo ha sido modificado ${versions.length - 1} veces. ` +
				`Versión original: ${firstVersion.date} (${firstVersion.sourceId}). ` +
				`Última modificación: ${lastVersion.date} (${lastVersion.sourceId}).]\n\n`;

			// Include the first and last version texts for comparison
			if (versions.length <= 3) {
				// If few versions, include all
				for (const v of versions) {
					changeSummary += `--- Versión ${v.date} (${v.sourceId}) ---\n${v.text.slice(0, 500)}\n\n`;
				}
			} else {
				// If many versions, include first, second-to-last, and last
				changeSummary += `--- Versión original ${firstVersion.date} ---\n${firstVersion.text.slice(0, 500)}\n\n`;
				const prevVersion = versions[versions.length - 2]!;
				changeSummary += `--- Versión anterior ${prevVersion.date} ---\n${prevVersion.text.slice(0, 500)}\n\n`;
				changeSummary += `--- Versión vigente ${lastVersion.date} ---\n${lastVersion.text.slice(0, 500)}\n\n`;
			}
		}

		return {
			normId: article.normId,
			blockId: article.blockId,
			blockTitle: article.blockTitle,
			currentText: article.text,
			versions,
			hasChanges,
			changeSummary,
		};
	});
}

// ── Excerpts of oversized articles ──

/** Share of the evidence budget an article too long to ever fit may take. */
const EXCERPT_BUDGET_SHARE = 0.25;
/** Below this many characters of article text, an excerpt is not worth adding. */
const MIN_EXCERPT_CHARS = 500;
const EXCERPT_NOTICE =
	"[EXTRACTO: este artículo es demasiado largo para incluirlo entero. Aquí solo está su comienzo; NO es el texto completo. Que algo no aparezca aquí no significa que la ley no lo diga.]";
const EXCERPT_END = "[…] (fin del extracto; el artículo continúa)";

/**
 * Evidence chunk for an article too long to ever fit whole: the start of its
 * text, marked as an excerpt. A retrieved sub-chunk carries only its apartado,
 * so this keeps the start of the retrieved passage; a whole article carries no
 * hint of which passage matched. Returns null when no useful room is left.
 */
export function buildExcerptChunk(
	header: string,
	text: string,
	maxTokens: number,
	usedTokens: number,
): string | null {
	const tokens = Math.min(
		Math.floor(maxTokens * EXCERPT_BUDGET_SHARE),
		maxTokens - usedTokens,
	);
	const head = `${header}\n${EXCERPT_NOTICE}\n`;
	const tail = `\n${EXCERPT_END}\n\n`;
	const room = tokens * 4 - head.length - tail.length;
	if (room < MIN_EXCERPT_CHARS) return null;

	const cut = text.slice(0, room);
	// End on a paragraph, or at least on a word: half a figure would mislead.
	let end = cut.lastIndexOf("\n");
	if (end < room / 2) end = cut.lastIndexOf(" ");
	return head + (end > 0 ? cut.slice(0, end) : cut) + tail;
}

/**
 * Build evidence text with temporal context.
 * If an article has changes, includes the version history.
 */
export function buildTemporalEvidence(
	contexts: TemporalContext[],
	maxTokens: number = 6000,
): string {
	let evidence = "";
	let approxTokens = 0;

	for (const ctx of contexts) {
		const header = ctx.hasChanges
			? `[${ctx.normId}, ${articleLabel(ctx.blockTitle)}]\n${ctx.changeSummary}\nTEXTO VIGENTE:`
			: `[${ctx.normId}, ${articleLabel(ctx.blockTitle)}]`;
		let chunk = `${header}\n${ctx.currentText}\n\n`;

		if (Math.ceil(chunk.length / 4) > maxTokens) {
			const excerpt = buildExcerptChunk(
				header,
				ctx.currentText,
				maxTokens,
				approxTokens,
			);
			if (!excerpt) continue;
			chunk = excerpt;
		}

		const chunkTokens = Math.ceil(chunk.length / 4);
		if (approxTokens + chunkTokens > maxTokens) continue;
		evidence += chunk;
		approxTokens += chunkTokens;
	}

	return evidence;
}

/**
 * Build a reform history header for each norm in the evidence.
 * Queries the `reforms` table and returns a structured preamble.
 * Only includes norms that have been reformed (>1 version).
 */
export function buildReformHistoryHeader(
	db: Database,
	normIds: string[],
): string {
	const unique = [...new Set(normIds)];
	if (unique.length === 0) return "";

	const ph = unique.map(() => "?").join(",");
	const reforms = db
		.query<{ norm_id: string; date: string; source_id: string }, string[]>(
			`SELECT norm_id, date, source_id FROM reforms
			 WHERE norm_id IN (${ph}) ORDER BY norm_id, date ASC`,
		)
		.all(...unique);

	const titles = db
		.query<{ id: string; title: string }, string[]>(
			`SELECT id, title FROM norms WHERE id IN (${ph})`,
		)
		.all(...unique);
	const titleMap = new Map(titles.map((t) => [t.id, t.title]));

	const byNorm = new Map<string, Array<{ date: string; sourceId: string }>>();
	for (const r of reforms) {
		let arr = byNorm.get(r.norm_id);
		if (!arr) {
			arr = [];
			byNorm.set(r.norm_id, arr);
		}
		arr.push({ date: r.date, sourceId: r.source_id });
	}

	let header = "";
	for (const normId of unique) {
		const entries = byNorm.get(normId);
		if (!entries || entries.length <= 1) continue;

		const title = titleMap.get(normId) ?? normId;
		const reformCount = entries.length - 1;
		header += `[HISTORIAL DE REFORMAS — ${normId} — ${title}]\n`;
		header += `Esta norma tiene ${entries.length} versiones (1 original + ${reformCount} reforma${reformCount !== 1 ? "s" : ""}):\n`;
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i]!;
			const label = i === 0 ? "versión original" : "reforma";
			header += `- ${e.date} (${label}, ${e.sourceId})\n`;
		}
		header += "\n";
	}

	return header;
}
