/**
 * Corpus freshness status (issue #129).
 *
 * Ley Abierta only ingests CONSOLIDATED legislation from the BOE, which
 * lags the daily official bulletin by 1-2 weeks. That's expected and not
 * a bug — but a citizen seeing "Cambios recientes -> 18 de julio" on the
 * 23rd reasonably assumes the site is broken. This service backs the
 * public `GET /v1/status` endpoint that lets the frontend communicate
 * that lag honestly instead of looking abandoned.
 *
 * It also reports `ai_stages`, so that a model or key that OpenRouter refuses
 * does not degrade answers unnoticed.
 */

import type { Database } from "bun:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
	isPlausibleReformDate,
	MIN_PLAUSIBLE_REFORM_DATE,
} from "@leyabierta/pipeline";
import {
	type AiStage,
	type AiStageHealth,
	aiStagesHealth,
} from "./ai-health.ts";

export type LastSyncSource =
	"state_watermark" | "state_file_mtime" | "unavailable";

/** What the server's cron leaves in the data dir (scripts/daily-pipeline.sh). */
export interface PipelineHealth {
	/** Last time the 15-minute pass got an answer from the BOE. */
	last_watch_at: string | null;
	/** Last nightly run that got through its steps. */
	last_nightly_at: string | null;
	/** Title and time only; the details stay in the server's log. */
	last_alert: { title: string; at: string } | null;
}

/** How far back `recent_laws_without_summary` looks. */
const RECENT_LAW_DAYS = 60;

export interface StatusData {
	norms_count: number;
	reforms_count: number;
	/** MAX(norms.published_at) across the whole corpus. */
	corpus_max_published_at: string | null;
	/**
	 * MAX(reforms.date), excluding implausible dates (see
	 * isPlausibleReformDate) so a corrupt row like the known `2929-11-19`
	 * incident can never contaminate this even before the DB is cleaned up.
	 */
	last_reform_date: string | null;
	days_since_last_reform: number | null;
	/**
	 * Best-effort "when did the ingest pipeline last run" signal. See
	 * `last_sync_source` for how reliable it is — today there is NO fully
	 * reliable signal for this (see the class doc + open_issues in the PR
	 * that introduced this field).
	 */
	last_sync: string | null;
	last_sync_source: LastSyncSource;
	pipeline: PipelineHealth;
	/** Laws published in the last 60 days that still lack a citizen summary. */
	recent_laws_without_summary: number;
	/** Refused AI requests that degrade answers (see ai-health.ts). */
	ai_stages: Record<AiStage, AiStageHealth>;
}

export class StatusService {
	constructor(
		private db: Database,
		private dataDir: string = process.env.RAG_DATA_DIR ?? "./data",
	) {}

	getStatus(now: Date = new Date()): StatusData {
		const norms_count = this.db
			.query<{ c: number }, []>("SELECT count(*) as c FROM norms")
			.get()!.c;
		const reforms_count = this.db
			.query<{ c: number }, []>("SELECT count(*) as c FROM reforms")
			.get()!.c;
		const corpus_max_published_at =
			this.db
				.query<{ d: string | null }, []>(
					"SELECT max(published_at) as d FROM norms",
				)
				.get()?.d ?? null;

		const nowIso = now.toISOString().slice(0, 10);
		const maxRow = this.db
			.query<{ date: string }, [string, string]>(
				"SELECT date FROM reforms WHERE date >= ? AND date <= ? ORDER BY date DESC LIMIT 1",
			)
			.get(MIN_PLAUSIBLE_REFORM_DATE, nowIso);
		// Belt and suspenders: the range query above already excludes dates
		// outside [1800-01-01, today], but re-check plausibility in case of
		// any other kind of garbage that slipped past the SQL bounds.
		const last_reform_date =
			maxRow && isPlausibleReformDate(maxRow.date, now) ? maxRow.date : null;

		let days_since_last_reform: number | null = null;
		if (last_reform_date) {
			const ms =
				now.getTime() - new Date(`${last_reform_date}T00:00:00Z`).getTime();
			days_since_last_reform = Math.floor(ms / 86_400_000);
		}

		const { last_sync, last_sync_source } = this.readLastSync();

		const recentSince = new Date(now.getTime() - RECENT_LAW_DAYS * 86_400_000)
			.toISOString()
			.slice(0, 10);
		const recent_laws_without_summary = this.db
			.query<{ c: number }, [string]>(
				"SELECT count(*) as c FROM norms WHERE published_at >= ? AND citizen_summary = ''",
			)
			.get(recentSince)!.c;

		return {
			norms_count,
			reforms_count,
			corpus_max_published_at,
			last_reform_date,
			days_since_last_reform,
			last_sync,
			last_sync_source,
			pipeline: this.readPipelineHealth(),
			recent_laws_without_summary,
			ai_stages: aiStagesHealth(),
		};
	}

	private readPipelineHealth(): PipelineHealth {
		const read = (file: string): string | null => {
			try {
				return readFileSync(`${this.dataDir}/${file}`, "utf-8").trim() || null;
			} catch {
				return null;
			}
		};
		let last_watch_at: string | null = null;
		try {
			const state = JSON.parse(read("watch-state.json") ?? "{}");
			if (typeof state?.lastCheckAt === "string") {
				last_watch_at = state.lastCheckAt;
			}
		} catch {
			// Half-written or corrupt: report it as unknown.
		}
		const alert = read("pipeline-last-alert")?.match(/^(\S+) (.+)$/);
		return {
			last_watch_at,
			last_nightly_at: read("pipeline-last-nightly"),
			last_alert: alert ? { at: alert[1]!, title: alert[2]! } : null,
		};
	}

	/**
	 * Read the best available "last sync" signal from data/state.json.
	 *
	 * KNOWN GAP (see open_issues): `state.save()` in the pipeline CLI is
	 * only called when there is something new to persist — a genuine
	 * "0 changed" run returns early and never touches state.json. That
	 * means neither `lastBoeUpdate` nor the file's mtime is a reliable
	 * "the cron ran and is healthy" heartbeat; both can go stale on quiet
	 * nights exactly like the freshness signal they're meant to
	 * corroborate. Reported honestly via `last_sync_source` rather than
	 * silently treating a stale watermark as if it were fresh.
	 */
	private readLastSync(): {
		last_sync: string | null;
		last_sync_source: LastSyncSource;
	} {
		const path = `${this.dataDir}/state.json`;
		if (!existsSync(path)) {
			return { last_sync: null, last_sync_source: "unavailable" };
		}
		try {
			const raw = JSON.parse(readFileSync(path, "utf-8")) as {
				lastBoeUpdate?: unknown;
			};
			if (typeof raw.lastBoeUpdate === "string" && raw.lastBoeUpdate) {
				return {
					last_sync: raw.lastBoeUpdate,
					last_sync_source: "state_watermark",
				};
			}
		} catch {
			// Fall through to mtime below
		}
		try {
			const mtime = statSync(path).mtime.toISOString();
			return { last_sync: mtime, last_sync_source: "state_file_mtime" };
		} catch {
			return { last_sync: null, last_sync_source: "unavailable" };
		}
	}
}
