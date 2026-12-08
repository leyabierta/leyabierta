/**
 * CLI del linter estructural de referencias.
 *
 * Usage:
 *   bun run refs                                  # corpus entero, solo vigentes
 *   bun run refs --limit 200                      # muestra determinista
 *   bun run refs --norm BOE-A-2015-10566          # una norma
 *   bun run refs --status all --jurisdiction es   # todo el corpus estatal
 *   bun run refs --json --out findings.json       # informe JSON
 *   bun run refs --db                             # además, a data/leyabierta.db
 *
 * Opciones:
 *   --json               escribir el informe JSON en stdout
 *   --out <file>         escribir el informe JSON en un fichero
 *   --db [path]          volcar hallazgos a SQLite (por defecto data/leyabierta.db)
 *   --no-db              no tocar SQLite (por defecto)
 *   --norm <ids>         una o varias normas, separadas por comas
 *   --limit <n>          analizar como máximo n normas
 *   --jurisdiction <c>   filtrar por país/jurisdicción de la norma analizada
 *   --status <s>         vigente | derogada | all (por defecto vigente)
 *   --json-dir <dir>     directorio del corpus (por defecto ./data/json)
 *   --verbose            mostrar ejemplos de hallazgos
 *   --quiet              no imprimir el resumen
 */

import { Database } from "bun:sqlite";
import { createSchema } from "./db/schema.ts";
import {
	buildIndexFromCache,
	buildReport,
	forEachCachedNorm,
	formatSummary,
	type LintableNorm,
	lintNorm,
	listCachedNormFiles,
	type RefFinding,
	type RefReport,
} from "./refs/index.ts";

interface Options {
	jsonDir: string;
	dbPath: string | null;
	out: string | null;
	json: boolean;
	limit: number | null;
	norms: string[];
	jurisdiction: string | null;
	status: "vigente" | "derogada" | "all";
	verbose: boolean;
	quiet: boolean;
}

const HELP = `Reference linter for the cached corpus.

Usage: bun run refs [options]

Options:
  --json               Write the JSON report to stdout
  --out <file>         Write the JSON report to a file
  --db [path]          Write findings to SQLite (default ./data/leyabierta.db)
  --no-db              Do not touch SQLite (default)
  --norm <ids>         Lint specific norm(s), comma-separated
  --limit <n>          Analyze at most n norms
  --jurisdiction <c>   Filter by the analyzed norm's country/jurisdiction
  --status <s>         vigente | derogada | all (default: vigente)
  --json-dir <dir>     Corpus directory (default ./data/json)
  --verbose            Print sample findings
  --quiet              Do not print the summary
  -h, --help           Show this help`;

function fail(message: string): never {
	console.error(`refs: ${message}`);
	console.error("Run `bun run refs --help` for usage.");
	process.exit(1);
}

function parseArgs(argv: readonly string[]): Options {
	const options: Options = {
		jsonDir: "./data/json",
		dbPath: null,
		out: null,
		json: false,
		limit: null,
		norms: [],
		jurisdiction: null,
		status: "vigente",
		verbose: false,
		quiet: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		const value = (): string => {
			const next = argv[i + 1];
			if (next === undefined) fail(`${arg} requires a value`);
			i++;
			return next;
		};

		switch (arg) {
			case "--json":
				options.json = true;
				break;
			case "--out":
				options.out = value();
				break;
			case "--db": {
				const next = argv[i + 1];
				if (next !== undefined && !next.startsWith("--")) {
					options.dbPath = next;
					i++;
				} else {
					options.dbPath = "./data/leyabierta.db";
				}
				break;
			}
			case "--no-db":
				options.dbPath = null;
				break;
			case "--norm":
				options.norms.push(
					...value()
						.split(",")
						.map((id) => id.trim())
						.filter(Boolean),
				);
				break;
			case "--limit": {
				const parsed = Number(value());
				if (!Number.isInteger(parsed) || parsed <= 0) {
					fail("--limit must be a positive integer");
				}
				options.limit = parsed;
				break;
			}
			case "--jurisdiction":
				options.jurisdiction = value();
				break;
			case "--status": {
				const status = value();
				if (status !== "vigente" && status !== "derogada" && status !== "all") {
					fail("--status must be vigente, derogada or all");
				}
				options.status = status;
				break;
			}
			case "--json-dir":
				options.jsonDir = value();
				break;
			case "--verbose":
				options.verbose = true;
				break;
			case "--quiet":
				options.quiet = true;
				break;
			case "-h":
			case "--help":
				console.log(HELP);
				process.exit(0);
				break;
			default:
				fail(`unknown option: ${arg}`);
		}
	}

	return options;
}

function normIdFromFile(file: string): string {
	const name = file.split("/").pop() ?? file;
	return name.endsWith(".json") ? name.slice(0, -".json".length) : name;
}

function selectFiles(files: readonly string[], options: Options): string[] {
	if (options.norms.length === 0) return [...files];

	const wanted = new Set(options.norms);
	const selected = files.filter((file) => wanted.has(normIdFromFile(file)));
	const missing = options.norms.filter(
		(id) => !selected.some((file) => normIdFromFile(file) === id),
	);
	if (missing.length > 0) {
		fail(`norm not found in ${options.jsonDir}: ${missing.join(", ")}`);
	}
	return selected;
}

function shouldLint(norm: LintableNorm, options: Options): boolean {
	if (options.status !== "all" && norm.status !== options.status) return false;
	if (options.jurisdiction && norm.jurisdiction !== options.jurisdiction) {
		return false;
	}
	return true;
}

function writeFindings(
	dbPath: string,
	scannedNormIds: readonly string[],
	findings: readonly RefFinding[],
): void {
	const db = new Database(dbPath, { create: true });
	try {
		createSchema(db);

		const del = db.prepare("DELETE FROM ref_findings WHERE norm_id = ?");
		const ins = db.prepare(`
			INSERT OR REPLACE INTO ref_findings
				(norm_id, block_id, family, kind, basis, citation, target, message, context, char_offset)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`);

		db.transaction(() => {
			for (const normId of scannedNormIds) del.run(normId);
			for (const finding of findings) {
				ins.run(
					finding.normId,
					finding.blockId,
					finding.family,
					finding.kind,
					finding.basis,
					finding.citation,
					finding.target,
					finding.message,
					finding.context,
					finding.offset,
				);
			}
		})();
	} finally {
		db.close();
	}
}

function printSamples(report: RefReport, limit = 20): void {
	for (const finding of report.findings.slice(0, limit)) {
		console.log(
			`\n[${finding.kind}] ${finding.normId} ${finding.blockId} @${finding.offset}`,
		);
		console.log(`  ${finding.message}`);
		console.log(`  …${finding.context}…`);
	}
}

async function main(): Promise<void> {
	const options = parseArgs(process.argv.slice(2));

	const allFiles = await listCachedNormFiles(options.jsonDir);
	if (allFiles.length === 0) fail(`no JSON files in ${options.jsonDir}`);

	const selectedFiles = selectFiles(allFiles, options);

	console.error(`Indexing ${allFiles.length} norms…`);
	const index = await buildIndexFromCache(options.jsonDir, { files: allFiles });

	const scanned: string[] = [];
	const findings: RefFinding[] = [];

	await forEachCachedNorm(selectedFiles, ({ norm }) => {
		if (options.limit !== null && scanned.length >= options.limit) return false;
		if (!shouldLint(norm, options)) return true;
		scanned.push(norm.id);
		findings.push(...lintNorm(norm, { index }));
		return true;
	});

	const report = buildReport(findings, scanned.length);

	if (options.dbPath) {
		writeFindings(options.dbPath, scanned, findings);
	}

	if (options.out) {
		await Bun.write(options.out, `${JSON.stringify(report, null, 2)}\n`);
	}

	if (options.json) {
		console.log(JSON.stringify(report, null, 2));
	} else if (!options.quiet) {
		console.log(formatSummary(report));
		if (options.verbose) printSamples(report);
	}
}

main().catch((error) => {
	console.error("refs: fatal error:", error);
	process.exit(1);
});
