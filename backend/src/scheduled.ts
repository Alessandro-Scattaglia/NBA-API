import { createRuntimeEnv, type WorkerEnv } from "./config/env.js";
import { createServices } from "./modules/services.js";
import {
  loadCalendarRange, loadPlayerCatalog, loadResultCheckGames, loadStandings,
  loadTeamStats, liveStandingsSignature
} from "./modules/shared/datasets.js";
import { getCurrentSeason } from "./config/season.js";
import { getItalianDate } from "./utils/date.js";

export const jobs = ["live", "calendar", "daily"] as const;
type Job = typeof jobs[number];
export interface JobState {
  attempt: string;
  success?: string;
  failure?: string;
  error?: string;
  signature?: string;
  derivedAttempt?: string;
  calendar?: { updatedAt: string; games: number; partial: boolean };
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
  const state: JobState = { ...await kv?.get<JobState>(key, "json"), attempt: new Date().toISOString() };
  const failures: string[] = [];
  async function check(name: string, operation: () => Promise<unknown>) {
    try {
      await operation();
    } catch (error) {
      failures.push(error instanceof Error && error.message === "KV standings write failed" ? "standings-kv" : name);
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
          check("teams", () => loadTeamStats(deps, true)),
          check("players", () => loadPlayerCatalog(deps, true))
        ]);
        if (!failures.length) {
          state.signature = signature;
          delete state.derivedAttempt;
        }
      } else if (finals.length && signature !== state.signature) {
        failures.push("retry-pending");
      }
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
      check("teams", () => loadTeamStats(deps, true)),
      check("players", () => loadPlayerCatalog(deps, true))
    ]);
  }
  await cache.waitForRefreshes();
  const finished = new Date().toISOString();
  if (failures.length) {
    state.failure = finished;
    state.error = failures.sort().join(",");
    console.warn("[scheduled]", job, state.error);
  } else {
    state.success = finished;
  }
  // One write per invocation, separate keys for overlapping midnight jobs.
  await kv?.put(key, JSON.stringify(state));
}
