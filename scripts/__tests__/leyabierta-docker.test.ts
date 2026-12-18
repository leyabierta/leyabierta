/**
 * ops/server/leyabierta-docker runs as root through sudo for an unprivileged
 * user, so everything it lets through is a potential way to root on the host.
 * The real script runs here with only the docker path swapped for a fake one.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE = join(import.meta.dir, "../../ops/server/leyabierta-docker");
let dir: string;
let script: string;

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "leyabierta-docker-"));
	const fake = join(dir, "docker");
	writeFileSync(fake, '#!/bin/bash\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
	script = join(dir, "leyabierta-docker");
	writeFileSync(
		script,
		readFileSync(SOURCE, "utf8").replaceAll("/usr/bin/docker", fake),
		{ mode: 0o755 },
	);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[]) {
	const proc = Bun.spawnSync(["bash", script, ...args]);
	return {
		code: proc.exitCode,
		argv: proc.stdout.toString().split("\n").slice(0, -1),
	};
}

const ALLOWED: [string[], string[]?][] = [
	[["exec", "code-api-1", "bun", "run", "ingest"]],
	[["exec", "-i", "code-api-1", "sh", "-c", "a b; c"]],
	[["exec", "-e", "LEYES_PUSH_TOKEN", "code-api-1", "git", "-C", "/data"]],
	[["exec", "-i", "code-umami-db-1", "psql", "-c", "select 1"]],
	// Anything after the container belongs to the command, not to docker.
	[["exec", "code-api-1", "ls", "--privileged"]],
	[
		["logs", "--since", "200s", "code-api-1"],
		["logs", "--since=200s", "code-api-1"],
	],
	[["restart", "code-api-1"]],
];
for (const [args, expected] of ALLOWED) {
	test(`allows: ${args.join(" ")}`, () => {
		expect(run(args)).toEqual({ code: 0, argv: expected ?? args });
	});
}

const DENIED: string[][] = [
	[],
	["run", "-v", "/:/host", "alpine"],
	["cp", "code-api-1:/data/x", "/etc/cron.d/x"],
	["compose", "up"],
	["--host", "tcp://x", "exec", "code-api-1", "sh"],
	["exec"],
	["exec", "other", "sh"],
	["exec", "--privileged", "code-api-1", "sh"],
	["exec", "-u", "root", "code-api-1", "sh"],
	["exec", "-u0", "code-api-1", "sh"],
	["exec", "-iu0", "code-api-1", "sh"],
	["exec", "-i", "-u0", "code-api-1", "sh"],
	["exec", "-i", "--privileged", "code-api-1", "sh"],
	["logs", "--since", "200s,", "code-api-1"],
	["exec", "--user=0", "code-api-1", "sh"],
	["exec", "--env-file", "/etc/shadow", "code-api-1", "env"],
	["exec", "-e", "LD_PRELOAD", "code-api-1", "sh"],
	["exec", "-e", "LEYES_PUSH_TOKEN=x", "code-api-1", "sh"],
	["exec", "-e"],
	["logs", "code-umami-1"],
	["logs", "--since"],
	["logs", "--since", "--details", "code-api-1"],
	["restart", "code-api-1", "other"],
	["restart", "-s", "KILL", "code-api-1"],
	["restart"],
];
for (const args of DENIED) {
	test(`denies: ${args.join(" ") || "(nothing)"}`, () => {
		expect(run(args)).toEqual({ code: 126, argv: [] });
	});
}
