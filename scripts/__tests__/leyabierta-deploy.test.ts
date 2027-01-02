/**
 * ops/server/leyabierta-deploy restarts the API container, and the daily update
 * and the 15-minute check run inside that container. The real script runs here
 * with a fake docker, against real flock locks.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../../ops/server/leyabierta-deploy");

const FAKE_DOCKER = `#!/bin/bash
case "$*" in
	*" pull "*) echo pull >> "$STATE/calls" ;;
	*" config "*) echo '{"services":{"api":{"image":"img"},"umami":{"image":"img"}}}' ;;
	"image inspect "*) cat "$STATE/wanted" ;;
	*".State.Health.Status"*) echo healthy ;;
	"inspect "*) cat "$STATE/running" ;;
	*" up -d "*) echo up >> "$STATE/calls"; cp "$STATE/wanted" "$STATE/running" ;;
	*) echo "unexpected: $*" >&2; exit 1 ;;
esac
`;

let dir: string;
let pipelineLock: string;
let deployLock: string;
const children: { kill(): void }[] = [];

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "leyabierta-deploy-"));
	pipelineLock = join(dir, "pipeline.lock");
	deployLock = join(dir, "deploy.lock");
	writeFileSync(pipelineLock, "");
	writeFileSync(join(dir, "docker"), FAKE_DOCKER, { mode: 0o755 });
	writeFileSync(join(dir, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
	writeFileSync(join(dir, "wanted"), "new\n");
	writeFileSync(join(dir, "running"), "old\n");
});
afterEach(() => {
	for (const child of children.splice(0)) child.kill();
	rmSync(dir, { recursive: true, force: true });
});

function deploy(service: string, env: Record<string, string> = {}) {
	const proc = Bun.spawn(["bash", SCRIPT, service], {
		env: {
			PATH: `${dir}:${process.env.PATH}`,
			STATE: dir,
			PIPELINE_LOCK: pipelineLock,
			DEPLOY_LOCK: deployLock,
			...env,
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	children.push(proc);
	return proc;
}

/** Holds a lock the way a running update does, until released. */
async function hold(lock: string) {
	const proc = Bun.spawn(
		["bash", "-c", 'exec 9<"$1"; flock 9; echo held; read -r', "bash", lock],
		{ stdin: "pipe", stdout: "pipe" },
	);
	children.push(proc);
	await proc.stdout.getReader().read();
	return {
		async release() {
			proc.stdin.end();
			await proc.exited;
		},
	};
}

const calls = () =>
	existsSync(join(dir, "calls"))
		? readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean)
		: [];

async function waitFor(condition: () => boolean) {
	for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(20);
}

test("a new API version waits for the running update, then restarts", async () => {
	const update = await hold(pipelineLock);
	const proc = deploy("api");
	await waitFor(() => calls().includes("pull"));
	await Bun.sleep(300);
	expect(calls()).not.toContain("up");
	expect(proc.exitCode).toBeNull();

	await update.release();
	expect(await proc.exited).toBe(0);
	expect(calls()).toContain("up");
});

test("the waiting deploy leaves deploy.lock free for the update's index rebuild", async () => {
	await hold(pipelineLock);
	deploy("api");
	await waitFor(() => calls().includes("pull"));
	await Bun.sleep(300);

	const rebuild = Bun.spawnSync(["flock", "-n", deployLock, "true"]);
	expect(rebuild.exitCode).toBe(0);
});

test("with no new image it does not touch the update lock", async () => {
	writeFileSync(join(dir, "running"), "new\n");
	await hold(pipelineLock);
	const proc = deploy("api");
	expect(await proc.exited).toBe(0);
	expect(calls()).not.toContain("up");
});

test("an update that never finishes does not block new versions for ever", async () => {
	await hold(pipelineLock);
	const proc = deploy("api", { PIPELINE_WAIT_SECONDS: "1" });
	expect(await proc.exited).toBe(0);
	expect(calls()).toContain("up");
	expect(await new Response(proc.stderr).text()).toContain("restarting anyway");
});

test("umami does not wait for the update", async () => {
	await hold(pipelineLock);
	const proc = deploy("umami");
	expect(await proc.exited).toBe(0);
	expect(calls()).toContain("up");
});

test("a missing update lock is not created by the deploy", async () => {
	// Root would own it, and the pipeline user could no longer open it.
	rmSync(pipelineLock);
	const proc = deploy("api");
	expect(await proc.exited).toBe(0);
	expect(calls()).toContain("up");
	expect(existsSync(pipelineLock)).toBe(false);
});
