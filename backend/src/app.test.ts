import { afterEach, describe, expect, it, vi } from "vitest";
import app from "./app.js";
import type { WorkerEnv } from "./config/env.js";

describe("Worker request cache", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reuses cached data across requests and registers background work", async () => {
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
    const env: WorkerEnv = { NBA_REQUEST_RETRIES: "0" };
    const waitUntil = vi.fn();
    const context = { waitUntil, passThroughOnException: vi.fn(), props: {} };
    const url = "https://worker.test/api/calendar?from=2026-11-18&to=2026-11-18";

    expect((await app.fetch(new Request(url), env, context)).status).toBe(200);
    const firstCalls = providerFetch.mock.calls.length;
    expect(firstCalls).toBeGreaterThan(0);
    expect((await app.fetch(new Request(url), env, context)).status).toBe(200);
    expect(providerFetch).toHaveBeenCalledTimes(firstCalls);
    expect(waitUntil).toHaveBeenCalledTimes(2);

    await app.fetch(new Request(url), { ...env }, context);
    expect(providerFetch.mock.calls.length).toBeGreaterThan(firstCalls);
  });
});
