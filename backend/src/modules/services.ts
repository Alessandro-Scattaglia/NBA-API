import { MemoryCache } from "../cache/memoryCache.js";
import { createNbaApiClient, type NbaApiClient } from "../nba-client/client.js";
import type { RuntimeEnv } from "../config/env.js";
import { createCalendarService } from "./calendar/service.js";
import { createGamesService } from "./games/service.js";
import { createHomeService } from "./home/service.js";
import { createInsightsService } from "./insights/service.js";
import { createLeadersService } from "./leaders/service.js";
import { createPlayoffsService } from "./playoffs/service.js";
import { createPlayersService } from "./players/service.js";
import { createStandingsService } from "./standings/service.js";
import { createTeamsService } from "./teams/service.js";
import { createRefreshService } from "./refresh/service.js";

export interface AppServices {
  client: NbaApiClient;
  home: ReturnType<typeof createHomeService>;
  insights: ReturnType<typeof createInsightsService>;
  teams: ReturnType<typeof createTeamsService>;
  players: ReturnType<typeof createPlayersService>;
  standings: ReturnType<typeof createStandingsService>;
  playoffs: ReturnType<typeof createPlayoffsService>;
  calendar: ReturnType<typeof createCalendarService>;
  games: ReturnType<typeof createGamesService>;
  leaders: ReturnType<typeof createLeadersService>;
  refresh: ReturnType<typeof createRefreshService>;
  cache: MemoryCache;
}

export function createServices(runtimeEnv?: RuntimeEnv, client: NbaApiClient = createNbaApiClient(fetch, runtimeEnv), allowKvPut = false): AppServices {
  // Services/cache are per-request (see app.ts), so cross-request reuse
  // goes through KV: HTTP requests persist dataset/profile entries so a
  // cold isolate serves them from KV instead of re-running ~13s of
  // provider calls. Live/game-detail keys are excluded (30s TTL would
  // burn the KV free-plan write quota during games; cron owns them).
  // Signature dedup in MemoryCache writes only actual changes, and the
  // standings gate still refuses form-less snapshots, so HTTP writes
  // cannot clobber a complete cron snapshot with a degraded one.
  // Worst case at this site's traffic: a few hundred writes/day, below
  // the 1,000/day free-plan quota. Cron writes everything.
  const serviceCache = new MemoryCache(runtimeEnv?.cache, allowKvPut
    ? { allowKvPut: true, reportDatasetWriteFailures: true }
    : {
        allowKvPut: true,
        kvPutKeyFilter: (key) =>
          !key.startsWith("today-games:") &&
          !key.startsWith("game-detail:") &&
          !key.startsWith("manual-refresh:")
      });
  const deps = {
    client,
    cache: serviceCache,
    runtimeEnv,
    allowKvPut
  };

  return {
    client,
    home: createHomeService(deps),
    insights: createInsightsService(deps),
    teams: createTeamsService(deps),
    players: createPlayersService(deps),
    standings: createStandingsService(deps),
    playoffs: createPlayoffsService(deps),
    calendar: createCalendarService(deps),
    games: createGamesService(deps),
    leaders: createLeadersService(deps),
    refresh: createRefreshService(deps),
    cache: serviceCache
  };
}
