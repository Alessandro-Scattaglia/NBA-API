import { createRuntimeEnv, type WorkerEnv } from "./config/env.js";
import { createServices } from "./modules/services.js";
import {
  loadCalendarRange, loadPlayerCatalog, loadResultCheckGames, loadStandings,
  loadTeamStats, liveStandingsSignature
} from "./modules/shared/datasets.js";
import { getCurrentSeason } from "./config/season.js";
import { getItalianDate } from "./utils/date.js";

import { updateRecords } from "./modules/records/service.js";
export const jobs = ["live", "calendar", "daily"] as const;
type Job = typeof jobs[number];
export interface JobState {
  attempt: string;
  success?: string;
  failure?: string;
  error?: string;
  warnings?: string[];
  teamsRetryAt?: number;
  signature?: string;
  derivedAttempt?: string;
  calendar?: { updatedAt: string; games: number; partial: boolean };
}
/**
 * Persist job state only when something meaningful changed, or as a
 * 60-minute heartbeat. Writing on every live invocation (every 2 min)
 * burned ~720 of the 1,000 free KV writes/day for a timestamp bump.
 */
export function shouldWriteJobState(previous: JobState | undefined, next: JobState) {
  if (!previous?.attempt) return true;
  const meaningful = (state: JobState) => JSON.stringify({
    error: state.error ?? null,
    warnings: state.warnings ?? null,
    signature: state.signature ?? null,
    calendar: state.calendar ?? null,
    failed: Boolean(state.failure) && (!state.success || (state.failure ?? "") > state.success)
  });
  if (meaningful(previous) !== meaningful(next)) return true;
  return Date.parse(next.attempt) - Date.parse(previous.attempt) >= 60 * 60_000;
}

export function jobKey(job: Job) {
  return `refresh:${getCurrentSeason()}:${job}`;
}

export async function scheduled(controller: { cron?: string }, env: WorkerEnv) {
  const job = controller.cron === "*/2 * * * *" ? "live" :
    controller.cron === "0 */6 * * *" ? "calendar" : "daily";
  const runtimeEnv = createRuntimeEnv(env);
  const { client, cache } = createServices(runtimeEnv, undefined, true);
  const deps = { client, cache, runtimeEnv, allowKvPut: true };
  const kv = env.NBA_CACHE;
  const key = jobKey(job);
  const previousState = await kv?.get<JobState>(key, "json") ?? undefined;
  const state: JobState = { ...previousState, attempt: new Date().toISOString() };
  const failures: string[] = [];
  const warnings: string[] = [];
  async function refreshTeams() {
    try {
      await loadTeamStats(deps, true);
      delete state.teamsRetryAt;
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const status = message.match(/API (\d{3})/)?.[1];
      warnings.push(status ? `teams-http-${status}` : /timeout|abort/i.test(message) ? "teams-timeout"
        : /Empty|Partial|Invalid/.test(message) ? "teams-invalid" : /KV/.test(message) ? "teams-kv" : "teams-provider");
      // Team stats are enrichment: a persistent provider timeout must
      // not fail the whole job or retry-storm. Warning + 30m backoff;
      // only a KV write failure is a real job failure.
      if (error instanceof Error && error.message === "KV dataset write failed") failures.push("teams-kv");
      state.teamsRetryAt = Date.now() + 30 * 60_000;
      console.warn("[scheduled] team stats unavailable", error instanceof Error ? error.message : error);
    }
  }
  async function check(name: string, operation: () => Promise<unknown>) {
    try {
      await operation();
    } catch (error) {
      const kvFailed = error instanceof Error && ["KV standings write failed", "KV dataset write failed"].includes(error.message);
      failures.push(kvFailed ? `${name}-kv` : name);
    }
  }

  if (job === "live") {
    await check("scoreboard", async () => {
      const results = await loadResultCheckGames(deps, getItalianDate(), true);
      // Only completed games affect W/L. Bound repeated fan-out during outages.
      const finals = results.value.filter(game => game.status === "final");
      const signature = liveStandingsSignature(finals);
      const retryDue = !state.derivedAttempt || Date.now() - Date.parse(state.derivedAttempt) >= 10 * 60_000;
      if (finals.length && signature !== state.signature && retryDue) {
        state.derivedAttempt = state.attempt;
        await Promise.all([
          check("standings", () => loadStandings(deps, true)),
          refreshTeams(),
          check("players", () => loadPlayerCatalog(deps, true))
        ]);
        if (!failures.length || failures.every(name => name.startsWith("teams"))) {
          state.signature = signature;
          delete state.derivedAttempt;
        }
      } else if (finals.length && signature !== state.signature) {
        failures.push("retry-pending");
      } else if (state.teamsRetryAt) {
        if (Date.now() >= state.teamsRetryAt) await refreshTeams();
        else warnings.push("teams-retry-pending");
      }
      if (results.nbaUnavailable) warnings.push("nba-live");
      if (results.liveSourceFailed || results.stale) failures.push("live-source");
    });
  } else if (job === "calendar") {
    // A calendar outage or an unchanged score must not gate revalidation.
    await Promise.all([
      check("standings", () => loadStandings(deps, true)),
      check("calendar", async () => {
        const result = await loadCalendarRange(deps, undefined, undefined, true);
        state.calendar = { updatedAt: result.updatedAt, games: result.value.length, partial: result.partial };
        if (result.stale) failures.push("calendar-partial");
      })
    ]);
  } else {
    await Promise.all([
      check("standings", () => loadStandings(deps, true)),
      refreshTeams(),
      check("players", () => loadPlayerCatalog(deps, true)),
      check("records", () => updateRecords(deps))
    ]);
  }
  state.warnings = warnings;
  await cache.waitForRefreshes();
  const finished = new Date().toISOString();
  if (failures.length) {
    state.failure = finished;
    state.error = failures.sort().join(",");
    console.warn("[scheduled]", job, state.error);
  } else {
    state.success = finished;
  }
  // Separate keys for overlapping midnight jobs; write only on change or
  // heartbeat (see shouldWriteJobState) to stay well under KV free writes.
  if (shouldWriteJobState(previousState, state)) {
    await kv?.put(key, JSON.stringify(state));
  }
}
