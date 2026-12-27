import type { ApiEnvelope, GameSummary, HomeResponse } from "../../types/dto/index.js";
import { getCurrentSeason, getHomeSpotlightMode } from "../../config/season.js";
import { addCalendarDays, getItalianDate } from "../../utils/date.js";
import { buildLeaderCategories, qualified } from "../leaders/service.js";
import { loadEspnGamesForRange, loadCalendarRange, loadPlayerCatalog, loadStandings, splitByConference, withTimeout } from "../shared/datasets.js";
import { toEnvelope } from "../shared/envelope.js";
import type { ServiceDeps } from "../shared/types.js";

function getOldestUpdatedAt(values: string[]) {
  if (!values.length) throw new Error("No home dataset available");
  return values.slice().sort()[0];
}

async function homeGames(deps: ServiceDeps, from: string, to: string) {
  const store = deps.cache;
  if (!store) return loadCalendarRange(deps, from, to);
  const key = `home-games:${from}:${to}`;
  const previous = await store.getCached<GameSummary[]>(key);
  if (previous && !previous.stale) return { ...previous, partial: false };
  try {
    const value = await withTimeout(loadEspnGamesForRange(deps, { from, to }), 3500, "home games");
    if (!value.length || previous?.value.some(old => !value.some(game => game.canonicalId === old.canonicalId))) {
      throw new Error("Incomplete home week");
    }
    value.sort((a, b) => a.dateTimeUtc.localeCompare(b.dateTimeUtc));
    const updatedAt = new Date().toISOString();
    const live = value.some(game => game.status === "live" ||
      (game.status === "scheduled" && Date.parse(game.dateTimeUtc) < Date.now() + 600_000));
    // Serve live updates immediately, but limit KV writes during play.
    const persist = !live || !previous || Date.now() - Date.parse(previous.updatedAt) >= 300_000;
    await store.set(key, value, live ? 30_000 : 1_800_000, updatedAt, persist);
    return { value, updatedAt, stale: false, partial: false };
  } catch {
    if (previous) return { ...previous, partial: false };
    return loadCalendarRange(deps, from, to);
  }
}

export function createHomeService(deps: ServiceDeps) {
  return {
    async getHome(): Promise<ApiEnvelope<HomeResponse>> {
      const today = getItalianDate();
      const nextWeek = addCalendarDays(today, 7);
      const timeoutMs = Math.min(deps.runtimeEnv?.requestTimeoutMs ?? 6_000, 2_000);
      // One calendar range: today is a subset of the week, loading both
      // ranges queried ESPN/CDN twice with different cache keys.
      const [standingsResult, calendarResult, playersResult] = await Promise.allSettled([
        withTimeout(loadStandings(deps), timeoutMs, "home standings"),
        homeGames(deps, today, nextWeek),
        withTimeout(loadPlayerCatalog(deps), timeoutMs, "home player leaders")
      ]);
      for (const result of [standingsResult, calendarResult, playersResult]) {
        if (result.status === "rejected") {
          console.warn("[home] Dataset unavailable", result.reason instanceof Error ? result.reason.message : result.reason);
        }
      }

      const standingsState = standingsResult.status === "fulfilled" ? standingsResult.value : null;
      const calendarState = calendarResult.status === "fulfilled" ? calendarResult.value : null;
      const playersState = playersResult.status === "fulfilled" ? playersResult.value : null;
      const leaders = playersState?.snapshotStale === undefined ? playersState?.leaders ?? playersState
        : { stale: playersState.snapshotStale, updatedAt: playersState.updatedAt };
      const split = splitByConference(standingsState?.value ?? []);
      const todayGames = (calendarState?.value ?? []).filter(
        (game) => getItalianDate(new Date(game.dateTimeUtc)) === today
      );
      const upcomingGames = (calendarState?.value ?? []).filter((game) => game.status === "scheduled").slice(0, 6);
      const featuredGame = todayGames.find((game) => game.status === "live") ?? upcomingGames[0] ?? todayGames[0] ?? null;
      const homeSpotlightMode = getHomeSpotlightMode();
      const updatedAt = getOldestUpdatedAt(
        [standingsState?.updatedAt, calendarState?.updatedAt, leaders?.updatedAt].filter(
          (value): value is string => Boolean(value)
        )
      );

      const section = (state: { updatedAt: string; stale: boolean } | null) =>
        state ? { updatedAt: state.updatedAt, stale: state.stale } : null;
      const partial = !calendarState || calendarState.partial || !standingsState || !playersState;
      return toEnvelope(
        {
          season: getCurrentSeason(),
          homeSpotlightMode,
          todayGames,
          upcomingGames,
          featuredGame,
          conferenceLeaders: {
            east: split.east[0] ?? null,
            west: split.west[0] ?? null
          },
          playerLeaders: buildLeaderCategories(qualified(playersState?.value ?? [], standingsState?.value ?? []), 5)
        },
        updatedAt,
        standingsResult.status === "rejected" ||
          calendarResult.status === "rejected" ||
          playersResult.status === "rejected" ||
          Boolean(standingsState?.stale || calendarState?.stale || leaders?.stale),
        [
          "site.api.espn.com/scoreboard",
          "cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json",
          "stats.nba.com/leaguestandings",
          "stats.nba.com/leaguedashplayerstats",
          "stats.nba.com/leagueleaders"
        ],
        {
          ...(partial ? { dataStatus: "partial" as const } : {}),
          sections: { games: section(calendarState), standings: section(standingsState), players: section(leaders) }
        }
      );
    }
  };
}
