/**
 * Structural-linter findings.
 *
 * These are checks about the structure of a norm (does the cited article
 * exist? does a designation appear twice?), not judgements about its content.
 * The `basis` field says which: `structural` is complete, `mechanical`
 * depends on corpus metadata and may be incomplete.
 *
 * Data is written by `bun run refs --db`; the API only reads it.
 */

import { Elysia, t } from "elysia";
import type { DbService } from "../services/db.ts";

export const FINDING_KINDS = [
	"dangling",
	"duplicate",
	"target-derogated",
	"not-in-corpus",
] as const;

export const FINDING_FAMILIES = [
	"reference",
	"numbering",
	"currency",
	"coverage",
] as const;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_OFFSET = 100_000;

/** `undefined`/empty → fallback; not a plain integer → null (400). */
function parseIntParam(
	raw: string | undefined,
	fallback: number,
): number | null {
	const value = raw?.trim();
	if (!value) return fallback;
	if (!/^\d+$/.test(value)) return null;
	return Number(value);
}

export function findingRoutes(dbService: DbService) {
	return (
		new Elysia({ prefix: "/v1" })
			// GET /v1/laws/:id/findings — findings of one law, with their blocks
			.get(
				"/laws/:id/findings",
				({ params, set }) => {
					const law = dbService.getLaw(params.id);
					if (!law) {
						set.status = 404;
						return { error: "Law not found" };
					}

					const data = dbService.getFindings(params.id);
					set.headers["Cache-Control"] =
						"public, max-age=300, stale-while-revalidate=3600";
					return {
						norm_id: params.id,
						short_title: law.short_title,
						total: data.length,
						data,
					};
				},
				{
					params: t.Object({ id: t.String() }),
					detail: {
						summary: "Get structural findings for a law",
						description:
							"Returns the linter's structural findings for one law (dangling references, duplicated designations, derogated targets, norms outside the corpus), each with its block, citation and context. Findings are about structure, not about the meaning of the text.",
						tags: ["Hallazgos"],
					},
				},
			)

			// GET /v1/findings — cross-corpus index with filters
			.get(
				"/findings",
				({ query, set }) => {
					const kind = query.kind?.trim() || undefined;
					if (kind && !(FINDING_KINDS as readonly string[]).includes(kind)) {
						set.status = 400;
						return {
							error: `kind must be one of: ${FINDING_KINDS.join(", ")}`,
						};
					}
					const family = query.family?.trim() || undefined;
					if (
						family &&
						!(FINDING_FAMILIES as readonly string[]).includes(family)
					) {
						set.status = 400;
						return {
							error: `family must be one of: ${FINDING_FAMILIES.join(", ")}`,
						};
					}

					const parsedLimit = parseIntParam(query.limit, DEFAULT_LIMIT);
					const parsedOffset = parseIntParam(query.offset, 0);
					if (parsedLimit === null || parsedOffset === null) {
						set.status = 400;
						return { error: "limit and offset must be non-negative integers" };
					}
					const limit = Math.min(parsedLimit, MAX_LIMIT);
					const offset = Math.min(parsedOffset, MAX_OFFSET);

					const { data, total } = dbService.listFindings(
						{
							kind,
							family,
							jurisdiction: query.jurisdiction?.trim() || undefined,
						},
						limit,
						offset,
					);
					set.headers["Cache-Control"] =
						"public, max-age=300, stale-while-revalidate=3600";
					return { data, total, limit, offset };
				},
				{
					query: t.Object({
						kind: t.Optional(t.String()),
						family: t.Optional(t.String()),
						jurisdiction: t.Optional(t.String()),
						limit: t.Optional(t.String()),
						offset: t.Optional(t.String()),
					}),
					detail: {
						summary: "List structural findings across the corpus",
						description:
							"Paginated index of structural findings, filterable by kind, family and jurisdiction. Ordered by law, family, kind and position.",
						tags: ["Hallazgos"],
					},
				},
			)
	);
}
