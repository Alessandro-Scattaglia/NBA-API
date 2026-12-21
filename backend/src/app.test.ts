import { afterEach, describe, expect, it, vi } from "vitest";
import app, { createApp } from "./app.js";
import type { WorkerEnv } from "./config/env.js";
import { createServices } from "./modules/services.js";

describe("Worker request cache", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reuses KV-cached data across per-request service instances and registers background work", async () => {
    const providerFetch = vi.fn(async (input: RequestInfo | URL) => {
      const payload = String(input).includes("scheduleleaguev2")
        ? { leagueSchedule: { gameDates: [{ games: [{
          gameId: "cached-game", gameDateTimeUTC: "2026-11-18T18:00:00Z", gameStatus: 3,
          homeTeam: { teamId: 1610612738, score: 100 }, awayTeam: { teamId: 1610612747, score: 90 }
        }] }] } }
        : { events: [] };
      return new Response(JSON.stringify(payload));
    });
    vi.stubGlobal("fetch", providerFetch);
    const kvValues = new Map<string, string>();
    const kv = {
      async get<T>(key: string) { return kvValues.has(key) ? JSON.parse(kvValues.get(key) as string) as T : null; },
      async put(key: string, value: string) { kvValues.set(key, value); }
    };
    const env: WorkerEnv = { NBA_REQUEST_RETRIES: "0", NBA_CACHE: kv as never };
    const waitUntil = vi.fn();
    const context = { waitUntil, passThroughOnException: vi.fn(), props: {} };
    const url = "https://worker.test/api/calendar?from=2026-11-18&to=2026-11-18";

    expect((await app.fetch(new Request(url), env, context)).status).toBe(200);
    const firstCalls = providerFetch.mock.calls.length;
    expect(firstCalls).toBeGreaterThan(0);
    expect((await app.fetch(new Request(url), env, context)).status).toBe(200);
    expect(providerFetch).toHaveBeenCalledTimes(firstCalls);
    expect(waitUntil).toHaveBeenCalledTimes(2);

    // A different env object (new isolate) still reuses the KV snapshot:
    // no provider calls, and no fetch promise shared across requests.
    await app.fetch(new Request(url), { ...env }, context);
    expect(providerFetch).toHaveBeenCalledTimes(firstCalls);
  });
});

describe("unavailable provider data", () => {
  it("returns explicit errors instead of empty or synthetic datasets", async () => {
    const services = createServices();
    vi.spyOn(services.teams, "getTeams").mockRejectedValue(new Error("provider unavailable"));
    vi.spyOn(services.teams, "getTeamDetail").mockRejectedValue(new Error("provider unavailable"));
    vi.spyOn(services.players, "getPlayers").mockRejectedValue(new Error("provider unavailable"));
    vi.spyOn(services.standings, "getStandings").mockRejectedValue(new Error("provider unavailable"));
    vi.spyOn(services.playoffs, "getPlayoffs").mockRejectedValue(new Error("provider unavailable"));
    vi.spyOn(services.calendar, "getCalendar").mockRejectedValue(new Error("provider unavailable"));
    vi.spyOn(services.leaders, "getLeaders").mockRejectedValue(new Error("provider unavailable"));
    const api = createApp({}, services);
    const context = { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} };
    const cases = [
      ["/api/teams", "Team data is temporarily unavailable."],
      ["/api/teams/1610612755", "Team detail is temporarily unavailable."],
      ["/api/players", "Player data is temporarily unavailable."],
      ["/api/standings", "Standings data is temporarily unavailable."],
      ["/api/playoffs", "Playoff data is temporarily unavailable."],
      ["/api/calendar", "Calendar data is temporarily unavailable."],
      ["/api/leaders", "Leader data is temporarily unavailable."]
    ] as const;

    for (const [path, error] of cases) {
      const response = await api.fetch(new Request(`https://worker.test${path}`), {}, context);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(path === "/api/calendar" ? { error, code: "CALENDAR_NO_USABLE_SNAPSHOT" } : { error });
    }
  });
});
