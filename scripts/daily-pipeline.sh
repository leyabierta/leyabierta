#!/bin/bash
# Unified daily pipeline — all steps sequential, fail-fast.
# Replaces the old split cron jobs (update-db.sh, generate-ai.sh, send-notifications.sh).
#
# Usage: /opt/leyabierta/scripts/daily-pipeline.sh [--watch]
# Cron:  30 8 * * *    /opt/leyabierta/scripts/daily-pipeline.sh
#        */15 * * * *  /opt/leyabierta/scripts/daily-pipeline.sh --watch
#
# Two modes share this file, the lockfile and the steps:
#   (no args)  nightly full run — every step below, logs to daily-pipeline.log,
#              sends the BetterStack heartbeat.
#   --watch    fast pass, every 15 min around the clock. BOE consolidates texts
#              during working-day mornings, long after the 08:30 nightly run, so
#              this asks `boe-watch check` (one cheap BOE request) whether
#              anything changed and, only if so, runs the incremental subset
#              (bootstrap, ingest, ingest-analisis --ids, AI, OG, WAL) and
#              pushes leyes so the web deploy ships it within minutes. Quiet
#              when nothing changed (no log line at all); logs to fast-pass.log.
#              See the "Watch mode" block after the ERR trap.
#
# Logging — under cron this script takes ownership of $LOG with a single
# `exec >> "$LOG" 2>&1` and log() is a plain echo. Before, log() piped through
# `tee -a "$LOG"`: it wrote the line to the file AND to stdout, which
# /etc/cron.d/leyabierta independently appends to the same file
# (`... >> /opt/leyabierta/logs/daily-pipeline.log 2>&1`, see
# docs/infrastructure.md) — so every log() line landed twice. Both handles are
# O_APPEND, so leaving the cron redirect in place is harmless; removing it is
# optional cleanup, not required. The redirect is skipped when stdout is a TTY
# so an operator running this by hand over SSH still sees output instead of a
# silent terminal.

# Paths default to production and are env-overridable so the script can run in
# a sandbox (scripts/__tests__/daily-pipeline-watch.test.ts).
WATCH=0
if [ "${1:-}" = "--watch" ]; then
  WATCH=1
fi

SCRIPT_PATH="$(readlink -f "$0")"
REPO_DIR=${REPO_DIR:-/opt/leyabierta/code}
SCRIPT_IN_REPO="$REPO_DIR/scripts/daily-pipeline.sh"
if [ "$WATCH" -eq 1 ]; then
  LOG=${LOG:-/opt/leyabierta/logs/fast-pass.log}
else
  LOG=${LOG:-/opt/leyabierta/logs/daily-pipeline.log}
fi
CONTAINER=${CONTAINER:-code-api-1}
ENV_FILE=${ENV_FILE:-/opt/leyabierta/code/.env.prod}
# Consecutive failed `boe-watch check` runs tolerated before alerting (4 x 15 min
# = 1 h), and the counter file that survives between runs.
WATCH_FAIL_ALERT_AT=${WATCH_FAIL_ALERT_AT:-4}
WATCH_FAILURES_FILE=${WATCH_FAILURES_FILE:-$(dirname "$LOG")/.watch-failures}
# Pause before the single push retry (Step 9.6 and the watch push).
PUSH_RETRY_SLEEP=${PUSH_RETRY_SLEEP:-20}
LEYES_DIR_CONTAINER=/data/leyes
DIVERGENCE_CEILING=200  # abort push if local is ahead by more than this; alert + investigate
# How old the deployed commit (refs/tags/prod) may get before we alert.
# Measured in DAYS, deliberately not in "commits behind origin/main": main
# takes web/SEO/API commits every day that never touch this script, so a commit
# count would alert every week and train everyone to ignore it.
STALE_DEPLOY_MAX_AGE_DAYS=${STALE_DEPLOY_MAX_AGE_DAYS:-14}
# Hard wall-clock cap on the network git calls made before the lock is taken.
GIT_NET_TIMEOUT=${GIT_NET_TIMEOUT:-120}

# Ensure the log directory exists BEFORE any code that might log (the
# `exec` below and the lock guard being the first such cases on a fresh server).
mkdir -p "$(dirname "$LOG")"

# ── Rotate the log if it has grown past the cap ─────────────────────────────
# Done here rather than via /etc/logrotate.d because that needs root on the
# server and lives outside this repo — this is one moving part instead of two,
# and it ships with the script. Rotation happens BEFORE the exec below so the
# run always appends to a freshly rotated file. One generation is plenty: the
# interesting history is in this log's own output, not in months of archive.
# The watch log has its own, smaller cap: 96 runs a day, mostly silent.
if [ "$WATCH" -eq 1 ]; then
  LOG_MAX_BYTES=${FAST_LOG_MAX_BYTES:-10485760}  # 10 MB
else
  LOG_MAX_BYTES=${LOG_MAX_BYTES:-52428800}  # 50 MB
fi
if [ -f "$LOG" ]; then
  log_size=$(stat -c%s "$LOG" 2>/dev/null || echo 0)
  if [ "$log_size" -gt "$LOG_MAX_BYTES" ]; then
    mv -f "$LOG" "$LOG.1" 2>/dev/null || true
  fi
fi

# Own the log file for the rest of the run — see the header comment above.
if [ ! -t 1 ]; then
  exec >> "$LOG" 2>&1
fi

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $1"; }

# scrub TEXT — mask embedded credentials and cap length before git output is
# shipped to a webhook. A git remote can legitimately carry a token in its URL
# (the same pattern this script uses for the leyes remote below) and git prints
# the remote URL on auth failures, so raw stderr must never be forwarded.
scrub() {
  local s
  s=$(printf '%s' "$1" | tr '\n' ' ' | sed -E 's#(https?://)[^/@[:space:]]+@#\1***@#g' 2>/dev/null) || s="$1"
  printf '%s' "${s:0:400}"
}

# git_net ARGS... — git with a hard timeout, for anything that touches network.
git_net() {
  if command -v timeout >/dev/null 2>&1; then
    timeout "$GIT_NET_TIMEOUT" git "$@"
  else
    git "$@"
  fi
}

# build_alert_json TITLE BODY — emits a valid JSON object on stdout.
# Prefers python3 (always present on Ubuntu/Debian VPS) for correct escaping
# of quotes, backslashes, control chars, and unicode. Falls back to jq, then
# to a manual best-effort escape if neither is installed.
build_alert_json() {
  local title="$1" body="$2"
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys; print(json.dumps({"title":sys.argv[1],"body":sys.argv[2],"host":"KonarServer"}))' \
      "$title" "$body"
  elif command -v jq >/dev/null 2>&1; then
    jq -nc --arg t "$title" --arg b "$body" '{title:$t, body:$b, host:"KonarServer"}'
  else
    local et=${title//\\/\\\\}; et=${et//\"/\\\"}
    local eb=${body//\\/\\\\}; eb=${eb//\"/\\\"}
    printf '{"title":"%s","body":"%s","host":"KonarServer"}' "$et" "$eb"
  fi
}

# record_health FILE TEXT — leave a one-line note in the container's /data for
# GET /v1/status to report. .github/workflows/ai-health.yml reads it and makes
# GitHub email, so this needs no secret. Public: never pass error output.
# Time-limited: send_alert calls it first, so a hung Docker must not block it.
record_health() {
  local limit=()
  if command -v timeout >/dev/null 2>&1; then limit=(timeout 20); fi
  printf '%s\n' "$2" | ${limit[@]+"${limit[@]}"} docker exec -i "$CONTAINER" \
    sh -c 'cat > "/data/$1.tmp" && mv "/data/$1.tmp" "/data/$1"' sh "$1" \
    >/dev/null 2>&1 || log "  ⚠ could not write /data/$1 (non-fatal)"
  return 0
}

# send_alert TITLE BODY — note the title for /v1/status (record_health) and POST
# a JSON alert to ALERT_WEBHOOK_URL (non-fatal). TITLE is public.
# Defined before the self-update guard (and before ENV_FILE is parsed further
# down) so a failed self-update can alert just as loudly as a failed step.
# Uses ALERT_WEBHOOK_URL when already exported, otherwise reads it straight out
# of ENV_FILE. Falls back silently if neither yields a URL or curl fails.
send_alert() {
  local title="$1" body="$2"
  record_health pipeline-last-alert "$(date -u +%Y-%m-%dT%H:%M:%SZ) $title"
  local webhook="${ALERT_WEBHOOK_URL:-}"
  if [ -z "$webhook" ] && [ -r "$ENV_FILE" ]; then
    webhook=$(grep -E '^ALERT_WEBHOOK_URL=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)
  fi
  if [ -n "$webhook" ]; then
    local json
    json=$(build_alert_json "$title" "$body")
    curl -fsS --max-time 10 -X POST "$webhook" \
      -H "Content-Type: application/json" \
      -d "$json" \
      >/dev/null 2>&1 || true
  fi
  return 0  # no webhook configured is not an error (ERR trap)
}

# ── Self-update: pull latest version from the prod tag before doing anything ──
# Runs BEFORE set -euo pipefail and BEFORE the lockfile so that even a stale
# on-disk copy of this script can bootstrap itself to the current version.
# LEYABIERTA_SELF_UPDATED=1 breaks the re-exec loop (set by child after update).
#
# Both branches used to swallow stderr (`2>/dev/null`, `>/dev/null 2>&1`) with
# no else-branch, so a broken fetch or reset silently left whatever copy was on
# disk running forever. Every failure is now logged and alerted.
#
# Serialized by its own short lock: at 08:30 the nightly line and the */15
# watch line start in the same second, and two concurrent fetch/reset runs on
# the same repo make one of them fail (2026-10-01: the loser fell back to a
# stale on-disk copy that ignored --watch and ran a full old pipeline). This is
# not the pipeline lock: that one is held for the whole run, this one only
# while git runs. fd 8 is closed before re-exec so the child does not hold it.
SELF_UPDATE_LOCK=${SELF_UPDATE_LOCK:-/var/lock/leyabierta-self-update.lock}
if [ -z "${LEYABIERTA_SELF_UPDATED:-}" ] && [ -d "$REPO_DIR/.git" ]; then
  self_update_ok=0
  exec 8>"$SELF_UPDATE_LOCK"
  if ! flock -w 120 8; then
    log "  ⚠ self-update: $SELF_UPDATE_LOCK busy for 120 s — trying anyway"
  fi
  # Fetch the prod tag with explicit refspec so a force-updated remote tag
  # always overrides the local one. `git fetch --tags` (without --force) is
  # NOT enough — it silently keeps an existing local tag pointing to an old
  # commit, so self-update would never advance.
  su_err=$(git_net -C "$REPO_DIR" fetch --quiet origin "+refs/tags/prod:refs/tags/prod" 2>&1) && su_status=0 || su_status=$?
  if [ "$su_status" -ne 0 ]; then
    log "  ✗ self-update: fetch refs/tags/prod failed (exit $su_status): $(scrub "$su_err")"
    send_alert "leyabierta self-update failed" "git fetch refs/tags/prod failed (exit $su_status): $(scrub "$su_err")"
  else
    su_err=$(git -C "$REPO_DIR" reset --hard refs/tags/prod 2>&1) && su_status=0 || su_status=$?
    if [ "$su_status" -ne 0 ]; then
      log "  ✗ self-update: reset --hard refs/tags/prod failed (exit $su_status): $(scrub "$su_err")"
      send_alert "leyabierta self-update failed" "git reset --hard refs/tags/prod failed (exit $su_status): $(scrub "$su_err")"
    else
      self_update_ok=1
      if [ -f "$SCRIPT_IN_REPO" ] && ! cmp -s "$SCRIPT_PATH" "$SCRIPT_IN_REPO"; then
        log "  → self-update: newer daily-pipeline.sh at refs/tags/prod — re-exec'ing"
        export LEYABIERTA_SELF_UPDATED=1
        exec 8>&-
        exec "$SCRIPT_IN_REPO" "$@"
      fi
    fi
  fi
  exec 8>&-
  if [ "$self_update_ok" -ne 1 ]; then
    log "  ⚠ self-update: continuing with the on-disk copy at $SCRIPT_PATH — version may be stale"
  fi
fi

# ── Single-instance lock ────────────────────────────────────────────────────
# Prevents concurrent runs from racing on the leyes git working tree
# (root cause of duplicate commits seen in production before 2026-04-27).
#
# The watch pass never waits: if anything else holds the lock it logs one short
# line and exits 0 (the next pass is 15 min away). The nightly run is the
# opposite — it WAITS up to 30 min, so a watch pass that happens to be running
# at 08:30 delays the nightly run instead of cancelling it for the whole day.
LOCKFILE=${LOCKFILE:-/var/lock/leyabierta-pipeline.lock}
exec 9>"$LOCKFILE"
if [ "$WATCH" -eq 1 ]; then
  if ! flock -n 9; then
    log "watch: another pipeline run is in progress — skipping"
    exit 0
  fi
elif ! flock -w 1800 9; then
  log "✗ another pipeline run held the lock for 30 min — nightly run skipped"
  send_alert "leyabierta daily pipeline skipped" "could not get $LOCKFILE within 30 min — another run is stuck?"
  exit 1
fi

# ── Record which commit is actually running, and how old it is ──────────────
# Runs AFTER the lock so a run that immediately bails out never fires a
# staleness alert. Needs no network: the deployed commit's own date is enough.
#
# The heartbeat at the bottom only ever meant "the script that happened to run
# finished". It said nothing about WHICH version ran, so it stayed green for
# weeks while refs/tags/prod sat on an old commit and Step 10 (PR #110) never
# executed. Logging the SHA every run makes that visible; an old deploy raises
# its own alert.
#
# Deliberately NOT wired into the heartbeat. The heartbeat is the liveness
# signal for steps 1-7. Suppressing it for a
# stale-but-working pipeline would page for the wrong thing, keep the monitor
# permanently red (nothing moves the prod tag automatically today, so it would
# stay red until a human acts), and make a genuinely dead pipeline
# indistinguishable from an un-moved tag. Staleness gets its own channel.
PIPELINE_SHA=$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || echo unknown)
DEPLOY_AGE_DAYS=unknown
deploy_ts=$(git -C "$REPO_DIR" log -1 --format=%ct HEAD 2>/dev/null || true)
if [ -n "${deploy_ts:-}" ]; then
  DEPLOY_AGE_DAYS=$(( ( $(date -u +%s) - deploy_ts ) / 86400 ))
fi
# Nightly only: a watch pass would repeat the line (and the alert) 96 times a day.
if [ "$WATCH" -eq 0 ]; then
  log "running pipeline SHA=$PIPELINE_SHA deploy-age=${DEPLOY_AGE_DAYS}d (max=${STALE_DEPLOY_MAX_AGE_DAYS}d)"
  if [ "$DEPLOY_AGE_DAYS" != "unknown" ] && [ "$DEPLOY_AGE_DAYS" -gt "$STALE_DEPLOY_MAX_AGE_DAYS" ]; then
    log "  ⚠ deployed commit is ${DEPLOY_AGE_DAYS} days old — refs/tags/prod has not moved; newer pipeline steps may not be running"
    send_alert "leyabierta prod tag is stale" "running SHA=$PIPELINE_SHA is ${DEPLOY_AGE_DAYS} days old (max ${STALE_DEPLOY_MAX_AGE_DAYS}d) — move refs/tags/prod forward"
  fi
fi

set -euo pipefail

# Extract ONLY the LEYES_PUSH_TOKEN from .env.prod for the push step. Avoid
# `set -a; source ...` because that exports every secret in the file
# (OpenRouter, bypass keys, etc.) into the environment of every
# subsequent `docker exec` call — much wider blast radius than necessary.
if [ -r "$ENV_FILE" ]; then
  LEYES_PUSH_TOKEN=$(grep -E '^LEYES_PUSH_TOKEN=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)
  BETTERSTACK_HEARTBEAT_URL=$(grep -E '^BETTERSTACK_HEARTBEAT_URL=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)
  ALERT_WEBHOOK_URL=$(grep -E '^ALERT_WEBHOOK_URL=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)
  export LEYES_PUSH_TOKEN BETTERSTACK_HEARTBEAT_URL ALERT_WEBHOOK_URL
fi

# ── Push leyes repo to GitHub — helpers ─────────────────────────────────────
# Defined here (before any step that can fail) rather than next to the actual
# push call (Step 9.6, near the end) for two reasons: the ERR trap installed
# right below needs push_leyes available from the very first step that can
# fail, and pushing itself now happens LAST — see Step 9.6 for why.
#
# Run a git command inside the container. Network-touching ops (fetch/push/pull)
# get LEYES_PUSH_TOKEN forwarded + an inline credential helper that supplies it
# to the HTTPS remote. The token never lands on disk and never appears in
# `ps`/`docker inspect`: `-e NAME` without a value makes docker read it from
# the environment, so it is not a CLI argument either.
git_in_container() {
  LEYES_PUSH_TOKEN="${LEYES_PUSH_TOKEN:-}" docker exec -e LEYES_PUSH_TOKEN "$CONTAINER" \
    git -c "credential.helper=!f() { echo username=x-access-token; echo password=\$LEYES_PUSH_TOKEN; }; f" \
        -C "$LEYES_DIR_CONTAINER" "$@"
}

push_leyes() {
  local ahead behind sha_before sha_after

  if [ -z "${LEYES_PUSH_TOKEN:-}" ]; then
    log "  ✗ LEYES_PUSH_TOKEN not set in $ENV_FILE — cannot push"
    return 1
  fi

  # Ensure git identity exists inside the container so any rebase that needs
  # to create commits (merge resolution, signoff, etc.) doesn't fail.
  # `pipeline bootstrap` sets author via GIT_AUTHOR_* env vars at commit time
  # so this only kicks in for our own git operations.
  git_in_container config user.name  "Ley Abierta Bot" >> "$LOG" 2>&1 || true
  git_in_container config user.email "bot@leyabierta.es" >> "$LOG" 2>&1 || true

  sha_before=$(git_in_container rev-parse HEAD 2>/dev/null || echo "<unknown>")
  log "  HEAD before push: $sha_before"

  # Fetch first to know how far we've drifted from origin
  if ! git_in_container fetch origin main >> "$LOG" 2>&1; then
    log "  ✗ git fetch failed — aborting push attempt"
    return 1
  fi

  ahead=$(git_in_container rev-list --count origin/main..HEAD)
  behind=$(git_in_container rev-list --count HEAD..origin/main)
  log "  divergence: ahead=$ahead behind=$behind (ceiling=$DIVERGENCE_CEILING)"

  if [ "$ahead" -gt "$DIVERGENCE_CEILING" ]; then
    log "  ✗ ABORT: local is ahead by $ahead (ceiling $DIVERGENCE_CEILING). Manual intervention required."
    log "    Investigate /opt/leyabierta/data/leyes before next run."
    send_alert "leyes divergence ceiling exceeded" "ahead=$ahead ceiling=$DIVERGENCE_CEILING — manual intervention required"
    return 1
  fi

  if [ "$ahead" = "0" ] && [ "$behind" = "0" ]; then
    log "  nothing to push (already in sync)"
    return 0
  fi

  # ahead=0/behind>0: nothing local to publish. Just fast-forward and return —
  # no need to round-trip a no-op push.
  if [ "$ahead" = "0" ] && [ "$behind" -gt "0" ]; then
    log "  remote has $behind unseen commits, nothing local to publish — fast-forwarding"
    if ! git_in_container pull --ff-only origin main >> "$LOG" 2>&1; then
      log "  ✗ fast-forward failed — manual intervention required"
      return 1
    fi
    log "  ✓ fast-forwarded"
    return 0
  fi

  if [ "$behind" -gt "0" ]; then
    log "  remote has $behind unseen commits — rebasing $ahead local commits on top"
    if ! git_in_container pull --rebase origin main >> "$LOG" 2>&1; then
      log "  ✗ rebase failed — manual intervention required"
      git_in_container rebase --abort >> "$LOG" 2>&1 || true
      return 1
    fi
  fi

  if ! git_in_container push origin main >> "$LOG" 2>&1; then
    log "  ✗ push failed — will retry on next pipeline run"
    return 1
  fi

  sha_after=$(git_in_container rev-parse HEAD 2>/dev/null || echo "<unknown>")
  log "  ✓ push OK ($ahead local commits published, HEAD=$sha_after)"
  return 0
}

# ── Emergency push on early failure ─────────────────────────────────────────
# The push itself now runs LAST (Step 9.6), after ingest/AI/WAL checkpoint —
# see that step for why. That means a step that dies early (Step 1 bootstrap,
# Step 2 ingest, Step 3 ingest-analisis, Step 7 OG images — anything not
# guarded with `|| status=$?`, since those are deliberately non-fatal) would
# otherwise leave the day's commits
# stranded on local disk, unpublished, until tomorrow's run pushes them along
# with tomorrow's backlog. This trap pushes whatever exists the moment
# anything aborts the script under `set -euo pipefail`, so a norm the
# pipeline DID finish committing is never held hostage by one that made it
# crash. Non-fatal itself: if the emergency push also fails, it alerts and
# gives up — the normal next-day run still recovers it via push_leyes's
# ahead/behind divergence check.
push_done=0
on_error() {
  local exit_code=$?
  trap - ERR  # don't recurse if the emergency push itself fails under set -e
  local what="daily pipeline"
  if [ "$WATCH" -eq 1 ]; then what="watch (fast pass)"; fi
  log "  ✗ $what aborted early (exit $exit_code)"
  if [ "$push_done" -eq 0 ]; then
    log "  → attempting emergency push of whatever leyes commits exist so far"
    push_done=1
    set +e
    push_leyes
    local emergency_status=$?
    set -e
    if [ "$emergency_status" -eq 0 ]; then
      log "  ✓ emergency push done"
    else
      log "  ⚠ emergency push also failed (status $emergency_status) — will retry on next run"
    fi
  fi
  send_alert "leyabierta $what aborted" "exit=$exit_code — see $LOG"
  exit "$exit_code"
}
trap on_error ERR

# run_ai_step is shared by the watch pass and Step 3b-6 below, so it lives here.
# ── AI steps (3b-6) are non-fatal ───────────────────────────────────────────
# All of them call external AI providers (OpenRouter, OPENROUTER_API_KEY in
# .env.prod). Before, they ran under `set -e` like everything else, so a dead
# provider key made Step 4 exit 1 and skipped Steps 5-10 — no OG
# images, no index rebuild, no heartbeat
# (2026-08: NaN cancelled, Step 4 still pointed at it). AI enrichment is
# additive and every step is gap-filling (it retries whatever is still missing
# on the next run), so a failure here alerts and the run continues.
run_ai_step() {
  local name="$1"; shift
  local status
  set +e
  docker exec "$CONTAINER" "$@" >> "$LOG" 2>&1
  status=$?
  set -e
  if [ "$status" -ne 0 ]; then
    log "  ⚠ $name failed (exit $status) — continuing; missing items are retried next run"
    send_alert "leyabierta AI step failed: $name" "exit=$status — check OPENROUTER_API_KEY / credits and $LOG"
  else
    log "  ✓ $name done"
  fi
  return 0  # non-fatal by design: never hand a failure to the ERR trap
}

# ── Watch mode (--watch): fast pass, every 15 min ───────────────────────────
# `boe-watch` (packages/pipeline/src/boe-watch.ts) keeps its state in
# /data/watch-state.json inside the container: the BOE "latest update" watermark
# and whether a push is pending. This block always ends in `exit 0`; the
# nightly steps below never run in this mode.
#
# Skipped on purpose: Step 0.5 and 2.5 (nightly housekeeping), Step 10 (the API
# picks up new embeddings through the vector delta without a restart) and the
# BetterStack heartbeat (that is the nightly liveness signal).
#
# The watermark only advances (`boe-watch commit`) once Steps 1, 2 and 3 have
# succeeded — they run under `set -e`, so a failure aborts through the ERR trap
# (emergency push + alert) before commit and the next pass redoes the same
# change. AI steps, OG images and the WAL checkpoint are non-fatal, as nightly.
#
# The push decision runs on EVERY pass, including the ones with no BOE change:
# `boe-watch should-push` allows a new law right away but batches reforms to one
# push per 60 min, so a pending push must be picked up by a later, quiet pass.
# A failed push leaves pendingPush set, so the next pass retries it.

# json_get JSON KEY — scalar field of a JSON object on stdout; lists come out
# comma-joined, booleans as true/false, null as empty. Non-zero on invalid JSON.
json_get() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys
v=json.loads(sys.argv[1]).get(sys.argv[2])
print(",".join(map(str,v)) if isinstance(v,list) else ("true" if v is True else "false" if v is False else "" if v is None else v))' "$1" "$2"
  else
    printf '%s' "$1" | jq -r --arg k "$2" '.[$k] | if .==null then "" elif type=="array" then join(",") else tostring end'
  fi
}

if [ "$WATCH" -eq 1 ]; then
  watch_failed() {
    local n=0
    if [ -r "$WATCH_FAILURES_FILE" ]; then
      n=$(cat "$WATCH_FAILURES_FILE" 2>/dev/null || echo 0)
    fi
    case "$n" in ''|*[!0-9]*) n=0 ;; esac
    n=$((n + 1))
    echo "$n" > "$WATCH_FAILURES_FILE"
    log "watch: boe-watch $1 failed ($n consecutive)"
    if [ "$n" -eq "$WATCH_FAIL_ALERT_AT" ]; then
      send_alert "leyabierta watch: BOE check failing" "boe-watch $1 failed $n times in a row — see $LOG"
    fi
    exit 0
  }

  check_status=0
  check_json=$(docker exec "$CONTAINER" bun run --silent boe-watch check 2>> "$LOG" | tail -n 1) || check_status=$?
  changed=""
  if [ "$check_status" -eq 0 ]; then
    changed=$(json_get "$check_json" changed) || check_status=$?
  fi
  if [ "$check_status" -ne 0 ]; then
    watch_failed check
  fi
  rm -f "$WATCH_FAILURES_FILE"

  if [ "$changed" = "true" ]; then
    latest=$(json_get "$check_json" latest)
    ids=$(json_get "$check_json" ids)
    new_ids=$(json_get "$check_json" newIds)
    log "=== Watch pass: BOE changed (latest=$latest ids=$ids new=${new_ids:-none}) ==="

    log "→ Step 1: Pipeline bootstrap"
    docker exec "$CONTAINER" bun run pipeline bootstrap --country es --concurrency 2 >> "$LOG" 2>&1
    log "  ✓ Pipeline done"

    log "→ Step 2: Ingest"
    docker exec "$CONTAINER" bun run ingest >> "$LOG" 2>&1
    log "  ✓ Ingest done"

    if [ -n "$ids" ]; then
      log "→ Step 3: Ingest analisis (--ids)"
      docker exec "$CONTAINER" bun run ingest-analisis --ids "$ids" >> "$LOG" 2>&1
      log "  ✓ Ingest-analisis done"
    else
      log "→ Step 3: no ids reported — skipping ingest-analisis"
    fi

    log "→ Step 3b: Embed new corpus chunks"
    run_ai_step "Embed corpus" bun run packages/api/src/scripts/embed-corpus.ts
    log "→ Step 4: Reform summaries"
    run_ai_step "Reform summaries" bun run packages/api/src/scripts/generate-reform-summaries.ts
    log "→ Step 5: Citizen tags"
    run_ai_step "Citizen tags" bun run packages/pipeline/src/scripts/generate-citizen-tags.ts
    log "→ Step 6: Omnibus topics"
    run_ai_step "Omnibus topics" bun run packages/api/src/scripts/generate-omnibus-topics.ts

    # Non-fatal here (fatal nightly): a broken OG generator must not keep the
    # watermark from advancing and stall every later pass.
    log "→ Step 7: OG images"
    og_status=0
    docker exec "$CONTAINER" bun run packages/api/src/scripts/generate-og-images.ts >> "$LOG" 2>&1 || og_status=$?
    if [ "$og_status" -ne 0 ]; then
      log "  ⚠ OG images returned $og_status (non-fatal)"
    else
      log "  ✓ OG images done"
    fi

    log "→ Step 9.5: Checkpoint SQLite WAL"
    checkpoint_status=0
    docker exec "$CONTAINER" bun -e 'const {Database}=require("bun:sqlite");const db=new Database(process.env.DB_PATH??"/data/leyabierta.db");console.log(JSON.stringify(db.query("PRAGMA wal_checkpoint(TRUNCATE)").get()));' >> "$LOG" 2>&1 \
      || checkpoint_status=$?
    if [ "$checkpoint_status" -ne 0 ]; then
      log "  ⚠ WAL checkpoint returned $checkpoint_status (non-fatal)"
    fi

    commit_args=(--latest "$latest")
    if [ -n "$new_ids" ]; then commit_args+=(--new); fi
    docker exec "$CONTAINER" bun run boe-watch commit "${commit_args[@]}" >> "$LOG" 2>&1
    log "  ✓ watermark advanced to $latest"
  fi

  # Push decision (every pass).
  sp_status=0
  sp_json=$(docker exec "$CONTAINER" bun run --silent boe-watch should-push 2>> "$LOG" | tail -n 1) || sp_status=$?
  do_push=""
  if [ "$sp_status" -eq 0 ]; then
    do_push=$(json_get "$sp_json" push) || sp_status=$?
  fi
  if [ "$sp_status" -ne 0 ]; then
    log "watch: boe-watch should-push failed (status $sp_status) — will retry next pass"
    exit 0
  fi
  if [ "$do_push" = "true" ]; then
    log "→ Watch push: $(json_get "$sp_json" reason)"
    push_done=1  # the ERR trap must not push a second time
    push_status=0
    push_leyes || push_status=$?
    if [ "$push_status" -ne 0 ]; then
      log "  ⚠ push failed — retrying once after ${PUSH_RETRY_SLEEP}s"
      sleep "$PUSH_RETRY_SLEEP"
      push_status=0
      push_leyes || push_status=$?
    fi
    if [ "$push_status" -ne 0 ]; then
      log "  ⚠ watch push failed after retry (status $push_status). Next pass retries."
      send_alert "leyes push failed (watch)" "exit=$push_status — the next fast pass retries (pendingPush stays set)"
    else
      docker exec "$CONTAINER" bun run boe-watch pushed >> "$LOG" 2>&1 \
        || log "  ⚠ boe-watch pushed failed (non-fatal)"
    fi
  fi
  exit 0
fi

log "=== Daily pipeline started ==="

# ── Step 0.5 (opt-in, one-shot): restore laws whose text regressed (A5b) ────
# Before PR #170 a late-arriving reform re-rendered a law at an older date and
# rolled its text back (e.g. Estatuto de los Trabajadores, leyes 93f61f1).
# scripts/ad-hoc/restore-regressed-texts.ts re-renders those files at their
# latest reform date and commits the correction; Step 9.6 then pushes it with
# the day's commits, so nothing is pushed to leyes from outside this server.
#
# OFF unless the flag file below exists in the deployed tree (refs/tags/prod).
# The flag file is also the ALLOW-LIST (`--only`): one norm ID per line, `#`
# comments. Only the laws listed there can be written, so production never
# commits a law nobody reviewed: the list is the reviewed dry run on a clone of
# leyes, pasted into the PR that enables this step. A flagged law that is not
# listed is only reported in the log. An empty list = dry run in production.
# Disable: merge a PR that removes the file. Left on, it re-scans every day and
# is idempotent (0 commits once the listed laws are fixed). The correction
# commits ("— texto restaurado a la versión vigente") are ordinary commits in
# leyes and can be reverted there.
#
# Runs BEFORE Step 1 so data/json has been enriched by yesterday's Step 3, and
# only on a clean leyes tree: that way the failure path can discard uncommitted
# changes knowing they are this step's own half-written files, not leftovers of
# an earlier run that someone may need to inspect. The run is capped with
# `timeout` INSIDE the container, so a hung BOE request cannot hold the lock
# all day, and the process is really dead before the reset. Non-fatal: a
# failure alerts and the normal run goes on.
RESTORE_FLAG="$REPO_DIR/scripts/ad-hoc/restore-regressed-texts.enabled"
RESTORE_TIMEOUT=${RESTORE_TIMEOUT:-1800}
if [ -f "$RESTORE_FLAG" ]; then
  log "→ Step 0.5: Restore regressed law texts (flag present)"
  # `cmd || status=$?` everywhere below, never `set +e`: `set +e` does not
  # stop the ERR trap (on_error), which would abort the run.
  dirty_status=0
  leyes_dirty=$(docker exec "$CONTAINER" git -C "$LEYES_DIR_CONTAINER" status --porcelain --untracked-files=no 2>&1) || dirty_status=$?
  if [ "$dirty_status" -ne 0 ] || [ -n "$leyes_dirty" ]; then
    log "  ⚠ leyes tree not clean (or git status failed) — skipping Step 0.5: $(scrub "$leyes_dirty")"
    send_alert "leyabierta restore-regressed-texts skipped" "leyes working tree not clean before Step 0.5: $(scrub "$leyes_dirty")"
  else
    # scripts/ is not in the image; copy it next to packages/ (the script uses
    # relative imports). tar, not `docker cp`: the rootfs is read-only and
    # /app/scripts is a tmpfs, which `docker cp` refuses to write to.
    restore_status=0
    { tar -C "$REPO_DIR/scripts" -cf - . 2>> "$LOG" \
        | docker exec -i "$CONTAINER" tar -C /app/scripts --no-same-owner --no-overwrite-dir -xf - >> "$LOG" 2>&1 \
      && docker exec "$CONTAINER" timeout "$RESTORE_TIMEOUT" \
           bun run scripts/ad-hoc/restore-regressed-texts.ts \
           --repo "$LEYES_DIR_CONTAINER" \
           --only scripts/ad-hoc/restore-regressed-texts.enabled --apply >> "$LOG" 2>&1; } \
      || restore_status=$?
    if [ "$restore_status" -ne 0 ]; then
      log "  ⚠ restore-regressed-texts failed (exit $restore_status) — discarding its uncommitted changes in leyes"
      # The tree was clean when the step started, so anything uncommitted now
      # is a partial write of this step and must not be swept into Step 1's
      # first commit. Commits already made are complete laws and stay.
      docker exec "$CONTAINER" git -C "$LEYES_DIR_CONTAINER" reset -q --hard HEAD >> "$LOG" 2>&1 || true
      send_alert "leyabierta restore-regressed-texts failed" "exit=$restore_status — see /opt/leyabierta/logs/daily-pipeline.log"
    else
      log "  ✓ Restore regressed texts done"
    fi
  fi
fi

# ── Step 1: Pipeline bootstrap (BOE → markdown + git commits) ──────────────
log "→ Step 1: Pipeline bootstrap"
docker exec "$CONTAINER" bun run pipeline bootstrap --country es --concurrency 2 >> "$LOG" 2>&1
log "  ✓ Pipeline done"

# ── Step 2: Ingest JSON → SQLite ────────────────────────────────────────────
log "→ Step 2: Ingest"
docker exec "$CONTAINER" bun run ingest >> "$LOG" 2>&1
log "  ✓ Ingest done"

# ── Step 2.5: Refresh BOE auxiliary reference tables (materias, ...) ────────
# ingest-analisis (Step 3) maps BOE materia codes to names via
# data/auxiliar/materias.json. NOTHING ever downloaded that file, so on this
# server it never existed and Step 3 wrote fabricated "[código NNNN]" strings
# for every materia of every norm (2026-07-22 incident).
#
# Non-fatal by design. Step 3 degrades safely without the lookup (it omits
# unresolved codes and never fabricates), and this script runs under
# `set -euo pipefail`, so aborting here would also skip Steps 4-7. Stale/missing
# reference data for one day is cheaper
# than a day with no product output. (`if` already suppresses `set -e` for the
# command it tests, so no branch below can abort the run.)
#
# Writes to ./data/auxiliar inside the container, which resolves through
# /app/data -> /data (Dockerfile) into the `./data:/data` bind mount
# (docker-compose.yml), so the file survives restarts and deploys.
log "→ Step 2.5: Refresh BOE auxiliary tables (materias, departamentos, ...)"
if docker exec "$CONTAINER" bun run download-auxiliar >> "$LOG" 2>&1; then
  log "  ✓ Auxiliary tables refreshed"
elif docker exec "$CONTAINER" bun run download-auxiliar --check >> "$LOG" 2>&1; then
  log "  ⚠ download-auxiliar failed — falling back to the existing (possibly stale) materias.json"
  send_alert "download-auxiliar failed" "Falling back to the cached materias.json. Check BOE datosabiertos availability."
else
  log "  ⚠ download-auxiliar failed and no usable materias.json cache exists — Step 3 will run degraded (materias omitted, never placeholdered)"
  send_alert "download-auxiliar failed, no cache" "ingest-analisis will not resolve materia codes this run. Data is not corrupted, but new materias are missing until this is fixed."
fi

# ── Step 3: Ingest analisis (materias, notas, refs from BOE) ────────────────
log "→ Step 3: Ingest analisis"
docker exec "$CONTAINER" bun run ingest-analisis >> "$LOG" 2>&1
log "  ✓ Ingest-analisis done"

# (AI steps 3b-6 are non-fatal: see run_ai_step above.)

# ── Step 3b: RAG — embed any vigente articles missing qwen3-nan embeddings ──
# Incremental: no-op when nothing new. Keeps /v1/ask in sync with newly
# ingested norms. The "qwen3-nan" store key is historical: vectors now come
# from OpenRouter qwen/qwen3-embedding-8b (same model, same 4096-dim space).
log "→ Step 3b: Embed new corpus chunks (qwen3-embedding-8b via OpenRouter)"
run_ai_step "Embed corpus" bun run packages/api/src/scripts/embed-corpus.ts

# ── Step 3c: Ref structural lint ────────────────────────────────────────────
# Rewrites ref_findings for every vigente norm so /hallazgos and each law's
# "Revisión estructural" reflect today's text. Deterministic and local: no
# network, no model, ~15-25 s on the full corpus (12k norms).
#
# The CLI deletes and reinserts per scanned norm inside one transaction, so a
# failed run leaves yesterday's findings intact rather than a half-written
# table. Non-fatal for the same reason as the AI steps: stale findings are
# cheaper than a day without ingest, and the next run self-heals.
#
# `--db` is required (the CLI does not touch SQLite by default). In the
# container /app/data is a symlink to /data, so the default ./data path is
# the same file the API serves (DB_PATH=/data/leyabierta.db).
log "→ Step 3c: Ref structural lint"
refs_status=0  # `|| status=$?`, not `set +e`: see the ERR trap
docker exec "$CONTAINER" bun run refs --status vigente --db >> "$LOG" 2>&1 \
  || refs_status=$?
if [ "$refs_status" -ne 0 ]; then
  log "  ⚠ refs lint failed (exit $refs_status) — /hallazgos keeps the previous findings"
  send_alert "leyabierta refs lint failed" "exit=$refs_status — ref_findings not updated; check $LOG"
else
  log "  ✓ Ref lint done"
fi

# ── Step 4: AI — reform summaries ───────────────────────────────────────────
# Gap-filling: covers every reform of the last 26 weeks still lacking a
# summary, newest first, capped per run (REFORM_SUMMARIES_LIMIT, default 200).
log "→ Step 4: Reform summaries"
run_ai_step "Reform summaries" bun run packages/api/src/scripts/generate-reform-summaries.ts

# ── Step 5: AI — citizen tags & summaries ───────────────────────────────────
# Gap-filling: norms with an empty citizen_summary, newest first, capped per
# run (CITIZEN_TAGS_MAX_PER_RUN, default 100).
log "→ Step 5: Citizen tags"
run_ai_step "Citizen tags" bun run packages/pipeline/src/scripts/generate-citizen-tags.ts

# ── Step 6: AI — omnibus topic detection ────────────────────────────────────
log "→ Step 6: Omnibus topics"
run_ai_step "Omnibus topics" bun run packages/api/src/scripts/generate-omnibus-topics.ts

# ── Step 7: OG images (only generates missing ones) ─────────────────────────
log "→ Step 7: OG images"
docker exec "$CONTAINER" bun run packages/api/src/scripts/generate-og-images.ts >> "$LOG" 2>&1
log "  ✓ OG images done"

# (Step 8, email notifications, was removed on 2026-09-24: no emails.)

# ── Step 9.5: Checkpoint the WAL ────────────────────────────────────────────
# The day's ingest + AI steps push a lot through the write-ahead log, and
# `wal_autocheckpoint` (1000 pages ≈ 4 MB) only fires when no reader holds the
# database — the API always does, so in practice it never truncates. Observed
# 2026-07-22: 277 MB of WAL still on disk with every writer long finished.
# TRUNCATE reclaims the file; the data was already in the DB, so nothing is
# lost if this is a no-op. Non-fatal, and placed before the index rebuild so it
# runs while the API is still up (the rebuild restarts it).
log "→ Step 9.5: Checkpoint SQLite WAL"
checkpoint_status=0  # `|| status=$?`, not `set +e`: see the ERR trap
docker exec "$CONTAINER" bun -e 'const {Database}=require("bun:sqlite");const db=new Database(process.env.DB_PATH??"/data/leyabierta.db");console.log(JSON.stringify(db.query("PRAGMA wal_checkpoint(TRUNCATE)").get()));' >> "$LOG" 2>&1 \
  || checkpoint_status=$?
if [ "$checkpoint_status" -ne 0 ]; then
  log "  ⚠ WAL checkpoint returned $checkpoint_status (non-fatal)"
else
  log "  ✓ WAL checkpoint done"
fi

# ── Step 9.6: Push leyes repo to GitHub ─────────────────────────────────────
# Used to run right after Step 1 (as "Step 1.5"). Moved here — after ingest,
# ingest-analisis, the AI steps and the WAL checkpoint — so the push (and the
# `leyes-updated` repository_dispatch it triggers via the `leyes` repo's own
# notify-leyabierta.yml, which is what deploy.yml listens for) happens once
# today's content actually exists everywhere it needs to: the DB the API
# serves (checkpointed above) and now the leyes repo itself.
#
# Before this move, the push fired right after bootstrap, ~20-30 minutes
# before ingest/AI finished. `leyes-updated` triggered the web build
# immediately off that early push, so every daily deploy shipped yesterday's
# DB content — new laws, reform summaries and article summaries only appeared
# on the FOLLOWING day's deploy. Nothing between Step 1 and here reads the
# leyes repo from GitHub (`ingest`/`ingest-analisis` read/write the local JSON
# cache and the DB directly — see packages/pipeline/src/db/ingest.ts and
# ingest-analisis-cli.ts); only the web build does (it clones `leyes` fresh in
# deploy.yml), which is exactly why pushing last is correct here.
#
# push_done is set so the ERR trap defined near the top of this script does
# not attempt a second, redundant push if something below this point still
# fails under set -e (in practice nothing does — Step 10 is non-fatal).
#
# A single retry with a short pause replaces the old two-attempt design (an
# immediate push right after bootstrap + a retry after the AI steps bought a
# few minutes of wall-clock time for a transient failure to clear) — there is
# no later step left to buy that time now that this runs last. A failure here
# still alerts and self-heals on the next daily run: tomorrow's Step 9.6
# pushes today's backlog together with tomorrow's commits (push_leyes's
# ahead/behind divergence check handles this — it is not "push today's commits
# only", it publishes whatever local HEAD is ahead of origin/main by).
log "→ Step 9.6: Push leyes to GitHub"
push_done=1
# `|| push_status=$?` (not `set +e`): a bare failing call would still fire the
# ERR trap — `set +e` does not suppress it — and abort before the retry,
# Step 10 and the heartbeat.
push_status=0
push_leyes || push_status=$?
if [ "$push_status" -ne 0 ]; then
  log "  ⚠ push failed — retrying once after ${PUSH_RETRY_SLEEP}s"
  sleep "$PUSH_RETRY_SLEEP"
  push_status=0
  push_leyes || push_status=$?
fi
if [ "$push_status" -ne 0 ]; then
  log "  ⚠ push failed after retry (status $push_status). Will retry on next daily run."
  send_alert "leyes push failed" "exit=$push_status — will retry on next daily run (today's commits stay local until then)"
else
  # Clear the watch pass's pending-push state so it does not push again for
  # nothing. Non-fatal: at worst the next fast pass finds "nothing to push".
  docker exec "$CONTAINER" bun run boe-watch pushed >> "$LOG" 2>&1 \
    || log "  ⚠ boe-watch pushed failed (non-fatal)"
fi

# Every step that matters is done. Noted here and not at the very end because
# Step 10 restarts the container.
record_health pipeline-last-nightly "$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# ── Step 10: Rebuild the vector search index if new embeddings were added ────
# embed-corpus (Step 3b) only writes the DB; the flat int8 index is separate and
# used to drift stale. This rebuilds it (memory-safe: streamed export + chunked
# quantize) and hot-restarts the API. Runs LAST because it restarts the
# container, which would break the docker-exec steps above. Non-fatal.
log "→ Step 10: Rebuild vector index (if stale)"
rebuild_status=0  # `|| status=$?`, not `set +e`: see the ERR trap
bash "$REPO_DIR/scripts/rebuild-vector-index.sh" >> "$LOG" 2>&1 || rebuild_status=$?
if [ "$rebuild_status" -ne 0 ]; then
  log "  ⚠ vector index rebuild returned $rebuild_status (non-fatal — see log)"
else
  log "  ✓ Vector index step done"
fi

log "=== Daily pipeline completed ==="

# ── Heartbeat: signal successful completion to uptime monitor ────────────────
# Unconditional on purpose: this is the liveness signal for steps 1-7, NOT a
# deploy-freshness signal. Deploy staleness is
# alerted separately near the top of this script — see the comment there.
if [ -n "${BETTERSTACK_HEARTBEAT_URL:-}" ]; then
  curl -fsS --max-time 10 "$BETTERSTACK_HEARTBEAT_URL" >/dev/null 2>&1 \
    && log "  ✓ heartbeat sent (SHA=$PIPELINE_SHA)" \
    || log "  ⚠ heartbeat failed (non-fatal)"
fi
