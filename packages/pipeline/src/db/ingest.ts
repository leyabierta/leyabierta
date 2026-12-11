/**
 * Ingest JSON cache files into SQLite.
 *
 * Reads the data/json/*.json files produced by the pipeline
 * and inserts them into the database in batches to avoid OOM.
 */

import type { Database } from "bun:sqlite";
import { Glob } from "bun";
import { resolveJurisdiction } from "../spain/jurisdictions.ts";
import { isPlausibleReformDate } from "../utils/date.ts";

const DEFAULT_BATCH_SIZE = 100;

/** Shape of the JSON cache files written by pipeline.ts */
interface CachedNorm {
	metadata: {
		title: string;
		shortTitle: string;
		id: string;
		country: string;
		rank: string;
		published: string;
		updated: string;
		status: string;
		department: string;
		source: string;
	};
	articles: Array<{
		blockId: string;
		blockType: string;
		title: string;
		position: number;
		/**
		 * Fecha ISO de caducidad (BOE `fecha_caducidad`), o `null`/ausente.
		 * Un bloque caducado conserva su texto para la historia, pero no
		 * pertenece a las tablas de texto vigente (`blocks`, `versions`,
		 * `reform_blocks`): ahí duplicaría el artículo que lo reemplazó.
		 */
		expiresAt?: string | null;
		versions: Array<{
			date: string;
			sourceId: string;
			text: string;
		}>;
		currentText: string;
	}>;
	reforms: Array<{
		date: string;
		sourceId: string;
		affectedBlocks: string[];
	}>;
}

export interface IngestResult {
	normsInserted: number;
	blocksInserted: number;
	versionsInserted: number;
	reformsInserted: number;
	/** Reforms rejected for having an implausible date (outside [1800-01-01, today+5y]). */
	reformsRejected: number;
	errors: string[];
	duration: number;
}

interface IngestOptions {
	ids?: string[];
	batchSize?: number;
}

/** Validate that a parsed JSON has the required CachedNorm shape. */
export function validateNorm(data: unknown): {
	valid: boolean;
	errors: string[];
} {
	const errors: string[] = [];
	if (!data || typeof data !== "object") {
		errors.push("Not an object");
		return { valid: false, errors };
	}

	const d = data as Record<string, unknown>;
	const meta = d.metadata as Record<string, unknown> | undefined;
	if (!meta || typeof meta !== "object") {
		errors.push("Missing metadata");
		return { valid: false, errors };
	}

	for (const field of [
		"id",
		"title",
		"country",
		"rank",
		"published",
		"status",
	]) {
		if (!meta[field] || typeof meta[field] !== "string") {
			errors.push(`Missing or invalid metadata.${field}`);
		}
	}

	if (!Array.isArray(d.articles)) {
		errors.push("Missing articles array");
	}

	if (!Array.isArray(d.reforms)) {
		errors.push("Missing reforms array");
	}

	return { valid: errors.length === 0, errors };
}

/** Normalize a single article from snake_case to camelCase and add defaults. */
export function normalizeArticle(
	article: Record<string, unknown>,
	index: number,
): CachedNorm["articles"][number] {
	const blockId = (article.blockId ?? article.block_id ?? "") as string;
	const blockType = (article.blockType ?? article.block_type ?? "") as string;
	const title = (article.title ?? "") as string;
	const position = (article.position ?? index) as number;
	const expiresAt = (article.expiresAt ?? null) as string | null;
	const versions = (article.versions ??
		[]) as CachedNorm["articles"][number]["versions"];

	let currentText = article.currentText as string | undefined;
	if (currentText === undefined || currentText === null) {
		// Default to the text of the last version
		currentText = versions.at(-1)?.text ?? "";
	}

	return {
		blockId,
		blockType,
		title,
		position,
		expiresAt,
		versions,
		currentText,
	};
}

/**
 * Re-index the given norms in `blocks_fts`, the article-level BM25 index the
 * API's RAG search reads. The API creates and first fills the table
 * (`packages/api/src/services/rag/blocks-fts.ts`, same columns and filter);
 * without this refresh, laws ingested later never reach `/v1/ask`'s BM25 leg
 * and reformed articles stay searchable only by their old text.
 *
 * Returns the number of articles written, or null when the table does not
 * exist yet (the API will build it whole on its next start).
 */
export function refreshBlocksFts(
	db: Database,
	normIds: string[],
): number | null {
	const exists = db
		.query(
			"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'blocks_fts'",
		)
		.get();
	if (!exists) return null;
	if (normIds.length === 0) return 0;

	// norm_id is UNINDEXED in the FTS table, so a filtered DELETE is a full
	// scan: do it once for the whole set, not once per norm.
	db.exec(
		"CREATE TEMP TABLE IF NOT EXISTS blocks_fts_refresh_ids (id TEXT PRIMARY KEY)",
	);
	const insertId = db.prepare(
		"INSERT OR IGNORE INTO blocks_fts_refresh_ids (id) VALUES (?)",
	);
	let written = 0;
	try {
		db.transaction(() => {
			db.exec("DELETE FROM blocks_fts_refresh_ids");
			for (const id of normIds) insertId.run(id);
			db.exec(
				"DELETE FROM blocks_fts WHERE norm_id IN (SELECT id FROM blocks_fts_refresh_ids)",
			);
			written = db.run(/* sql */ `
				INSERT INTO blocks_fts (norm_id, block_id, title, norm_title, content)
				SELECT b.norm_id, b.block_id, b.title, n.title, b.current_text
				FROM blocks b
				JOIN norms n ON n.id = b.norm_id
				WHERE b.norm_id IN (SELECT id FROM blocks_fts_refresh_ids)
				  AND b.block_type = 'precepto'
				  AND b.current_text != ''
			`).changes;
		})();
	} finally {
		insertId.finalize();
		db.exec("DROP TABLE IF EXISTS blocks_fts_refresh_ids");
	}
	return written;
}

export async function ingestJsonDir(
	db: Database,
	jsonDir: string,
	options?: IngestOptions,
): Promise<IngestResult> {
	const startTime = performance.now();
	const batchSize = options?.batchSize ?? DEFAULT_BATCH_SIZE;

	// Disable fsync for bulk ingest — safe because we can re-run if interrupted
	db.exec("PRAGMA synchronous = OFF");
	db.exec("PRAGMA temp_store = MEMORY");

	const result: IngestResult = {
		normsInserted: 0,
		blocksInserted: 0,
		versionsInserted: 0,
		reformsInserted: 0,
		reformsRejected: 0,
		errors: [],
		duration: 0,
	};

	// Collect file paths
	const glob = new Glob("*.json");
	let files: string[] = [];
	for await (const path of glob.scan(jsonDir)) {
		files.push(`${jsonDir}/${path}`);
	}

	if (files.length === 0) {
		result.errors.push(`No JSON files found in ${jsonDir}`);
		result.duration = performance.now() - startTime;
		return result;
	}

	// Filter by IDs if provided
	if (options?.ids && options.ids.length > 0) {
		const idSet = new Set(options.ids.map((id) => `${id}.json`));
		files = files.filter((f) => {
			const basename = f.split("/").pop() ?? "";
			return idSet.has(basename);
		});
		if (files.length === 0) {
			result.errors.push(
				`No JSON files found for IDs: ${options.ids.join(", ")}`,
			);
			result.duration = performance.now() - startTime;
			return result;
		}
	}

	// --- Incremental ingest: compute hashes and skip unchanged files ---
	db.exec(/* sql */ `
		CREATE TABLE IF NOT EXISTS ingest_checksums (
			file_path TEXT PRIMARY KEY,
			hash      TEXT NOT NULL
		)
	`);

	const getChecksum = db.prepare<{ hash: string }, [string]>(
		"SELECT hash FROM ingest_checksums WHERE file_path = ?",
	);

	const fileHashes = new Map<string, string>();
	const changedFiles: string[] = [];

	for (const file of files) {
		let hash: string;
		try {
			const raw = await Bun.file(file).json();
			const { analisis: _, ...stable } = raw as Record<string, unknown>;
			hash = Bun.hash(
				new TextEncoder().encode(JSON.stringify(stable)),
			).toString(36);
		} catch {
			const content = await Bun.file(file).arrayBuffer();
			hash = Bun.hash(new Uint8Array(content)).toString(36);
		}
		fileHashes.set(file, hash);

		const existing = getChecksum.get(file);
		if (existing && existing.hash === hash) {
			continue; // unchanged
		}
		changedFiles.push(file);
	}

	const skippedCount = files.length - changedFiles.length;
	console.log(
		`  Incremental ingest: ${changedFiles.length} changed, ${skippedCount} skipped (of ${files.length} total)`,
	);

	if (changedFiles.length === 0) {
		console.log("  Nothing changed — skipping ingest entirely.");
		result.duration = performance.now() - startTime;
		return result;
	}

	// Only process changed files from here on
	files = changedFiles;
	const totalFiles = files.length;

	// Prepare statements
	const insertNorm = db.prepare(/* sql */ `
		INSERT OR REPLACE INTO norms (id, title, short_title, country, jurisdiction, rank, published_at, updated_at, status, department, source_url, citizen_summary)
		VALUES ($id, $title, $shortTitle, $country, $jurisdiction, $rank, $publishedAt, $updatedAt, $status, $department, $sourceUrl, $citizenSummary)
	`);

	const insertBlock = db.prepare(/* sql */ `
		INSERT OR REPLACE INTO blocks (norm_id, block_id, block_type, title, position, current_text)
		VALUES ($normId, $blockId, $blockType, $title, $position, $currentText)
	`);

	const insertVersion = db.prepare(/* sql */ `
		INSERT OR REPLACE INTO versions (norm_id, block_id, date, source_id, text)
		VALUES ($normId, $blockId, $date, $sourceId, $text)
	`);

	const insertReform = db.prepare(/* sql */ `
		INSERT OR REPLACE INTO reforms (norm_id, date, source_id)
		VALUES ($normId, $date, $sourceId)
	`);

	const insertReformBlock = db.prepare(/* sql */ `
		INSERT OR REPLACE INTO reform_blocks (norm_id, reform_date, reform_source_id, block_id)
		VALUES ($normId, $reformDate, $reformSourceId, $blockId)
	`);

	// Stale rows: a re-ingest cannot remove what a previous run wrote
	// (INSERT OR REPLACE only touches the ids it is given), and `blocks` is
	// referenced by `citizen_article_summaries` and `reform_blocks`. Deleting
	// the block without its dependents raises FOREIGN KEY and aborts the whole
	// norm — exactly the laws this fixes, which are the ones that had an AI
	// summary written for the ghost article.
	const deleteArticleSummary = db.prepare(/* sql */ `
		DELETE FROM citizen_article_summaries
		WHERE norm_id = $normId AND block_id = $blockId
	`);
	const deleteArticleTags = db.prepare(/* sql */ `
		DELETE FROM citizen_tags
		WHERE norm_id = $normId AND block_id = $blockId
	`);
	const deleteReformBlock = db.prepare(/* sql */ `
		DELETE FROM reform_blocks
		WHERE norm_id = $normId AND block_id = $blockId
	`);
	const deleteVersion = db.prepare(/* sql */ `
		DELETE FROM versions
		WHERE norm_id = $normId AND block_id = $blockId
	`);
	const deleteBlock = db.prepare(/* sql */ `
		DELETE FROM blocks
		WHERE norm_id = $normId AND block_id = $blockId
	`);
	const selectBlockIds = db.prepare<{ block_id: string }, [string]>(
		/* sql */ `SELECT block_id FROM blocks WHERE norm_id = ?`,
	);

	// Process in batches — data insertion only, FTS rebuilt at end
	const totalBatches = Math.ceil(totalFiles / batchSize);
	const ingestedIds: string[] = [];
	// Files whose norm made it through the transaction. A file that failed is
	// NOT marked as ingested: its checksum must not be stored, or the next run
	// would see it as "unchanged" and skip the retry forever.
	const ingestedFiles = new Set<string>();

	for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
		const batchStart = performance.now();
		const start = batchIndex * batchSize;
		const end = Math.min(start + batchSize, totalFiles);
		const batchFiles = files.slice(start, end);

		// Read and validate this batch
		const batchNorms: Array<{ file: string; data: CachedNorm }> = [];
		for (const file of batchFiles) {
			try {
				const raw = await Bun.file(file).json();

				const validation = validateNorm(raw);
				if (!validation.valid) {
					result.errors.push(
						`Skipping ${file}: ${validation.errors.join(", ")}`,
					);
					continue;
				}

				// Normalize articles
				const data = raw as CachedNorm;
				data.articles = (data.articles || []).map(
					(a: Record<string, unknown>, i: number) => normalizeArticle(a, i),
				);

				batchNorms.push({ file, data });
			} catch (e) {
				result.errors.push(`Failed to read ${file}: ${e}`);
			}
		}

		// Insert batch in a single transaction
		const insertBatch = db.transaction(() => {
			for (const { file, data } of batchNorms) {
				try {
					const { metadata, articles, reforms } = data;

					// Preserve existing citizen_summary if norm is being re-ingested
					const existingSummary =
						db
							.query<{ citizen_summary: string }, [string]>(
								"SELECT citizen_summary FROM norms WHERE id = ?",
							)
							.get(metadata.id)?.citizen_summary ?? "";

					const jurisdiction = resolveJurisdiction({
						id: metadata.id,
						source: metadata.source,
						department: metadata.department,
						country: metadata.country,
					});

					insertNorm.run({
						$id: metadata.id,
						$title: metadata.title,
						$shortTitle: metadata.shortTitle ?? "",
						$country: metadata.country ?? "es",
						$jurisdiction: jurisdiction,
						$rank: metadata.rank,
						$publishedAt: metadata.published,
						$updatedAt: metadata.updated ?? "",
						$status: metadata.status,
						$department: metadata.department ?? "",
						$sourceUrl: metadata.source ?? "",
						$citizenSummary: existingSummary,
					});
					result.normsInserted++;
					ingestedIds.push(metadata.id);

					const expiredIds = new Set(
						articles
							.filter((article) => article.expiresAt)
							.map((article) => article.blockId),
					);

					for (const article of articles) {
						// Caducado: el BOE lo conserva para no perder el texto anterior,
						// pero no está vigente (p. ej. el artículo que una reforma
						// renumeró). No se inserta; la reconciliación de abajo borra
						// las filas que dejó una ingesta anterior.
						if (article.expiresAt) continue;

						insertBlock.run({
							$normId: metadata.id,
							$blockId: article.blockId,
							$blockType: article.blockType,
							$title: article.title,
							$position: article.position,
							$currentText: article.currentText,
						});
						result.blocksInserted++;

						for (const version of article.versions) {
							insertVersion.run({
								$normId: metadata.id,
								$blockId: article.blockId,
								$date: version.date,
								$sourceId: version.sourceId,
								$text: version.text,
							});
							result.versionsInserted++;
						}
					}

					for (const reform of reforms) {
						// Reject (not silently drop) reforms with implausible dates —
						// the BOE feed has produced garbage like `2929-11-19` in
						// production, which contaminates MAX(reforms.date) and any
						// "last reform" freshness signal downstream. Loud warning so
						// operators see it in the ingest logs, not a quiet skip.
						if (!isPlausibleReformDate(reform.date)) {
							result.reformsRejected++;
							// Counted separately, NOT pushed to result.errors: bad
							// source data is not an ingest failure, and folding it
							// into the error count makes a healthy run report
							// "Errors: 1" forever. The CLI prints reformsRejected
							// on its own line.
							console.warn(
								`  [WARN] Rejected implausible reform date "${reform.date}" for norm ${metadata.id} (source ${reform.sourceId}) — outside plausible range`,
							);
							continue;
						}

						insertReform.run({
							$normId: metadata.id,
							$date: reform.date,
							$sourceId: reform.sourceId,
						});
						result.reformsInserted++;

						for (const blockId of reform.affectedBlocks) {
							// Un bloque caducado ya no existe en `blocks`: enlazarlo
							// dejaría una fila huérfana en reform_blocks.
							if (expiredIds.has(blockId)) continue;
							insertReformBlock.run({
								$normId: metadata.id,
								$reformDate: reform.date,
								$reformSourceId: reform.sourceId,
								$blockId: blockId,
							});
						}
					}

					// Reconciliación: cualquier fila de `blocks` de esta norma que el
					// JSON ya no lista es texto que el BOE retiró. Se borra con sus
					// dependientes (resumen ciudadano, etiquetas de artículo,
					// versiones y enlaces de reforma), en el orden que exigen las
					// claves foráneas. Cubre también un bloque que desaparece por
					// cualquier otra razón, no solo la caducidad.
					//
					// No toca `embeddings`: esa tabla no tiene clave foránea a
					// `blocks`, así que los vectores de un bloque retirado sobreviven
					// a esta limpieza y la pata vectorial del RAG puede seguir
					// devolviéndolos hasta que el operador corra
					// `sync-embeddings.ts --remove-only`.
					const liveIds = new Set(
						articles
							.filter((article) => !article.expiresAt)
							.map((article) => article.blockId),
					);
					for (const { block_id: blockId } of selectBlockIds.all(metadata.id)) {
						if (liveIds.has(blockId)) continue;
						const params = { $normId: metadata.id, $blockId: blockId };
						deleteArticleSummary.run(params);
						deleteArticleTags.run(params);
						deleteReformBlock.run(params);
						deleteVersion.run(params);
						deleteBlock.run(params);
					}

					ingestedFiles.add(file);
				} catch (e) {
					result.errors.push(`Failed to ingest ${file}: ${e}`);
				}
			}
		});

		insertBatch();

		const batchDuration = ((performance.now() - batchStart) / 1000).toFixed(1);
		const processed = end;
		const pct = ((processed / totalFiles) * 100).toFixed(1);
		console.log(
			`  [${processed}/${totalFiles}] batch ${batchIndex + 1}/${totalBatches} (${pct}%) — ${batchDuration}s`,
		);
	}

	// Rebuild FTS index in batches
	const ftsTotal = ingestedIds.length;
	console.log(`  Rebuilding FTS index for ${ftsTotal} norms...`);
	const ftsStart = performance.now();
	const ftsBatchSize = 500;
	const ftsBatches = Math.ceil(ftsTotal / ftsBatchSize);

	const deleteFts = db.prepare(
		/* sql */ `DELETE FROM norms_fts WHERE norm_id = $normId`,
	);
	const insertFts = db.prepare(/* sql */ `
		INSERT INTO norms_fts (norm_id, title, content, citizen_tags, citizen_summary)
		VALUES ($normId, $title, $content, $citizenTags, $citizenSummary)
	`);
	const selectNorm = db.prepare<
		{ title: string; citizen_summary: string },
		[string]
	>("SELECT title, citizen_summary FROM norms WHERE id = ?");
	const selectBlocks = db.prepare<{ current_text: string }, [string]>(
		"SELECT current_text FROM blocks WHERE norm_id = ?",
	);
	const selectTags = db.prepare<{ tag: string }, [string]>(
		"SELECT DISTINCT tag FROM citizen_tags WHERE norm_id = ?",
	);
	const selectSummaries = db.prepare<{ summary: string }, [string]>(
		"SELECT summary FROM citizen_article_summaries WHERE norm_id = ?",
	);

	for (let fi = 0; fi < ftsBatches; fi++) {
		const fbStart = performance.now();
		const fStart = fi * ftsBatchSize;
		const fEnd = Math.min(fStart + ftsBatchSize, ftsTotal);
		const ftsBatch = ingestedIds.slice(fStart, fEnd);

		const rebuildBatch = db.transaction(() => {
			for (const normId of ftsBatch) {
				const norm = selectNorm.get(normId);
				if (!norm) continue;

				const blockTexts = selectBlocks
					.all(normId)
					.map((b) => b.current_text)
					.filter(Boolean)
					.join("\n");

				const citizenTags = selectTags
					.all(normId)
					.map((r) => r.tag)
					.join(" ");

				const articleSummaries = selectSummaries
					.all(normId)
					.map((r) => r.summary)
					.join("\n");

				deleteFts.run({ $normId: normId });
				insertFts.run({
					$normId: normId,
					$title: norm.title,
					$content: `${blockTexts}\n${articleSummaries}`,
					$citizenTags: citizenTags,
					$citizenSummary: norm.citizen_summary,
				});
			}
		});

		rebuildBatch();

		const fbDur = ((performance.now() - fbStart) / 1000).toFixed(1);
		const fPct = ((fEnd / ftsTotal) * 100).toFixed(1);
		console.log(`  FTS [${fEnd}/${ftsTotal}] (${fPct}%) — ${fbDur}s`);
	}

	const ftsDuration = ((performance.now() - ftsStart) / 1000).toFixed(1);
	console.log(`  FTS rebuild done — ${ftsDuration}s`);

	const blocksFtsStart = performance.now();
	const blocksFtsRows = refreshBlocksFts(db, ingestedIds);
	if (blocksFtsRows !== null) {
		console.log(
			`  blocks_fts refreshed: ${blocksFtsRows} articles for ${ingestedIds.length} norms — ${((performance.now() - blocksFtsStart) / 1000).toFixed(1)}s`,
		);
	}

	// Persist checksums for successfully ingested files
	const upsertChecksum = db.prepare(/* sql */ `
		INSERT OR REPLACE INTO ingest_checksums (file_path, hash)
		VALUES ($filePath, $hash)
	`);
	const saveChecksums = db.transaction(() => {
		for (const file of ingestedFiles) {
			const hash = fileHashes.get(file);
			if (hash) {
				upsertChecksum.run({ $filePath: file, $hash: hash });
			}
		}
	});
	saveChecksums();
	console.log(
		`  Saved ${ingestedFiles.size} checksums for next incremental run.`,
	);

	// Restore safe sync mode for normal API operation
	db.exec("PRAGMA synchronous = NORMAL");

	result.duration = performance.now() - startTime;
	return result;
}
