import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSchema } from "@leyabierta/pipeline";
import { Elysia } from "elysia";
import { findingRoutes } from "../routes/findings.ts";
import { DbService } from "../services/db.ts";

function buildApp(dbService: DbService) {
	return new Elysia().use(findingRoutes(dbService));
}

let db: Database;
let app: ReturnType<typeof buildApp>;

function insertNorm(
	database: Database,
	id: string,
	jurisdiction: string,
	shortTitle: string,
) {
	database.run(
		`INSERT INTO norms (id, title, short_title, country, jurisdiction, rank, published_at, updated_at, status, department, source_url)
		 VALUES (?, ?, ?, 'es', ?, 'ley', '2024-01-01', NULL, 'vigente', 'Ministerio de Justicia', '')`,
		[id, `${shortTitle} de pruebas`, shortTitle, jurisdiction],
	);
}

function insertFinding(
	database: Database,
	normId: string,
	blockId: string,
	kind: string,
	family: string,
	target: string,
	offset = 0,
) {
	database.run(
		`INSERT INTO ref_findings (norm_id, block_id, family, kind, basis, citation, target, message, context, char_offset)
		 VALUES (?, ?, ?, ?, 'structural', ?, ?, ?, ?, ?)`,
		[
			normId,
			blockId,
			family,
			kind,
			`cita ${target}`,
			target,
			`Hallazgo ${target}`,
			`contexto ${target}`,
			offset,
		],
	);
}

function seedTestData(database: Database) {
	insertNorm(database, "BOE-A-2020-1", "es", "Ley 1/2020");
	insertNorm(database, "BOE-A-2020-2", "es-ct", "Ley 2/2020");

	database.run(
		`INSERT INTO blocks (norm_id, block_id, block_type, title, position, current_text)
		 VALUES ('BOE-A-2020-1', 'a5', 'precepto', 'Artículo 5', 3, 'Artículo 5. Se remite al artículo 9.')`,
	);

	insertFinding(database, "BOE-A-2020-1", "a5", "dangling", "reference", "a:9");
	insertFinding(
		database,
		"BOE-A-2020-1",
		"da",
		"not-in-corpus",
		"coverage",
		"Ley 42/1978",
		10,
	);
	insertFinding(
		database,
		"BOE-A-2020-2",
		"a3",
		"duplicate",
		"numbering",
		"a:3",
	);
}

beforeEach(() => {
	db = new Database(":memory:");
	createSchema(db);
	seedTestData(db);
	app = buildApp(new DbService(db));
});

afterEach(() => {
	db.close();
});

function request(path: string) {
	return app.handle(new Request(`http://localhost${path}`));
}

describe("GET /v1/laws/:id/findings", () => {
	test("returns the findings of one law with their block", async () => {
		const res = await request("/v1/laws/BOE-A-2020-1/findings");
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			norm_id: string;
			total: number;
			data: Array<{
				kind: string;
				block_title: string | null;
				position: number | null;
			}>;
		};
		expect(body.norm_id).toBe("BOE-A-2020-1");
		expect(body.total).toBe(2);
		expect(body.data.map((f) => f.kind)).toEqual(["not-in-corpus", "dangling"]);
		const dangling = body.data.find((f) => f.kind === "dangling");
		expect(dangling?.block_title).toBe("Artículo 5");
		expect(dangling?.position).toBe(3);
	});

	test("unknown law returns 404", async () => {
		const res = await request("/v1/laws/NOPE/findings");
		expect(res.status).toBe(404);
	});

	test("a law without findings returns an empty list", async () => {
		insertNorm(db, "BOE-A-2020-3", "es", "Ley 3/2020");
		const res = await request("/v1/laws/BOE-A-2020-3/findings");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { total: number; data: unknown[] };
		expect(body.total).toBe(0);
		expect(body.data).toEqual([]);
	});
});

describe("build manifest", () => {
	test("groups findings by norm and joins the block title", () => {
		const svc = new DbService(db);
		const findings = svc.getFindingsManifest();
		expect(Object.keys(findings)).toEqual(["BOE-A-2020-1", "BOE-A-2020-2"]);
		const dangling = findings["BOE-A-2020-1"]!.find(
			(f) => f.kind === "dangling",
		);
		expect(dangling?.block_title).toBe("Artículo 5");
		expect(svc.getBuildManifest().findings["BOE-A-2020-2"]).toHaveLength(1);
	});
});

describe("GET /v1/findings", () => {
	test("lists findings across the corpus with the norm title", async () => {
		const res = await request("/v1/findings");
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			total: number;
			data: Array<{ norm_id: string; short_title: string }>;
		};
		expect(body.total).toBe(3);
		expect(body.data.map((f) => f.norm_id)).toEqual([
			"BOE-A-2020-1",
			"BOE-A-2020-1",
			"BOE-A-2020-2",
		]);
		expect(body.data[0]?.short_title).toBe("Ley 1/2020");
	});

	test("filters by kind", async () => {
		const res = await request("/v1/findings?kind=dangling");
		const body = (await res.json()) as { total: number };
		expect(body.total).toBe(1);
	});

	test("filters by jurisdiction", async () => {
		const res = await request("/v1/findings?jurisdiction=es-ct");
		const body = (await res.json()) as { total: number };
		expect(body.total).toBe(1);
	});

	test("paginates", async () => {
		const res = await request("/v1/findings?limit=1&offset=1");
		const body = (await res.json()) as {
			total: number;
			limit: number;
			offset: number;
			data: unknown[];
		};
		expect(body.total).toBe(3);
		expect(body.limit).toBe(1);
		expect(body.offset).toBe(1);
		expect(body.data).toHaveLength(1);
	});

	test("rejects an unknown kind", async () => {
		const res = await request("/v1/findings?kind=bogus");
		expect(res.status).toBe(400);
	});

	test("rejects a non-numeric limit", async () => {
		const res = await request("/v1/findings?limit=abc");
		expect(res.status).toBe(400);
	});
});
