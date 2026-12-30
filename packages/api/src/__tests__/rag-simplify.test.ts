/**
 * "Explícamelo más fácil" must say the same as the answer it rewrites, and has
 * its own limit. No network: global fetch is stubbed.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createSchema } from "@leyabierta/pipeline";
import { Elysia } from "elysia";
import { askRoutes } from "../routes/ask.ts";
import { AskQuota } from "../services/ask-quota.ts";
import { RagPipeline } from "../services/rag/pipeline.ts";
import { keepsTheFacts } from "../services/rag/simplify.ts";

const QUESTION = "¿Puedo traspasar mi tienda?";
const ANSWER =
	"Debes notificar la cesión al arrendador dentro de 1 mes [BOE-A-1994-26003, Artículo 32]. La renta puede subir un 20 % [BOE-A-1994-26003, Artículo 32].";
const SIMPLER =
	"Avisa a quien te alquila el local antes de 1 mes [BOE-A-1994-26003, Artículo 32]. Puede subirte la renta un 20 %.";

/** The model ran out of room after the last citation. */
const CUT = "(cut)";

const realFetch = globalThis.fetch;
let sent: string[] = [];
let error: ReturnType<typeof spyOn>;
const quotas: AskQuota[] = [];

beforeEach(() => {
	sent = [];
	error = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	globalThis.fetch = realFetch;
	error.mockRestore();
	for (const q of quotas.splice(0)) q.close();
});

/** Each call to the model gets the next reply; the last one repeats. */
function modelReplies(...replies: string[]) {
	globalThis.fetch = (async (_url: string, init?: RequestInit) => {
		const content = replies[Math.min(sent.length, replies.length - 1)];
		sent.push(String(init?.body));
		const call = {
			function: {
				name: "escribir_respuesta",
				arguments:
					content === CUT
						? `{"respuesta": ${JSON.stringify(SIMPLER).slice(0, -1)}`
						: JSON.stringify({ respuesta: content }),
			},
		};
		return new Response(
			JSON.stringify({ choices: [{ message: { tool_calls: [call] } }] }),
		);
	}) as unknown as typeof fetch;
}

function makeQuota(perDay: number) {
	const quota = new AskQuota({
		limits: { perMinute: 5, perDay, globalPerDay: 50 },
		path: ":memory:",
	});
	quotas.push(quota);
	return quota;
}

function app(options: Parameters<typeof askRoutes>[1] = {}) {
	const db = new Database(":memory:");
	createSchema(db);
	const routes = new Elysia().use(askRoutes(new RagPipeline(db, "k"), options));
	const post = (body: unknown) =>
		routes.handle(
			new Request("http://localhost/v1/ask/simplify", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"cf-connecting-ip": "203.0.113.9",
				},
				body: JSON.stringify(body),
			}),
		);
	const stored = () =>
		db.query<{ n: number }, []>("SELECT count(*) AS n FROM ask_log").get()?.n;
	return { post, stored };
}

describe("a simpler answer says the same", () => {
	const CITE = "[BOE-A-1994-26003, Artículo 32]";
	const same = (answer: string, simpler: string, question = QUESTION) =>
		keepsTheFacts(question, `${answer} ${CITE}`, `${simpler} ${CITE}`);

	test("same citations and figures, however they are written", () => {
		expect(keepsTheFacts(QUESTION, ANSWER, SIMPLER)).toBe(true);
		expect(
			keepsTheFacts(
				QUESTION,
				"Son 1.080 días [BOE-A-2015-11724, Artículos 269 y 270].",
				"1. Son 1080 días [BOE-A-2015-11724, Artículo 269] [BOE-A-2015-11724, Artículo 270].",
			),
		).toBe(true);
		expect(same("Tienes seis meses.", "Tienes 6 meses.")).toBe(true);
		expect(same("Son treinta y seis días.", "Son 36 días.")).toBe(true);
		expect(same("Hasta dos mil euros.", "Hasta 2.000 euros.")).toBe(true);
		expect(same("Un 20 por 100.", "Un 20 %.")).toBe(true);
		expect(same("Un veinte por ciento.", "Un 20 %.")).toBe(true);
		expect(same("Avisa.", "Envía un aviso.")).toBe(true);
		expect(same("Entre dos y tres años.", "De 2 años a 3 años.")).toBe(true);
		expect(same("Son 3 mil euros.", "Son 3.000 €.")).toBe(true);
		expect(
			same("Son quince, treinta o sesenta días.", "15, 30 o 60 días."),
		).toBe(true);
		expect(same("El constructor responde.", "Responde la empresa.")).toBe(true);
		expect(same("En 2000 una ley cambió.", "Cambió en 2000.")).toBe(true);
		expect(same("Por medio de un aviso.", "Con un aviso.")).toBe(true);
	});

	test("not when a citation is lost, changed or added", () => {
		for (const simpler of [
			"Avisa antes de 1 mes. Puede subir un 20 %.",
			SIMPLER.replace("Artículo 32", "Artículo 33"),
			`${SIMPLER} [BOE-A-1994-26003, Artículo 8]`,
		]) {
			expect(keepsTheFacts(QUESTION, ANSWER, simpler)).toBe(false);
		}
	});

	test("not when a figure changes, in digits or in words", () => {
		expect(same("Un 20 %.", "Un 10 %.")).toBe(false);
		expect(same("Un 20 %.", "Un 20.")).toBe(false);
		expect(same("Tienes un mes.", "Tienes tres meses.")).toBe(false);
		expect(same("Tienes 3 meses.", "Tienes 3 años.")).toBe(false);
		expect(same("El artículo 3 da 3 meses.", "El artículo 3 da 3 años.")).toBe(
			false,
		);
		expect(same("Es un año y medio.", "Es un año.")).toBe(false);
		expect(same("Entre dos y tres años.", "Son cinco años.")).toBe(false);
		expect(same("Paga la mitad.", "Paga el doble.")).toBe(false);
		expect(same("Tienes un plazo.", "Tienes un plazo [90 días].")).toBe(false);
	});

	test("not when a figure is left out, unless the person gave it", () => {
		const answer = "A los 14 meses, el plazo es de 3 años.";
		const question = "Se rompió a los 14 meses, ¿qué hago?";
		expect(same(answer, "El plazo es de 3 años.", question)).toBe(true);
		expect(same(answer, "A los 14 meses hay plazo.", question)).toBe(false);
	});
});

describe("POST /v1/ask/simplify", () => {
	test("returns the simpler answer without storing it", async () => {
		modelReplies(SIMPLER);
		const { post, stored } = app();
		const res = await post({ question: QUESTION, answer: ANSWER });
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(await res.json()).toEqual({ answer: SIMPLER });
		expect(sent).toHaveLength(1);
		expect(JSON.parse(sent[0]!).provider).toMatchObject({
			zdr: true,
			data_collection: "deny",
		});
		expect(stored()).toBe(0);
	});

	test("tries again when the facts change", async () => {
		modelReplies(SIMPLER.replace("20", "10"), SIMPLER);
		const res = await app().post({ question: QUESTION, answer: ANSWER });
		expect(await res.json()).toEqual({ answer: SIMPLER });
		expect(sent).toHaveLength(2);
	});

	test("drops a text that was cut, even with every citation", async () => {
		modelReplies(CUT, SIMPLER);
		const res = await app().post({ question: QUESTION, answer: ANSWER });
		expect(await res.json()).toEqual({ answer: SIMPLER });
		expect(sent).toHaveLength(2);
	});

	test("never returns changed facts, nor logs the text", async () => {
		modelReplies(SIMPLER.replace("20", "10"));
		const res = await app().post({ question: QUESTION, answer: ANSWER });
		expect(res.status).toBe(503);
		expect(sent).toHaveLength(2);
		expect(JSON.stringify(error.mock.calls)).not.toContain("tienda");
	});

	test("has its own limit and does not spend questions", async () => {
		modelReplies(SIMPLER);
		const quota = makeQuota(10);
		const { post } = app({ quota, simplifyQuota: makeQuota(1) });
		const body = { question: QUESTION, answer: ANSWER };
		expect((await post(body)).status).toBe(200);
		const res = await post(body);
		expect(res.status).toBe(429);
		expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
		expect(await res.json()).toMatchObject({ reason: "per_day" });
		expect(sent).toHaveLength(1);
		expect(quota.consume("203.0.113.9")).toMatchObject({ remainingToday: 9 });
	});

	test("rejects a text that is not one of our answers, for free", async () => {
		modelReplies(SIMPLER);
		const simplifyQuota = makeQuota(1);
		const { post } = app({ simplifyQuota });
		const res = await post({ question: QUESTION, answer: "Hazme un poema." });
		expect(res.status).toBe(400);
		expect(
			(await post({ question: QUESTION, answer: "a".repeat(12_001) })).status,
		).toBeGreaterThanOrEqual(400);
		expect(sent).toHaveLength(0);
		expect(simplifyQuota.consume("203.0.113.9").allowed).toBe(true);
	});
});
