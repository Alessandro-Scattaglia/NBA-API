import { describe, expect, it, vi } from "vitest";
import { MemoryCache } from "../../cache/memoryCache.js";
import { createNbaApiClient } from "../../nba-client/client.js";
import { TEAM_DIRECTORY } from "../../config/teams.js";
import type { GameSummary } from "../../types/dto/index.js";
import { buildScheduleFormByTeam, buildStandingsFromScheduleSnapshot, fillStandingsFormFromGames, loadStandings, mergePreviousStandingsForm } from "./datasets.js";

function game(
  index: number,
  homeTeamId: number,
  awayTeamId: number,
  homeScore: number | null,
  awayScore: number | null,
  status: GameSummary["status"],
  homeRecord: string,
  awayRecord: string
): GameSummary {
  const home = TEAM_DIRECTORY.find((team) => team.teamId === homeTeamId)!;
  const away = TEAM_DIRECTORY.find((team) => team.teamId === awayTeamId)!;
  return {
    gameId: `test-${index}`,
    gameCode: null,
    dateTimeUtc: new Date(Date.UTC(2026, 10, 1 + index)).toISOString(),
    dateLabel: "",
    status,
    statusText: status,
    phase: "regular-season",
    arena: null,
    nationalTv: [],
    clock: null,
    period: null,
    homeTeam: { teamId: home.teamId, name: home.name, code: home.code, logo: home.logo, score: homeScore, record: homeRecord },
    awayTeam: { teamId: away.teamId, name: away.name, code: away.code, logo: away.logo, score: awayScore, record: awayRecord }
  };
}

function completeSchedule() {
  const completed = Array.from({ length: 15 }, (_, index) => {
    const east = TEAM_DIRECTORY[index];
    const west = TEAM_DIRECTORY[index + 15];
    return game(index, east.teamId, west.teamId, 100 + index, 90, "final", "1-0", "0-1");
  });
  const future = Array.from({ length: 81 }, (_, round) =>
    Array.from({ length: 15 }, (_, index) =>
      game(100 + round * 15 + index, TEAM_DIRECTORY[index].teamId, TEAM_DIRECTORY[index + 15].teamId,
        null, null, "scheduled", "", "")
    )
  ).flat();
  return [...completed, ...future];
}

describe("standings schedule fallback", () => {
  it("rejects an empty snapshot instead of manufacturing 0-0 standings", () => {
    expect(buildStandingsFromScheduleSnapshot([])).toBeNull();
  });

  it("rejects partial team coverage and ignores postseason results", () => {
    expect(buildStandingsFromScheduleSnapshot(completeSchedule().slice(0, 10))).toBeNull();
    expect(buildStandingsFromScheduleSnapshot(completeSchedule().slice(0, 15))).toBeNull();
    expect(buildStandingsFromScheduleSnapshot(completeSchedule().map((match) => ({
      ...match, phase: "playoffs"
    })))).toBeNull();
  });

  it("preserves complete official standings when optional form enrichment fails", async () => {
    const client = createNbaApiClient();
    client.getEspnStandings = async () => null;
    vi.spyOn(client, "getLeagueStandings").mockResolvedValue({
      resultSets: [{ headers: ["TEAM_ID", "WINS", "LOSSES", "PlayoffRank"], rowSet:
        TEAM_DIRECTORY.map((team, index) => [team.teamId, index < 15 ? 10 : 5, index < 15 ? 5 : 10, TEAM_DIRECTORY.filter(t => t.conference === team.conference).indexOf(team) + 1]) }]
    });
    vi.spyOn(client, "getPlayoffPicture").mockRejectedValue(new Error("unavailable"));
    vi.spyOn(client, "getScheduleSnapshot").mockRejectedValue(new Error("unavailable"));
    const games = vi.spyOn(client, "getGamesSchedule").mockRejectedValue(new Error("unavailable"));
    const state = await loadStandings({ client, cache: new MemoryCache() });
    expect(state.value).toHaveLength(30);
    expect(state.value.every((row) => row.gamesPlayed === 15)).toBe(true);
    expect(client.getScheduleSnapshot).toHaveBeenCalledTimes(1);
    // Recent-results form enrichment is attempted before publishing "--".
    expect(games).toHaveBeenCalledTimes(1);
  });

  it("calculates records and ignores postponed games as played", () => {
    const schedule = [
      ...completeSchedule(),
      game(20, TEAM_DIRECTORY[0].teamId, TEAM_DIRECTORY[1].teamId, null, null, "scheduled", "1-0", "1-0")
    ];
    const rows = buildStandingsFromScheduleSnapshot(schedule)!;
    const team = rows.find((row) => row.teamId === TEAM_DIRECTORY[0].teamId)!;

    expect(team.gamesPlayed).toBe(1);
    expect(team.remainingGames).toBe(82);
    expect(team.homeRecord).toBe("1-0");
    expect(team.awayRecord).toBe("0-0");
    expect(team.lastTen).toBe("1-0");
    expect(team.streak).toBe("W1");
  });

  it("calculates Ult. 10 from the away team's perspective", () => {
    const target = TEAM_DIRECTORY[0];
    const opponent = TEAM_DIRECTORY[1];
    const schedule = [
      ...completeSchedule(),
      game(30, opponent.teamId, target.teamId, 90, 100, "final", "1-1", "2-0"),
      game(31, target.teamId, opponent.teamId, 90, 100, "final", "2-1", "2-1")
    ];
    const row = buildStandingsFromScheduleSnapshot(schedule)!.find((item) => item.teamId === target.teamId)!;

    expect(row.lastTen).toBe("2-1");
  });

  it("calculates an away loss as a loss for the selected team", () => {
    const target = TEAM_DIRECTORY[0];
    const opponent = TEAM_DIRECTORY[1];
    const schedule = [...completeSchedule(), game(30, opponent.teamId, target.teamId, 100, 90, "final", "2-0", "1-1")];
    const row = buildStandingsFromScheduleSnapshot(schedule)!.find((item) => item.teamId === target.teamId)!;

    expect(row.lastTen).toBe("1-1");
  });

  it("uses only available completed games and excludes scheduled games", () => {
    const target = TEAM_DIRECTORY[0];
    const opponent = TEAM_DIRECTORY[1];
    const schedule = [
      ...completeSchedule(),
      game(30, opponent.teamId, target.teamId, 90, 100, "final", "1-1", "2-0"),
      game(31, target.teamId, opponent.teamId, null, null, "scheduled", "2-1", "2-1")
    ];
    const row = buildStandingsFromScheduleSnapshot(schedule)!.find((item) => item.teamId === target.teamId)!;

    expect(row.lastTen).toBe("2-0");
  });

  it("does not count a game twice for one team", () => {
    const target = TEAM_DIRECTORY[0];
    const opponent = TEAM_DIRECTORY[1];
    const schedule = [
      ...completeSchedule(),
      game(30, opponent.teamId, target.teamId, 90, 100, "final", "1-1", "2-0")
    ];
    const row = buildStandingsFromScheduleSnapshot(schedule)!.find((item) => item.teamId === target.teamId)!;

    expect(row.gamesPlayed).toBe(2);
    expect(row.lastTen).toBe("2-0");
  });

  it("ignores missing and non-finite scores when calculating form", () => {
    const target = TEAM_DIRECTORY[0];
    const opponent = TEAM_DIRECTORY[1];
    const form = buildScheduleFormByTeam([
      game(40, target.teamId, opponent.teamId, 110, 100, "final", "", ""),
      game(41, target.teamId, opponent.teamId, null, 100, "final", "", ""),
      game(42, target.teamId, opponent.teamId, Number.NaN, 100, "final", "", "")
    ]);

    expect(form.get(target.teamId)).toEqual({ lastTen: "1-0", streak: "W1" });
  });

  it("builds a complete table even when provider records are missing", () => {
    const first = TEAM_DIRECTORY[0];
    const second = TEAM_DIRECTORY[1];
    const schedule = [
      ...completeSchedule().map((match) => ({
        ...match,
        homeTeam: { ...match.homeTeam, record: null },
        awayTeam: { ...match.awayTeam, record: null }
      })),
      game(32, first.teamId, second.teamId, 120, 110, "final", "", "")
    ];

    const rows = buildStandingsFromScheduleSnapshot(schedule);

    expect(rows).not.toBeNull();
    expect(rows).toHaveLength(30);
    expect(rows?.find((row) => row.teamId === first.teamId)).toMatchObject({
      wins: 2, losses: 0, gamesPlayed: 2
    });
    expect(rows?.find((row) => row.teamId === second.teamId)).toMatchObject({
      wins: 1, losses: 1, gamesPlayed: 2
    });
  });
});

describe("standings form regeneration", () => {
  const standingsResponse = (wins: number, losses: number) => ({
    resultSets: [{ headers: ["TEAM_ID", "WINS", "LOSSES", "PlayoffRank"], rowSet:
      TEAM_DIRECTORY.map((team, index) => [team.teamId, index < 15 ? wins : losses, index < 15 ? losses : wins, TEAM_DIRECTORY.filter(t => t.conference === team.conference).indexOf(team) + 1]) }]
  });
  const previousRows = (wins: number, losses: number) => TEAM_DIRECTORY.map((team, index) => ({
    ...team, seed: index % 15 + 1, wins, losses, gamesPlayed: wins + losses,
    remainingGames: 82 - wins - losses, winPct: wins / (wins + losses), gamesBehind: 0,
    conferenceRank: index % 15 + 1, divisionRank: 1, homeRecord: "6-2", awayRecord: "4-3",
    lastTen: "7-3", streak: "W3", playoffStatus: "playoff" as const,
    clinchedPlayoff: false, clinchedDivision: false, clinchedConference: false
  }));

  it("derives streak/lastTen from recent results when the snapshot source fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    try {
      const client = createNbaApiClient();
      client.getEspnStandings = async () => null;
      vi.spyOn(client, "getLeagueStandings").mockResolvedValue(standingsResponse(10, 5));
      vi.spyOn(client, "getPlayoffPicture").mockRejectedValue(new Error("unavailable"));
      vi.spyOn(client, "getScheduleSnapshot").mockRejectedValue(new Error("unavailable"));
      vi.spyOn(client, "getGamesSchedule").mockResolvedValue({ data: [{
        id: "recent-1", date: "2026-12-15T20:00:00Z",
        competitions: [{ date: "2026-12-15T20:00:00Z", competitors: [
          { homeAway: "home", team: { abbreviation: "BOS" }, score: "110" },
          { homeAway: "away", team: { abbreviation: "LAL" }, score: "100" }
        ], status: { type: { state: "post", description: "Final" } } }]
      }] });
      const state = await loadStandings({ client, cache: new MemoryCache() });
      const bos = state.value.find((row) => row.code === "BOS")!;
      const lal = state.value.find((row) => row.code === "LAL")!;
      expect(bos).toMatchObject({ streak: "W1", lastTen: "1-0" });
      expect(lal).toMatchObject({ streak: "L1", lastTen: "0-1" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("revalidates identical standings across isolates and preserves the snapshot during outages", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    try {
      const entries = new Map<string, string>();
      const kv = {
        async get<T>(key: string) { return entries.has(key) ? JSON.parse(entries.get(key)!) as T : null; },
        async put(key: string, value: string) { entries.set(key, value); }
      };
      const client = createNbaApiClient();
      client.getEspnStandings = async () => null;
      const stats = vi.spyOn(client, "getLeagueStandings").mockRejectedValue(new Error("offline"));
      vi.spyOn(client, "getPlayoffPicture").mockRejectedValue(new Error("offline"));
      vi.spyOn(client, "getScheduleSnapshot").mockRejectedValue(new Error("offline"));
      vi.spyOn(client, "getGamesSchedule").mockRejectedValue(new Error("offline"));
      const read = async () => {
        const cache = new MemoryCache(kv, true);
        const result = await loadStandings({ client, cache });
        await cache.waitForRefreshes();
        return result;
      };
      await expect(read()).rejects.toThrow("No complete standings");
      stats.mockResolvedValue(standingsResponse(10, 5));
      const first = await read();
      vi.advanceTimersByTime(16 * 60_000);
      stats.mockRejectedValue(new Error("offline"));
      expect(await read()).toEqual({ ...first, stale: true });
      stats.mockResolvedValue(standingsResponse(10, 5));
      expect(await read()).toEqual({ ...first, stale: true });
      const renewed = await read();
      expect(renewed.stale).toBe(false);
      expect(renewed.updatedAt).not.toBe(first.updatedAt);
      expect(renewed.value).toEqual(first.value);
    } finally {
      vi.useRealTimers();
    }
  });

  it("carries previous form over only when the record is unchanged", () => {
    const rows = previousRows(10, 5).map((row) => ({ ...row, streak: "--", lastTen: "--", homeRecord: "--" }));
    mergePreviousStandingsForm(rows, previousRows(10, 5));
    expect(rows.every((row) => row.streak === "W3" && row.lastTen === "7-3" && row.homeRecord === "6-2")).toBe(true);
    const changed = previousRows(11, 5).map((row) => ({ ...row, streak: "--", lastTen: "--" }));
    mergePreviousStandingsForm(changed, previousRows(10, 5));
    expect(changed.every((row) => row.streak === "--")).toBe(true);
  });

  it("excludes preseason and the Cup championship from form", () => {
    const [regular, preseason, cup] = completeSchedule();
    const matches = [regular, { ...preseason, phase: "preseason" as const }, { ...cup, phase: "other" as const }];
    const form = buildScheduleFormByTeam(matches);
    expect(form.size).toBe(2);
    expect(form.get(regular.homeTeam.teamId)?.lastTen).toBe("1-0");
  });

  it("never overwrites a valid streak with a missing one", () => {
    const rows = previousRows(10, 5);
    fillStandingsFormFromGames(rows, []);
    expect(rows.every((row) => row.streak === "W3")).toBe(true);
  });

  it("refuses to publish a form-less regeneration over a complete snapshot", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    try {
      const cache = new MemoryCache();
      const key = "standings-dataset:v6-2026-27-espn-fallback";
      await cache.set(key, previousRows(10, 5), 0, "2026-12-16T07:08:00Z");
      const client = createNbaApiClient();
      client.getEspnStandings = async () => null;
      vi.spyOn(client, "getLeagueStandings").mockResolvedValue(standingsResponse(11, 5));
      vi.spyOn(client, "getPlayoffPicture").mockRejectedValue(new Error("unavailable"));
      vi.spyOn(client, "getScheduleSnapshot").mockRejectedValue(new Error("unavailable"));
      vi.spyOn(client, "getGamesSchedule").mockRejectedValue(new Error("unavailable"));
      await expect(loadStandings({ client, cache }, true)).rejects.toThrow(/keeping previous snapshot/);
      const cached = await cache.getCached<Array<{ streak: string }>>(key, false);
      expect(cached?.value[0].streak).toBe("W3");
    } finally {
      vi.useRealTimers();
    }
  });
});
