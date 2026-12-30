/**
 * A retrieved article must reach the model: an oversized one must not cut the
 * ones after it, and codes filed as decrees must rank as laws.
 */

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { isModifierNorm } from "../services/rag/analyzer.ts";
import {
	applyLegalHierarchyBoost,
	computeBoosts,
	getArticleData,
} from "../services/rag/retrieval.ts";
import {
	buildStructuredEvidence,
	MAX_EVIDENCE_TOKENS,
} from "../services/rag/synthesis.ts";
import {
	buildTemporalEvidence,
	type TemporalContext,
} from "../services/rag/temporal.ts";

const EXCERPT = "[EXTRACTO:";
const tokens = (s: string) => Math.ceil(s.length / 4);

/** Numbered paragraphs, 55 characters each. */
const longText = (chars: number) =>
	Array.from(
		{ length: Math.ceil(chars / 55) },
		(_, i) =>
			`Párrafo ${String(i).padStart(5, "0")} con el contenido del artículo legal.`,
	).join("\n");

function article(normId: string, blockTitle: string, text: string) {
	return {
		normId,
		normTitle: `Ley ${normId}`,
		rank: "ley",
		sourceUrl: "https://www.boe.es/eli/es/l/2000/01/01/1",
		publishedAt: "2000-01-01",
		updatedAt: "2000-01-01",
		status: "vigente",
		blockTitle,
		text,
	};
}

function context(
	blockTitle: string,
	text: string,
	changeSummary = "",
): TemporalContext {
	return {
		normId: "BOE-A-2000-1",
		blockId: "a1",
		blockTitle,
		currentText: text,
		versions: [],
		hasChanges: changeSummary !== "",
		changeSummary,
	};
}

describe("buildStructuredEvidence with an oversized article", () => {
	const huge = article("BOE-A-2000-1", "Artículo 1", longText(54_886));
	const small = [2, 3, 4, 5].map((n) =>
		article(`BOE-A-2000-${n}`, `Artículo ${n}`, `Texto breve número ${n}.`),
	);

	test("keeps every later article and adds a marked excerpt", () => {
		const evidence = buildStructuredEvidence([huge, ...small]);

		for (const a of small) expect(evidence).toContain(a.text);
		expect(evidence).toContain("[BOE-A-2000-1, Artículo 1]");
		expect(evidence).toContain(EXCERPT);
		expect(evidence).toContain("Párrafo 00000");
		expect(evidence).not.toContain("Párrafo 00900");
		expect(evidence).toContain("fin del extracto");
		expect(evidence.startsWith(">>> ARTÍCULO PRINCIPAL")).toBe(true);
		expect(tokens(evidence)).toBeLessThanOrEqual(MAX_EVIDENCE_TOKENS);
	});

	test("the excerpt takes at most a quarter of the budget and ends on a paragraph", () => {
		const evidence = buildStructuredEvidence([huge]);

		expect(tokens(evidence)).toBeLessThanOrEqual(MAX_EVIDENCE_TOKENS / 4);
		expect(evidence).toContain("artículo legal.\n[…]");
	});

	test("several oversized articles stay within the budget", () => {
		const evidence = buildStructuredEvidence(
			[1, 2, 3, 4, 5, 6].map((n) =>
				article(`BOE-A-2000-${n}`, `Artículo ${n}`, longText(40_000)),
			),
		);

		expect(tokens(evidence)).toBeLessThanOrEqual(MAX_EVIDENCE_TOKENS);
		expect(evidence).toContain("[BOE-A-2000-4, Artículo 4]");
	});

	test("an article that only misses the remaining space is skipped, not the rest", () => {
		const evidence = buildStructuredEvidence([
			article("BOE-A-2000-1", "Artículo 1", longText(20_000)),
			article("BOE-A-2000-2", "Artículo 2", longText(20_000)),
			article("BOE-A-2000-3", "Artículo 3", "Texto breve."),
		]);

		expect(evidence).not.toContain("[BOE-A-2000-2, Artículo 2]");
		expect(evidence).toContain("Texto breve.");
		expect(evidence).not.toContain(EXCERPT);
	});

	test("articles that fit keep their exact text", () => {
		const evidence = buildStructuredEvidence([small[0]!]);

		expect(evidence).toBe(
			">>> ARTÍCULO PRINCIPAL — Fuente de mayor relevancia <<<\n" +
				"[BOE-A-2000-2, Artículo 2] (Ley estatal: Ley BOE-A-2000-2)\n" +
				"[TEXTO CONSOLIDADO | Publicada: 2000-01-01]\n" +
				"Texto breve número 2.\n\n",
		);
	});
});

describe("buildTemporalEvidence with an oversized article", () => {
	test("keeps later articles and excerpts the current text, with its history", () => {
		const evidence = buildTemporalEvidence(
			[
				context("Artículo 1", longText(54_886), "[HISTORIAL: modificado]\n\n"),
				context("Artículo 2", "Texto breve."),
			],
			MAX_EVIDENCE_TOKENS,
		);

		expect(evidence).toContain("[HISTORIAL: modificado]");
		expect(evidence).toContain(`TEXTO VIGENTE:\n${EXCERPT}`);
		expect(evidence).toContain("[BOE-A-2000-1, Artículo 2]\nTexto breve.\n\n");
		expect(tokens(evidence)).toBeLessThanOrEqual(MAX_EVIDENCE_TOKENS);
	});
});

describe("codes filed as decrees", () => {
	const CC = "BOE-A-1889-4763";
	const LAU = "BOE-A-1994-26003";
	const RD = "BOE-A-2000-9999";

	function seed(): Database {
		const db = new Database(":memory:");
		db.run(
			"CREATE TABLE norms (id TEXT PRIMARY KEY, title TEXT, rank TEXT, source_url TEXT, published_at TEXT, updated_at TEXT, status TEXT)",
		);
		db.run(
			"CREATE TABLE blocks (norm_id TEXT, block_id TEXT, block_type TEXT, title TEXT, current_text TEXT)",
		);
		db.run(
			"CREATE TABLE citizen_article_summaries (norm_id TEXT, block_id TEXT, summary TEXT)",
		);
		db.run(
			"CREATE TABLE referencias (norm_id TEXT, direction TEXT, relation TEXT, target_id TEXT)",
		);
		for (const [id, rank, published, title] of [
			[
				CC,
				"real_decreto",
				"1889-07-25",
				"Real Decreto por el que se publica el Código Civil",
			],
			[LAU, "ley", "1994-11-25", "Ley 29/1994, de Arrendamientos Urbanos"],
			[
				RD,
				"real_decreto",
				"1889-07-25",
				"Real Decreto por el que se aprueba un reglamento",
			],
		] as const) {
			db.run("INSERT INTO norms VALUES (?, ?, ?, '', ?, ?, 'vigente')", [
				id,
				title,
				rank,
				published,
				published,
			]);
			db.run(
				"INSERT INTO blocks VALUES (?, 'a1', 'precepto', 'Artículo 1', 'Texto.')",
				[id],
			);
		}
		return db;
	}

	test("hydrate and boost as laws; real decrees do not", () => {
		const db = seed();
		const hydrated = getArticleData(
			db,
			[CC, RD].map((normId) => ({ normId, blockId: "a1", score: 1 })),
		);
		expect(hydrated.find((a) => a.normId === CC)?.rank).toBe("ley");
		expect(hydrated.find((a) => a.normId === RD)?.rank).toBe("real_decreto");

		const { normBoostMap } = computeBoosts(db, [CC, LAU, RD], new Set(), null);
		expect(normBoostMap.get(CC)).toBe(normBoostMap.get(LAU)!);
		expect(normBoostMap.get(RD)!).toBeLessThan(0.1);
	});

	test("are rescued by the hierarchy boost", () => {
		const db = seed();
		const [cc, rd] = [CC, RD].map(
			(normId) => getArticleData(db, [{ normId, blockId: "a1", score: 1 }])[0]!,
		);

		expect(applyLegalHierarchyBoost([rd!], [rd!, cc!])).toEqual([cc!]);
	});
});

describe("isModifierNorm", () => {
	test("a law that names its subject first is not a modifier", () => {
		expect(
			isModifierNorm(
				"Real Decreto-ley 19/2018, de 23 de noviembre, de servicios de pago y otras medidas urgentes en materia financiera",
			),
		).toBe(false);
	});

	test("omnibus titles stay modifiers", () => {
		for (const title of [
			"Real Decreto-ley 7/2019, de 1 de marzo, de medidas urgentes en materia de vivienda y alquiler",
			"Real Decreto-ley 3/2016, por el que se adoptan medidas en el ámbito tributario y otras medidas urgentes en materia social",
			"Ley 31/2022, de Presupuestos Generales del Estado y otras medidas urgentes",
			"Real Decreto-ley 1/2020, por el que se modifica la Ley de Tráfico y otras medidas urgentes",
		]) {
			expect(isModifierNorm(title)).toBe(true);
		}
	});
});
