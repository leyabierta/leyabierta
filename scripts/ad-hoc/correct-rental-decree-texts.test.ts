import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createSchema, validateArticleSummary } from "@leyabierta/pipeline";
import { validateReformSummary } from "../../packages/api/src/scripts/reform-summary-validation.ts";
import texts from "./correct-rental-decree-texts.json";
import { correctRentalTexts } from "./correct-rental-decree-texts.ts";

function seeded(): Database {
	const db = new Database(":memory:");
	createSchema(db);
	db.exec("PRAGMA foreign_keys = OFF");
	for (const r of texts.reforms)
		db.run(
			"INSERT INTO reform_summaries (norm_id, source_id, reform_date, reform_type, headline, summary, importance) VALUES (?, ?, ?, 'modification', ?, ?, 'high')",
			[r.norm, r.source, r.date, r.was, r.was_summary],
		);
	for (const a of texts.articles)
		db.run(
			"INSERT INTO citizen_article_summaries (norm_id, block_id, summary) VALUES (?, ?, ?)",
			[a.norm, a.block, a.was],
		);
	for (const n of texts.norms)
		db.run(
			"INSERT INTO norms (id, title, short_title, country, rank, published_at, status, department, source_url, citizen_summary) VALUES (?, 't', 't', 'es', 'r', 'd', 's', 'd', 'u', ?)",
			[n.norm, n.was],
		);
	return db;
}
const total = texts.reforms.length + texts.articles.length + texts.norms.length;

describe("correct-rental-decree-texts", () => {
	test("the new texts pass the validation of the generated ones", () => {
		for (const r of texts.reforms) {
			const { result } = validateReformSummary({
				headline: r.headline,
				summary: r.summary,
				importance: "high",
				reform_type: r.type,
			});
			expect(result?.headline).toBe(r.headline);
			expect(result?.summary).toBe(r.summary);
		}
		for (const a of texts.articles)
			expect(
				validateArticleSummary(a.summary, ["uno", "dos", "tres"]),
			).toMatchObject({ ok: true, summary: a.summary });
	});

	test("dry run writes nothing; apply backs up, writes once and is idempotent", () => {
		const db = seeded();
		expect(
			correctRentalTexts(db, texts, { apply: false }).pending,
		).toHaveLength(total);
		expect(
			db.query("SELECT 1 FROM reform_summaries WHERE model != ''").all(),
		).toHaveLength(0);

		let saved: unknown[] = [];
		const run = correctRentalTexts(db, texts, {
			apply: true,
			onBackup: (rows) => {
				saved = rows;
			},
		});
		expect(run.problems).toEqual([]);
		expect(saved).toHaveLength(total);
		const again = correctRentalTexts(db, texts, { apply: true });
		expect(again.pending).toEqual([]);
		expect(again.done).toHaveLength(total);
	});

	test.each([
		"UPDATE citizen_article_summaries SET summary = 'otro' WHERE block_id = 'a11'",
		// Same headline, different summary: somebody edited it meanwhile.
		"UPDATE reform_summaries SET summary = 'otro' WHERE norm_id = 'BOE-A-2026-20822' AND source_id = 'BOE-A-2026-23754'",
	])("an unexpected text stops everything: %s", (edit) => {
		const db = seeded();
		db.run(edit);
		const run = correctRentalTexts(db, texts, { apply: true });
		expect(run.problems).toHaveLength(1);
		expect(
			db.query("SELECT 1 FROM reform_summaries WHERE model != ''").all(),
		).toHaveLength(0);
	});
});
