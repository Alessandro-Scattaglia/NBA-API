import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { scheduled, shouldWriteJobState } from "./scheduled.js";

function scoreboard(status: number, score: number, clock: string) {
  return { scoreboard: { games: [{
    gameId: "0022600001",
    gameStatus: status,
    gameStatusText: status === 3 ? "Final" : "Q1",
    gameDateTimeUTC: "2026-11-18T01:00:00Z",
    period: 1,
    gameClock: clock,
    homeTeam: { teamId: 1610612738, teamTricode: "BOS", score },
    awayTeam: { teamId: 1610612747, teamTricode: "LAL", score: 90 }
  }] } };
}

function kvBinding() {
  const entries = new Map<string, string>();
  const puts: Array<{ key: string; value: string }> = [];
  return {
    puts,
    async get<T>(key: string) { return entries.has(key) ? JSON.parse(entries.get(key)!) as T : null; },
    async put(key: string, value: string) { entries.set(key, value); puts.push({ key, value }); }
  };
}

describe("scheduled live synchronization", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("retains sanitized failure and recovery across separate health requests", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-18T12:00:00Z"));
    const env = { NBA_CACHE: kvBinding(), NBA_REQUEST_RETRIES: "0" };
    const cron = { cron: "*/2 * * * *" };
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("private diagnostic detail")));
    await scheduled(cron, env);
    vi.advanceTimersByTime(120_000);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(
      String(url).includes("todaysScoreboard") ? scoreboard(2, 10, "9:00") : { events: [] }
    ))));
    await scheduled(cron, env);
    const response = await createApp(env).request("/api/health");
    const health = await response.text();
    expect(health).not.toContain("private diagnostic detail");
    expect(JSON.parse(health).refresh.live).toMatchObject({
      attempt: "2026-11-18T12:02:00.000Z",
      success: "2026-11-18T12:02:00.000Z",
      failure: "2026-11-18T12:00:00.000Z",
      lastFailureReason: "scoreboard"
    });
  });

  it("reports NBA degradation and recovers team stats without reloading successful datasets", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-18T12:00:00Z"));
    const kv = kvBinding();
    const env = { NBA_CACHE: kv, NBA_REQUEST_RETRIES: "0" };
    const cron = { cron: "*/2 * * * *" };
    const key = "refresh:2026-27:live";
    await kv.put(key, JSON.stringify({ teamsRetryAt: Date.now() }));
    let down = true;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("todaysScoreboard")) return new Response(null, { status: 403 });
      if (url.includes("leaguedashteamstats")) {
        if (down) return new Response(null, { status: 503 });
        return Response.json({ resultSets: [{ headers: ["TEAM_ID", "PTS"], rowSet: [[1610612746, 112]] }] });
      }
      return Response.json({ events: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    await scheduled(cron, env);
    expect(await kv.get(key)).toMatchObject({ warnings: expect.arrayContaining(["nba-live", "teams-http-503"]) });
    down = false;
    vi.advanceTimersByTime(1_800_000); // teams backoff is 30m
    await scheduled(cron, env);
    expect(await kv.get(key)).toMatchObject({ success: new Date().toISOString(), warnings: ["nba-live"] });
    expect(fetcher.mock.calls.some(([url]) => /leaguestandings|playerindex/.test(String(url)))).toBe(false);
  });

  it("does not write repeated polling or clock-only changes and persists score at the five-minute interval", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-18T12:00:00Z"));
    const kv = kvBinding();
    let current = scoreboard(2, 10, "10:00");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("todaysScoreboard")) return new Response(JSON.stringify(current));
      if (url.includes("scoreboardv2")) return new Response(JSON.stringify({ resultSets: [] }));
      if (url.includes("scheduleleaguev2")) return new Response(JSON.stringify({ leagueSchedule: { gameDates: [] } }));
      if (url.includes("scoreboard?")) return new Response(JSON.stringify({ events: [] }));
      return new Response(JSON.stringify({ resultSets: [] }));
    }));

    await scheduled({ cron: "*/2 * * * *" }, { NBA_CACHE: kv as never, NBA_REQUEST_RETRIES: "0" });
    expect(kv.puts.filter((item) => item.key.startsWith("today-games:")).length).toBe(1);
    const firstSnapshot = JSON.parse(kv.puts.find((item) => item.key.startsWith("today-games:"))!.value);
    expect(firstSnapshot.updatedAt).toBeTruthy();

    vi.advanceTimersByTime(2 * 60_000);
    current = scoreboard(2, 10, "9:00");
    await scheduled({ cron: "*/2 * * * *" }, { NBA_CACHE: kv as never, NBA_REQUEST_RETRIES: "0" });
    expect(kv.puts.filter((item) => item.key.startsWith("today-games:")).length).toBe(1);

    vi.advanceTimersByTime(2 * 60_000);
    current = scoreboard(2, 11, "8:00");
    await scheduled({ cron: "*/2 * * * *" }, { NBA_CACHE: kv as never, NBA_REQUEST_RETRIES: "0" });
    expect(kv.puts.filter((item) => item.key.startsWith("today-games:")).length).toBe(1);

    vi.advanceTimersByTime(2 * 60_000);
    await scheduled({ cron: "*/2 * * * *" }, { NBA_CACHE: kv as never, NBA_REQUEST_RETRIES: "0" });
    expect(kv.puts.filter((item) => item.key.startsWith("today-games:")).length).toBe(1);
    vi.advanceTimersByTime(4 * 60_000);
    await scheduled({ cron: "*/2 * * * *" }, { NBA_CACHE: kv as never, NBA_REQUEST_RETRIES: "0" });
    expect(kv.puts.filter((item) => item.key.startsWith("today-games:")).length).toBe(2);
  });

  it("persists a final game immediately and does not rewrite unchanged derived datasets", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-18T12:00:00Z"));
    const kv = kvBinding();
    let current = scoreboard(2, 10, "10:00");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("todaysScoreboard")) return new Response(JSON.stringify(current));
      if (url.includes("scoreboardv2")) return new Response(JSON.stringify({ resultSets: [] }));
      if (url.includes("scheduleleaguev2")) return new Response(JSON.stringify({ leagueSchedule: { gameDates: [] } }));
      if (url.includes("scoreboard?")) return new Response(JSON.stringify({ events: [] }));
      return new Response(JSON.stringify({ resultSets: [] }));
    }));

    await scheduled({ cron: "*/2 * * * *" }, { NBA_CACHE: kv as never, NBA_REQUEST_RETRIES: "0" });
    const beforeFinal = kv.puts.length;
    vi.advanceTimersByTime(2 * 60_000);
    current = scoreboard(3, 110, "0:00");
    await scheduled({ cron: "*/2 * * * *" }, { NBA_CACHE: kv as never, NBA_REQUEST_RETRIES: "0" });
    expect(kv.puts.filter((item) => item.key.startsWith("today-games:")).length).toBe(2);
    expect(kv.puts.length).toBeGreaterThanOrEqual(beforeFinal + 1);
    const derived = kv.puts.filter((item) => /standings-dataset|team-stats-dataset|players-catalog/.test(item.key));
    expect(new Set(derived.map((item) => item.key)).size).toBe(derived.length);
  });
});

describe("shouldWriteJobState KV throttling", () => {
  const base = { attempt: "2026-12-23T12:00:00.000Z", success: "2026-12-23T12:00:00.000Z" };
  it("skips unchanged success two minutes later", () => {
    expect(shouldWriteJobState(base, { ...base, attempt: "2026-12-23T12:02:00.000Z", success: "2026-12-23T12:02:00.000Z" })).toBe(false);
  });
  it("writes on failure, signature change and heartbeat", () => {
    expect(shouldWriteJobState(base, { ...base, attempt: "2026-12-23T12:02:00.000Z", failure: "2026-12-23T12:02:00.000Z", error: "live-source" })).toBe(true);
    expect(shouldWriteJobState(base, { ...base, attempt: "2026-12-23T12:02:00.000Z", signature: "abc" })).toBe(true);
    expect(shouldWriteJobState(base, { ...base, attempt: "2026-12-23T12:31:00.000Z", success: "2026-12-23T12:31:00.000Z" })).toBe(false);
    expect(shouldWriteJobState(base, { ...base, attempt: "2026-12-23T13:01:00.000Z", success: "2026-12-23T13:01:00.000Z" })).toBe(true);
    expect(shouldWriteJobState({ ...base, teamsRetryAt: 1 }, { ...base, attempt: "2026-12-23T12:02:00.000Z", teamsRetryAt: 2 })).toBe(false);
    expect(shouldWriteJobState(undefined, base)).toBe(true);
  });
});
