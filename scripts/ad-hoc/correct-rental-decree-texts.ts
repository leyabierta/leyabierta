/**
 * Corrects the citizen texts about the autumn 2026 rental decrees.
 *
 * Why it was needed: Congress repealed the Reales Decretos-leyes 26/2026 and
 * 27/2026 on 2026-10-02 and 28/2026 on 2026-11-12, but the site kept
 * presenting them as rules in force. A repeal reaches us as one more reform of
 * the law it restores, so the generated headlines said that landlords "deberán
 * indemnizar". And per-article summaries are never regenerated once they
 * exist, so those of the LAU (BOE-A-1994-26003) still described the text
 * before the Real Decreto-ley 29/2026 (in force since 2026-10-08): two of them
 * said the opposite of the current article (11 and 25).
 *
 * The texts are in correct-rental-decree-texts.json, written from the BOE
 * texts and reviewed by hand. Each entry carries the text it replaces (`was`,
 * and `was_summary` for the changes): if the database holds anything else,
 * nothing at all is written.
 *
 * Dry run by default. --apply needs --backup FILE: the current rows are
 * written there first, then everything goes in one transaction, the laws'
 * search index included (norms_fts holds copies of these texts). Idempotent: a
 * row that already has the new text is skipped.
 *
 * HOW TO RUN IN PRODUCTION, from the server's checkout (`scripts/` is not in
 * the Docker image, and its root is read-only, so `docker cp` is refused). The
 * lock keeps the daily pipeline from writing at the same time:
 *
 *   for e in ts json; do
 *     docker exec -i code-api-1 sh -c "cat > /tmp/correct-rental-decree-texts.$e" \
 *       < scripts/ad-hoc/correct-rental-decree-texts.$e
 *   done
 *   docker exec code-api-1 bun run /tmp/correct-rental-decree-texts.ts /data/leyabierta.db
 *   flock -w 60 /var/lock/leyabierta-pipeline.lock \
 *     docker exec code-api-1 bun run /tmp/correct-rental-decree-texts.ts /data/leyabierta.db \
 *     --apply --backup /data/correct-rental-decree-texts-backup.json
 *
 * The web shows the new texts after the next deploy.
 *
 * Usage: correct-rental-decree-texts.ts [db-path] [--apply --backup FILE]
 */

import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MODEL = "anthropic/claude-opus-5-6";
const PROMPT_VERSION = "manual-2027-01-02";

interface Texts {
	reforms: {
		norm: string;
		source: string;
		date: string;
		was: string;
		was_summary: string;
		type: string;
		headline: string;
		summary: string;
	}[];
	articles: { norm: string; block: string; was: string; summary: string }[];
	norms: { norm: string; was: string; summary: string }[];
}

/**
 * The row `ingest` would build: articles, their summaries, and the law's own.
 * Found through the index's own table: filtering norms_fts by norm_id reads the
 * text of every law, with the database locked.
 */
const REINDEX = `
	UPDATE norms_fts SET
		citizen_summary = (SELECT citizen_summary FROM norms WHERE id = ?1),
		content = (SELECT group_concat(t, char(10)) FROM (
			SELECT current_text AS t FROM blocks WHERE norm_id = ?1 AND current_text != ''
			UNION ALL
			SELECT summary FROM citizen_article_summaries WHERE norm_id = ?1))
	WHERE rowid = (SELECT id FROM norms_fts_content WHERE c0 = ?1)`;

export function correctRentalTexts(
	db: Database,
	texts: Texts,
	opts: { apply: boolean; onBackup?: (rows: unknown[]) => void },
): { pending: string[]; done: string[]; problems: string[] } {
	const pending: string[] = [];
	const done: string[] = [];
	const problems: string[] = [];
	const backup: unknown[] = [];
	const writes: (() => number)[] = [];

	const check = (
		label: string,
		table: string,
		row: Record<string, unknown> | null,
		current: unknown,
		was: string,
		now: string,
		write: () => number,
	) => {
		if (!row) problems.push(`${label}: no such row`);
		else if (current === now) done.push(label);
		else if (current !== was)
			problems.push(`${label}: unexpected text: ${String(current)}`);
		else {
			pending.push(label);
			backup.push({ table, ...row });
			writes.push(write);
		}
	};

	for (const r of texts.reforms) {
		const key = [r.norm, r.source, r.date];
		const row = db
			.query<Record<string, unknown>, string[]>(
				"SELECT * FROM reform_summaries WHERE norm_id = ? AND source_id = ? AND reform_date = ?",
			)
			.get(...key);
		check(
			`reform ${key.join(" ")}`,
			"reform_summaries",
			row,
			row && JSON.stringify([row.headline, row.summary]),
			JSON.stringify([r.was, r.was_summary]),
			JSON.stringify([r.headline, r.summary]),
			() =>
				db
					.query(
						`UPDATE reform_summaries SET headline = ?, summary = ?, reform_type = ?,
							model = ?, prompt_version = ?, generated_at = datetime('now')
						 WHERE norm_id = ? AND source_id = ? AND reform_date = ?
							AND headline = ? AND summary = ?`,
					)
					.run(
						r.headline,
						r.summary,
						r.type,
						MODEL,
						PROMPT_VERSION,
						...key,
						r.was,
						r.was_summary,
					).changes,
		);
	}

	for (const a of texts.articles) {
		const row = db
			.query<Record<string, unknown>, string[]>(
				"SELECT * FROM citizen_article_summaries WHERE norm_id = ? AND block_id = ?",
			)
			.get(a.norm, a.block);
		check(
			`article ${a.norm} ${a.block}`,
			"citizen_article_summaries",
			row,
			row?.summary,
			a.was,
			a.summary,
			() =>
				db
					.query(
						`UPDATE citizen_article_summaries SET summary = ?, model = ?,
							prompt_version = ?, generated_at = datetime('now')
						 WHERE norm_id = ? AND block_id = ? AND summary = ?`,
					)
					.run(a.summary, MODEL, PROMPT_VERSION, a.norm, a.block, a.was)
					.changes,
		);
	}

	for (const n of texts.norms) {
		const row = db
			.query<Record<string, unknown>, string[]>(
				"SELECT id, citizen_summary FROM norms WHERE id = ?",
			)
			.get(n.norm);
		check(
			`norm ${n.norm}`,
			"norms",
			row,
			row?.citizen_summary,
			n.was,
			n.summary,
			() =>
				db
					.query(
						"UPDATE norms SET citizen_summary = ? WHERE id = ? AND citizen_summary = ?",
					)
					.run(n.summary, n.norm, n.was).changes,
		);
	}

	if (opts.apply && problems.length === 0 && writes.length > 0) {
		opts.onBackup?.(backup);
		db.transaction(() => {
			for (const write of writes)
				if (write() < 1) throw new Error("a row changed meanwhile");
			for (const norm of new Set(
				[...texts.articles, ...texts.norms].map((t) => t.norm),
			))
				db.query(REINDEX).run(norm);
		}).immediate();
	}
	return { pending, done, problems };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const dbPath =
		args[0] && !args[0].startsWith("--") ? args[0] : "./data/leyabierta.db";
	const apply = args.includes("--apply");
	const backupPath = args.includes("--backup")
		? args[args.indexOf("--backup") + 1]
		: undefined;
	if (apply && (!backupPath || backupPath.startsWith("--"))) {
		console.error("--apply needs --backup FILE");
		process.exit(1);
	}
	if (apply && existsSync(backupPath!)) {
		console.error(`${backupPath} already exists: not overwriting a backup`);
		process.exit(1);
	}
	const texts: Texts = JSON.parse(
		readFileSync(
			join(import.meta.dir, "correct-rental-decree-texts.json"),
			"utf-8",
		),
	);
	const db = new Database(
		dbPath,
		apply ? { readwrite: true } : { readonly: true },
	);
	db.exec("PRAGMA busy_timeout = 15000");
	const { pending, done, problems } = correctRentalTexts(db, texts, {
		apply,
		onBackup: (rows) =>
			writeFileSync(backupPath!, JSON.stringify(rows, null, 2)),
	});
	for (const p of problems) console.error(`PROBLEM ${p}`);
	for (const p of pending)
		console.log(
			`${apply && !problems.length ? "changed" : "would change"} ${p}`,
		);
	console.log(
		`${pending.length} to change, ${done.length} already correct, ${problems.length} problems${apply ? "" : " (dry run)"}`,
	);
	db.close();
	if (problems.length) process.exit(1);
}
