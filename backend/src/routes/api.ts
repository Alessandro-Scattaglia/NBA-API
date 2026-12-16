import { Hono } from "hono";
import { z } from "zod";
import { getCurrentSeason } from "../config/season.js";
import { buildApiMeta, requireValidSeason, seasonQuerySchema } from "./season.js";
import type { AppServices } from "../modules/services.js";
import { getProviderHealth } from "../monitoring/providerHealth.js";

const idParamSchema = z.coerce.number().int().positive();
const playersQuerySchema = z.object({
  search: z.string().optional(),
  teamId: z.coerce.number().int().positive().optional(),
  position: z.string().optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(50).optional()
});
const calendarQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  teamId: z.coerce.number().int().positive().optional(),
  status: z.enum(["scheduled", "live", "final"]).optional(),
  phase: z.enum(["preseason", "regular-season", "play-in", "playoffs", "other"]).optional()
});
const leadersQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(20).optional()
});

function isClientError(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500;
}

function logProviderFailure(route: string, error: unknown) {
  const message = error instanceof Error ? error.message : "Unknown error";
  console.warn(`[api] ${route} unavailable: ${message}`);
}

function parseWithSchema<T>(schema: z.ZodType<T>, value: unknown) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const error = new Error(parsed.error.issues.map((issue) => issue.message).join(", "));
    (error as Error & { status?: number }).status = 400;
    throw error;
  }

  return parsed.data;
}

export function createApiRouter(services: AppServices) {
  const router = new Hono();

  // Let browsers reuse GET responses briefly instead of refetching on
  // every navigation; stale-while-revalidate keeps perceived latency low
  // while data refreshes in the background. Profiles change slowly.
  router.use("*", async (c, next) => {
    await next();
    if (c.req.method === "GET" && c.res.status === 200 && !c.req.path.endsWith("/health")) {
      const isProfile = /\/(teams|players)\/\d+$/.test(c.req.path);
      c.header(
        "Cache-Control",
        isProfile
          ? "public, max-age=300, stale-while-revalidate=1800"
          : "public, max-age=15, stale-while-revalidate=60"
      );
    }
  });

  router.get("/health", (c) => {
    const season = getCurrentSeason();

    return c.json({
      ok: true,
      app: "nba-api-local",
      version: "1.0.0",
      timestamp: new Date().toISOString(),
      season,
      seasonPhase: "regular-season",
      status: "online",
      cache: services.cache.getStats(),
      providers: getProviderHealth(),
      source: "local-nba-data"
    });
  });

  router.get("/seasons", (c) => {
    const season = getCurrentSeason();

    return c.json({
      data: {
        current: season,
        supported: [season],
        phase: "regular-season",
        timestamp: new Date().toISOString()
      },
      meta: buildApiMeta(season, false)
    });
  });

  router.get("/seasons/current", (c) => {
    const season = getCurrentSeason();

    return c.json({
      data: {
        season,
        phase: "regular-season",
        timestamp: new Date().toISOString()
      },
      meta: buildApiMeta(season, false)
    });
  });

  router.get("/home", async (c) => {
    try {
      return c.json(await services.home.getHome());
    } catch (error) {
      throw error;
    }
  });

  router.post("/refresh", async (c) => {
    const result = await services.refresh.request();
    if (result.task) {
      c.executionCtx.waitUntil(result.task.catch(() => undefined));
    }

    if (result.status === "cooldown") {
      return c.json({
        data: { status: result.status, remainingSeconds: result.remainingSeconds },
        meta: buildApiMeta(getCurrentSeason(), false)
      }, 429);
    }

    return c.json({
      data: { status: result.status },
      meta: buildApiMeta(getCurrentSeason(), false)
    }, result.status === "accepted" ? 202 : 200);
  });

  router.get("/insights", async (c) => {
    return c.json(await services.insights.getInsights());
  });

  router.get("/teams", async (c) => {
    try {
      const seasonValue = requireValidSeason(c.req.query("season"));
      if (seasonValue) {
        void seasonValue;
      }
      return c.json(await services.teams.getTeams());
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      logProviderFailure("/teams", error);
      return c.json({ error: "Team data is temporarily unavailable." }, 503);
    }
  });

  router.get("/teams/:teamId", async (c) => {
    let teamId: number | undefined;

    try {
      teamId = parseWithSchema(idParamSchema, c.req.param("teamId"));
      return c.json(await services.teams.getTeamDetail(teamId));
    } catch (error) {
      if (isClientError(error) || teamId === undefined) {
        throw error;
      }

      logProviderFailure("/teams/:teamId", error);
      return c.json({ error: "Team detail is temporarily unavailable." }, 503);
    }
  });

  router.get("/players", async (c) => {
    let filters: z.infer<typeof playersQuerySchema> | undefined;

    try {
      requireValidSeason(c.req.query("season"));
      filters = parseWithSchema(playersQuerySchema, c.req.query());
      return c.json(await services.players.getPlayers(filters));
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      logProviderFailure("/players", error);
      return c.json({ error: "Player data is temporarily unavailable." }, 503);
    }
  });

  router.get("/players/:playerId", async (c) => {
    let playerId: number | undefined;

    try {
      playerId = parseWithSchema(idParamSchema, c.req.param("playerId"));
      return c.json(await services.players.getPlayerDetail(playerId));
    } catch (error) {
      throw error;
    }
  });

  router.get("/standings", async (c) => {
    try {
      requireValidSeason(c.req.query("season"));
      return c.json(await services.standings.getStandings());
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      logProviderFailure("/standings", error);
      return c.json({ error: "Standings data is temporarily unavailable." }, 503);
    }
  });

  router.get("/playoffs", async (c) => {
    try {
      requireValidSeason(c.req.query("season"));
      return c.json(await services.playoffs.getPlayoffs());
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      logProviderFailure("/playoffs", error);
      return c.json({ error: "Playoff data is temporarily unavailable." }, 503);
    }
  });

  router.get("/calendar", async (c) => {
    let filters: z.infer<typeof calendarQuerySchema> | undefined;

    try {
      requireValidSeason(c.req.query("season"));
      filters = parseWithSchema(calendarQuerySchema, c.req.query());
      return c.json(await services.calendar.getCalendar(filters));
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      logProviderFailure("/calendar", error);
      return c.json({ error: "Calendar data is temporarily unavailable." }, 503);
    }
  });

  router.get("/games/:gameId", async (c) => {
    try {
      return c.json(await services.games.getGameDetail(c.req.param("gameId")));
    } catch (error) {
      throw error;
    }
  });

  router.get("/leaders", async (c) => {
    let query: z.infer<typeof leadersQuerySchema> | undefined;

    try {
      requireValidSeason(c.req.query("season"));
      query = parseWithSchema(leadersQuerySchema, c.req.query());
      return c.json(await services.leaders.getLeaders(query.limit));
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }

      logProviderFailure("/leaders", error);
      return c.json({ error: "Leader data is temporarily unavailable." }, 503);
    }
  });

  return router;
}
