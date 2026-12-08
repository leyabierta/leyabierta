/**
 * Informe del linter: JSON estable para máquinas y resumen para consola.
 *
 * El orden de `findings` es determinista (norma, bloque, tipo, posición) para
 * que dos ejecuciones sobre el mismo corpus produzcan el mismo fichero y se
 * puedan comparar con un diff.
 */

import type { FindingFamily, FindingKind, RefFinding } from "./lint.ts";

export interface RefReport {
	readonly generatedAt: string;
	readonly normsScanned: number;
	readonly normsWithFindings: number;
	readonly totalFindings: number;
	readonly byKind: Readonly<Record<FindingKind, number>>;
	readonly byFamily: Readonly<Record<FindingFamily, number>>;
	readonly findings: readonly RefFinding[];
}

const KINDS: readonly FindingKind[] = [
	"dangling",
	"duplicate",
	"target-derogated",
	"not-in-corpus",
];

const FAMILIES: readonly FindingFamily[] = [
	"reference",
	"numbering",
	"currency",
	"coverage",
];

export function buildReport(
	findings: readonly RefFinding[],
	normsScanned: number,
	now: Date = new Date(),
): RefReport {
	const sorted = [...findings].sort(
		(a, b) =>
			a.normId.localeCompare(b.normId) ||
			a.blockId.localeCompare(b.blockId) ||
			a.kind.localeCompare(b.kind) ||
			a.offset - b.offset ||
			a.target.localeCompare(b.target),
	);

	const byKind = Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<
		FindingKind,
		number
	>;
	const byFamily = Object.fromEntries(
		FAMILIES.map((family) => [family, 0]),
	) as Record<FindingFamily, number>;

	const norms = new Set<string>();
	for (const finding of sorted) {
		byKind[finding.kind]++;
		byFamily[finding.family]++;
		norms.add(finding.normId);
	}

	return {
		generatedAt: now.toISOString(),
		normsScanned,
		normsWithFindings: norms.size,
		totalFindings: sorted.length,
		byKind,
		byFamily,
		findings: sorted,
	};
}

export interface NormTally {
	readonly normId: string;
	readonly count: number;
}

/** Normas con más hallazgos, para la lista corta de la consola. */
export function topNorms(
	findings: readonly RefFinding[],
	limit = 10,
): NormTally[] {
	const counts = new Map<string, number>();
	for (const finding of findings) {
		counts.set(finding.normId, (counts.get(finding.normId) ?? 0) + 1);
	}
	return [...counts.entries()]
		.map(([normId, count]) => ({ normId, count }))
		.sort((a, b) => b.count - a.count || a.normId.localeCompare(b.normId))
		.slice(0, limit);
}

export function formatSummary(report: RefReport): string {
	const lines: string[] = [];
	lines.push("─── Linter de referencias ───");
	lines.push(`Normas analizadas:      ${report.normsScanned}`);
	lines.push(`Normas con hallazgos:   ${report.normsWithFindings}`);
	lines.push(`Hallazgos:              ${report.totalFindings}`);
	lines.push("");
	lines.push("Por tipo:");
	for (const kind of KINDS) {
		lines.push(`  ${kind.padEnd(20)} ${report.byKind[kind]}`);
	}
	lines.push("");
	lines.push("Por familia:");
	for (const family of FAMILIES) {
		lines.push(`  ${family.padEnd(20)} ${report.byFamily[family]}`);
	}

	const top = topNorms(report.findings, 10);
	if (top.length > 0) {
		lines.push("");
		lines.push("Normas con más hallazgos:");
		for (const { normId, count } of top) {
			lines.push(`  ${normId.padEnd(22)} ${count}`);
		}
	}

	return lines.join("\n");
}
