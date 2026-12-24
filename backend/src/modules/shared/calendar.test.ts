import { afterEach, describe, expect, it, vi } from "vitest";
import { createNbaApiClient } from "../../nba-client/client.js";
import { MemoryCache } from "../../cache/memoryCache.js";
import { seasonEndDate, seasonStartDate } from "../../config/season.js";
import { loadCalendarRange, loadRecentGames, splitRangeIntoMonthlyChunks } from "./datasets.js";

describe("calendar provider merge", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("keeps still-valid recent games across Italian midnight when the provider fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T22:58:00Z"));
    const client = createNbaApiClient();
    const fetch = vi.spyOn(client, "getGamesSchedule").mockResolvedValue({ data: [
      ...["2026-11-24", "2026-11-29"].map((date) => ({
        id: date, date: `${date}T20:00:00Z`, competitions: [{
          date: `${date}T20:00:00Z`, competitors: [
            { homeAway: "home", team: { abbreviation: "BOS" }, score: "100" },
            { homeAway: "away", team: { abbreviation: "LAL" }, score: "90" }
          ], status: { type: { state: "post", description: "Final" } }
        }]
      }))
    ] });
    const cache = new MemoryCache();
    expect(await loadRecentGames({ client, cache }, 7)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    fetch.mockRejectedValue(new Error("503"));
    const games = await loadRecentGames({ client, cache }, 7);
    await cache.waitForRefreshes();
    expect(games.map((game) => game.gameId)).toEqual(["2026-11-29"]);
    expect(fetch).toHaveBeenLastCalledWith("2026-11-25", "2026-12-01");
  });

  it("caches exactly seven Italian calendar days in memory, deduplicates loads and preserves stale data", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T23:30:00Z"));
    const client = createNbaApiClient();
    const event = (id: string, date: string) => ({
      id, date, competitions: [{ date, competitors: [
        { homeAway: "home", team: { abbreviation: "BOS" }, score: "100" },
        { homeAway: "away", team: { abbreviation: "LAL" }, score: "90" }
      ], status: { type: { state: "post", description: "Final" } } }]
    });
    const fetch = vi.spyOn(client, "getGamesSchedule").mockResolvedValue({ data: [
      event("outside", "2026-11-24T20:00:00Z"),
      event("inside", "2026-11-24T23:30:00Z")
    ] });
    const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn().mockResolvedValue(undefined) };
    const cache = new MemoryCache(kv, true);
    const [first, second] = await Promise.all([
      loadRecentGames({ client, cache }, 7), loadRecentGames({ client, cache }, 7)
    ]);
    expect(first.map((game) => game.gameId)).toEqual(["inside"]);
    expect(second).toEqual(first);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("2026-11-25", "2026-12-01");
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);
    fetch.mockRejectedValue(new Error("503"));
    expect(await loadRecentGames({ client, cache }, 7)).toEqual(first);
    await cache.waitForRefreshes();
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("returns ESPN data within two seconds when NBA enrichment is slow", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const client = createNbaApiClient();
    client.getEspnScoreboardByDate = vi.fn().mockResolvedValue({
      events: [{
        id: "fast-espn",
        date: "2026-11-18T18:00:00Z",
        competitions: [{ date: "2026-11-18T18:00:00Z", competitors: [
          { homeAway: "home", team: { abbreviation: "BOS" }, score: "100" },
          { homeAway: "away", team: { abbreviation: "LAL" }, score: "90" }
        ], status: { type: { state: "post", description: "Final" } } }]
      }]
    });
    let completeSnapshot!: (value: unknown) => void;
    vi.spyOn(client, "getScheduleSnapshot").mockImplementation(() => new Promise((resolve) => { completeSnapshot = resolve; }));
    const cache = new MemoryCache();
    const request = loadCalendarRange({ client, cache }, "2026-11-18", "2026-11-18");
    const finished = vi.fn();
    void request.then(finished);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const state = await request;

    expect(state.value[0]?.gameId).toBe("fast-espn");
    expect(state.value[0]?.homeTeam.score).toBe(100);
    expect(state.stale).toBe(false); // complete ESPN base: slow CDN enrichment is not partial
    completeSnapshot({ leagueSchedule: { gameDates: [{ games: [{
      gameId: "nba-late", gameDateTimeUTC: "2026-11-18T18:00:00Z", gameStatus: 3,
      homeTeam: { teamId: 1610612738, score: 100 }, awayTeam: { teamId: 1610612747, score: 90 }
    }] }] } });
    await cache.waitForRefreshes();
    expect((await cache.getCached("schedule-snapshot-games:2026-27:v2"))?.value).toBeTruthy();
    await loadCalendarRange({ client, cache }, "2026-11-18", "2026-11-18");
    await cache.waitForRefreshes();
    const recovered = await loadCalendarRange({ client, cache }, "2026-11-18", "2026-11-18");
    expect(recovered.stale).toBe(false);
    expect(recovered.value[0]?.homeTeam.score).toBe(100);
  });

  it("rejects failed sources instead of caching a false empty calendar", async () => {
    const client = createNbaApiClient();
    client.getEspnScoreboardByDate = vi.fn().mockRejectedValue(new Error("ESPN unavailable"));
    vi.spyOn(client, "getScheduleSnapshot").mockRejectedValue(new Error("NBA unavailable"));
    await expect(loadCalendarRange({ client, cache: new MemoryCache() }, "2026-11-18", "2026-11-18"))
      .rejects.toThrow("All calendar sources failed");
  });

  it("assigns games to the Italian calendar date in Europe/Rome", async () => {
    const game = (id: string, date: string, home: string, away: string) => ({
      id,
      date,
      competitions: [{ date, competitors: [
        { homeAway: "home", team: { abbreviation: home } },
        { homeAway: "away", team: { abbreviation: away } }
      ], status: { type: { state: "pre", description: "Scheduled" } } }]
    });
    const client = {
      getGamesSchedule: async () => ({ data: [
        game("italy-date-18", "2026-11-18T22:00:00Z", "BOS", "LAL"),
        game("italy-date-19", "2026-11-18T23:00:00Z", "CHI", "NY")
      ] }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [] } })
    } as never;

    const cache = new MemoryCache();
    const day18 = await loadCalendarRange({ client, cache }, "2026-11-18", "2026-11-18");
    const day19 = await loadCalendarRange({ client, cache }, "2026-11-19", "2026-11-19");

    expect(day18.value.map((game) => game.gameId)).toEqual(["italy-date-18"]);
    expect(day19.value.map((game) => game.gameId)).toEqual(["italy-date-19"]);
    expect(day19.value[0]?.canonicalId).toBe("game:2026-11-18:NYK:CHI");
  });

  it("splits a season range into monthly ESPN chunks", () => {
    const chunks = splitRangeIntoMonthlyChunks(seasonStartDate("2026-27"), seasonEndDate("2026-27"));
    expect(chunks).toHaveLength(10);
    expect(chunks[0]).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(chunks.at(-1)).toEqual({ from: "2027-07-01", to: "2027-07-31" });
  });

  it("serves the full-season calendar from the schedule snapshot without a day-by-day ESPN fan-out", async () => {
    const getGamesSchedule = vi.fn().mockRejectedValue(new Error("must not fan out"));
    const client = {
      getGamesSchedule,
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [
        { gameDate: "2026-10-20", games: [{ gameId: "cdn-oct", gameDateTimeUTC: "2026-10-20T23:00:00Z", gameStatus: 3, gameStatusText: "Final", homeTeam: { teamId: 1610612738, score: 110 }, awayTeam: { teamId: 1610612747, score: 100 } }] },
        { gameDate: "2027-04-10", games: [{ gameId: "cdn-apr", gameDateTimeUTC: "2027-04-10T23:00:00Z", gameStatus: 1, homeTeam: { teamId: 1610612738 }, awayTeam: { teamId: 1610612747 } }] }
      ] } })
    } as never;
    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, seasonStartDate("2026-27"), seasonEndDate("2026-27"));
    expect(getGamesSchedule).not.toHaveBeenCalled();
    expect(state.value.map((game) => game.gameId)).toEqual(["cdn-oct", "cdn-apr"]);
    expect(state.stale).toBe(true); // ESPN chunks missing: partial, declared stale, not 503
  });

  it("uses the full December chunk on an unfiltered request and preserves its timestamp", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    const cache = new MemoryCache();
    const updatedAt = "2026-12-20T08:00:00Z";
    await cache.set("espn-calendar:v2:2026-12-01:2026-12-31", [{
      gameId: "future", dateTimeUtc: "2026-12-30T12:00:00Z",
      homeTeam: { teamId: 1 }, awayTeam: { teamId: 2 }
    }], 0, updatedAt);
    const client = { getScheduleSnapshot: vi.fn().mockRejectedValue(new Error("down")) } as never;
    const result = await loadCalendarRange({ client, cache });
    expect(result.value.map(game => game.gameId)).toEqual(["future"]);
    expect(result.updatedAt).toBe(updatedAt);
    expect(result.stale).toBe(true);
    expect(cache.getStats().keys).toContain("calendar:v8:2026-10-01:2027-07-31");
  });

  it("refreshes exactly one monthly ESPN chunk on a forced full-season refresh", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    const calls: Array<[string, string]> = [];
    const client = {
      getGamesSchedule: async (from: string, to: string) => {
        calls.push([from, to]);
        return { data: [{
          id: "espn-dec", date: "2026-12-15T20:00:00Z",
          competitions: [{ date: "2026-12-15T20:00:00Z", competitors: [
            { homeAway: "home", team: { abbreviation: "BOS" }, score: "100" },
            { homeAway: "away", team: { abbreviation: "LAL" }, score: "90" }
          ], status: { type: { state: "post", description: "Final" } } }]
        }] };
      },
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [] } })
    } as never;
    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, seasonStartDate("2026-27"), seasonEndDate("2026-27"), true);
    expect(calls).toEqual([["2026-12-01", "2026-12-31"]]);
    expect(state.value.map((game) => game.gameId)).toContain("espn-dec");
  });

  it("serves the previous full-season snapshot as stale instead of failing when providers are down", async () => {
    const cache = new MemoryCache();
    const key = `calendar:v8:${seasonStartDate("2026-27")}:${seasonEndDate("2026-27")}`;
    await cache.set(key, { games: [{
      gameId: "previous", canonicalId: "game:2026-12-15:BOS:LAL", gameCode: null,
      dateTimeUtc: "2026-12-15T20:00:00Z", dateLabel: "", status: "final", statusText: "Final",
      phase: "regular-season", arena: null, nationalTv: [], clock: null, period: null,
      homeTeam: { teamId: 1610612738, name: "Boston Celtics", code: "BOS", logo: "", score: 100, record: null },
      awayTeam: { teamId: 1610612747, name: "Los Angeles Lakers", code: "LAL", logo: "", score: 90, record: null }
    }], partial: false }, 0, "2026-12-15T20:00:00Z");
    const client = {
      getGamesSchedule: async () => { throw new Error("ESPN down"); },
      getScheduleSnapshot: async () => { throw new Error("CDN down"); }
    } as never;
    const state = await loadCalendarRange({ client, cache }, seasonStartDate("2026-27"), seasonEndDate("2026-27"));
    expect(state.value.map((game) => game.gameId)).toEqual(["previous"]);
    expect(state.stale).toBe(true);
    await cache.waitForRefreshes();
  });

  it("rejects a season with only out-of-chunk games", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    let requested: [string, string] | undefined;
    const client = {
      getGamesSchedule: async (from: string, to: string) => {
        requested = [from, to];
        return { data: [{
          id: "future-game",
          date: "2027-07-01T18:00:00Z",
          competitions: [{ date: "2027-07-01T18:00:00Z", competitors: [
            { homeAway: "home", team: { abbreviation: "BOS" } },
            { homeAway: "away", team: { abbreviation: "LAL" } }
          ], status: { type: { state: "pre", description: "Scheduled" } } }]
        }] };
      },
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [] } })
    } as never;

    await expect(loadCalendarRange({ client, cache: new MemoryCache() }, undefined, undefined, true))
      .rejects.toThrow("All calendar sources failed");
    expect(requested).toEqual(["2026-12-01", "2026-12-31"]);
  });

  it("maps ESPN abbreviated team codes", async () => {
    const client = {
      getGamesSchedule: async () => ({
        data: [{
          id: "espn-2",
          date: "2026-10-02T12:00:00Z",
          competitions: [{
            date: "2026-10-02T12:00:00Z",
            competitors: [
              { homeAway: "home", team: { abbreviation: "NY" } },
              { homeAway: "away", team: { abbreviation: "NO" } }
            ],
            status: { type: { state: "pre", description: "Scheduled" } }
          }]
        }]
      }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [] } })
    } as never;

    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, "2026-10-02", "2026-10-02");

    expect(state.value).toHaveLength(1);
    expect(state.value[0]?.homeTeam.code).toBe("NYK");
    expect(state.value[0]?.awayTeam.code).toBe("NOP");
  });

  it("uses ESPN as the primary calendar source", async () => {
    const client = {
      getGamesSchedule: async () => ({
        data: [{
          id: "espn-1",
          date: "2026-10-01T12:00:00Z",
          competitions: [{
            date: "2026-10-01T12:00:00Z",
            competitors: [
              { homeAway: "home", team: { abbreviation: "BOS" } },
              { homeAway: "away", team: { abbreviation: "LAL" } }
            ],
            status: { type: { state: "post", description: "Final" } }
          }]
        }]
      }),
      getScheduleSnapshot: async () => ({
        leagueSchedule: {
          gameDates: [{
            gameDate: "2026-10-01",
            games: [
              {
                gameId: "0022600001",
                gameDateTimeUTC: "2026-10-01T12:00:00Z",
                gameStatus: 3,
                gameStatusText: "Final",
                homeTeam: { teamId: 1610612738, teamTricode: "BOS", score: 90 },
                awayTeam: { teamId: 1610612747, teamTricode: "LAL", score: 98 }
              },
              {
                gameId: "0022600002",
                gameDateTimeUTC: "2026-10-01T14:00:00Z",
                gameStatus: 1,
                gameStatusText: "7:00 PM ET",
                homeTeam: { teamId: 1610612741, teamTricode: "CHI" },
                awayTeam: { teamId: 1610612738, teamTricode: "BOS" }
              }
            ]
          }]
        }
      })
    } as never;

    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, "2026-10-01", "2026-10-01");
    expect(state.value).toHaveLength(2);
    expect(new Set(state.value.map((game) => game.gameId)).size).toBe(2);
    expect(state.value.map((game) => game.gameId)).toContain("espn-1");
    expect(state.value.every((game) => game.canonicalId?.startsWith("game:"))).toBe(true);
    expect(state.value.find((game) => game.gameId === "espn-1")?.homeTeam.score).toBe(90);
    expect(state.value.find((game) => game.gameId === "espn-1")?.awayTeam.score).toBe(98);
    expect(state.value.find((game) => game.gameId === "0022600002")?.status).toBe("scheduled");
  });

  it("uses a new cache namespace after calendar data source changes", async () => {
    const cache = new MemoryCache();
    const client = {
      getGamesSchedule: async () => ({
        data: [{
          id: "espn-cache-key",
          date: "2026-10-03T12:00:00Z",
          competitions: [{
            date: "2026-10-03T12:00:00Z",
            competitors: [
              { homeAway: "home", team: { abbreviation: "BOS" } },
              { homeAway: "away", team: { abbreviation: "LAL" } }
            ],
            status: { type: { state: "post", description: "Final" } }
          }]
        }]
      }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [] } })
    } as never;

    await loadCalendarRange({ client, cache }, "2026-10-03", "2026-10-03");

    expect(cache.getStats().keys.some((key) => key.startsWith("calendar:v8:"))).toBe(true);
  });

  it("merges providers by team IDs even when their codes differ", async () => {
    const client = {
      getGamesSchedule: async () => ({ data: [{ id: "espn-id-match", date: "2026-10-04T18:00:00Z", competitions: [{ date: "2026-10-04T18:00:00Z", competitors: [{ homeAway: "home", team: { abbreviation: "NY" } }, { homeAway: "away", team: { abbreviation: "NO" } }], status: { type: { state: "pre", description: "Scheduled" } } }] }] }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [{ gameDate: "2026-10-04", games: [{ gameId: "nba-id-match", gameDateTimeUTC: "2026-10-04T18:00:00Z", gameStatus: 3, gameStatusText: "Final", homeTeam: { teamId: 1610612752, score: 101 }, awayTeam: { teamId: 1610612740, score: 99 } }] }] } })
    } as never;

    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, "2026-10-04", "2026-10-04");

    expect(state.value).toHaveLength(1);
    expect(state.value[0]?.status).toBe("final");
    expect(state.value[0]?.homeTeam.score).toBe(101);
    expect(state.value[0]?.awayTeam.score).toBe(99);
  });

  it("keeps different games separate and uses the calendar date for UTC offsets", async () => {
    const client = {
      getGamesSchedule: async () => ({ data: [
        { id: "espn-same-date", date: "2026-10-05T22:30:00Z", competitions: [{ date: "2026-10-05T22:30:00Z", competitors: [{ homeAway: "home", team: { abbreviation: "BOS" } }, { homeAway: "away", team: { abbreviation: "LAL" } }], status: { type: { state: "pre", description: "Scheduled" } } }] },
        { id: "espn-different-game", date: "2026-10-05T22:30:00Z", competitions: [{ date: "2026-10-05T22:30:00Z", competitors: [{ homeAway: "home", team: { abbreviation: "CHI" } }, { homeAway: "away", team: { abbreviation: "NY" } }], status: { type: { state: "pre", description: "Scheduled" } } }] }
      ] }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [{ gameDate: "2026-10-06", games: [{ gameId: "nba-same-date", gameDateTimeUTC: "2026-10-05T23:30:00Z", gameStatus: 3, gameStatusText: "Final", homeTeam: { teamId: 1610612738, teamTricode: "BOS", score: 110 }, awayTeam: { teamId: 1610612747, teamTricode: "LAL", score: 105 } }] }] } })
    } as never;

    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, "2026-10-06", "2026-10-06");

    expect(state.value).toHaveLength(2);
    expect(state.value.find((game) => game.gameId === "espn-same-date")?.status).toBe("final");
    expect(state.value.find((game) => game.gameId === "espn-same-date")?.homeTeam.score).toBe(110);
    expect(state.value.find((game) => game.gameId === "espn-different-game")).toBeDefined();
  });

  it("prefers a final NBA snapshot over a live ESPN snapshot", async () => {
    const client = {
      getGamesSchedule: async () => ({ data: [{ id: "espn-live", date: "2026-10-07T18:00:00Z", competitions: [{ date: "2026-10-07T18:00:00Z", competitors: [{ homeAway: "home", team: { abbreviation: "BOS" }, score: "80" }, { homeAway: "away", team: { abbreviation: "LAL" }, score: "78" }], status: { type: { state: "in", description: "3rd Quarter" } } }] }] }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [{ gameDate: "2026-10-07", games: [{ gameId: "nba-final", gameDateTimeUTC: "2026-10-07T18:00:00Z", gameStatus: 3, gameStatusText: "Final", homeTeam: { teamId: 1610612738, score: 112 }, awayTeam: { teamId: 1610612747, score: 108 } }] }] } })
    } as never;

    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, "2026-10-07", "2026-10-07");

    expect(state.value[0]?.status).toBe("final");
    expect(state.value[0]?.homeTeam.score).toBe(112);
    expect(state.value[0]?.awayTeam.score).toBe(108);
  });

  it("uses NBA scores when ESPN marks final without complete scores", async () => {
    const client = {
      getGamesSchedule: async () => ({ data: [{ id: "espn-final-empty", date: "2026-10-09T18:00:00Z", competitions: [{ date: "2026-10-09T18:00:00Z", competitors: [{ homeAway: "home", team: { abbreviation: "BOS" } }, { homeAway: "away", team: { abbreviation: "LAL" } }], status: { type: { state: "post", description: "Final" } } }] }] }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [{ gameDate: "2026-10-09", games: [{ gameId: "nba-final-empty", gameDateTimeUTC: "2026-10-09T18:00:00Z", gameStatus: 3, gameStatusText: "Final", homeTeam: { teamId: 1610612738, score: 104 }, awayTeam: { teamId: 1610612747, score: 99 } }] }] } })
    } as never;

    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, "2026-10-09", "2026-10-09");

    expect(state.value).toHaveLength(1);
    expect(state.value[0]?.status).toBe("final");
    expect(state.value[0]?.homeTeam.score).toBe(104);
    expect(state.value[0]?.awayTeam.score).toBe(99);
  });

  it("keeps missing ESPN scores absent instead of converting them to zero", async () => {
    const client = {
      getGamesSchedule: async () => ({ data: [{ id: "espn-no-score", date: "2026-10-08T18:00:00Z", competitions: [{ date: "2026-10-08T18:00:00Z", competitors: [{ homeAway: "home", team: { abbreviation: "BOS" } }, { homeAway: "away", team: { abbreviation: "LAL" } }], status: { type: { state: "pre", description: "Scheduled" } } }] }] }),
      getScheduleSnapshot: async () => ({ leagueSchedule: { gameDates: [] } })
    } as never;

    const state = await loadCalendarRange({ client, cache: new MemoryCache() }, "2026-10-08", "2026-10-08");
    expect(state.value[0]?.status).toBe("scheduled");
    expect(state.value[0]?.homeTeam.score).toBeNull();
    expect(state.value[0]?.awayTeam.score).toBeNull();
  });
});
