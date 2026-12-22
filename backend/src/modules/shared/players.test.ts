import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryCache } from "../../cache/memoryCache.js";
import { TEAM_DIRECTORY } from "../../config/teams.js";
import { TTL } from "../../config/season.js";
import { createNbaApiClient } from "../../nba-client/client.js";
import { createPlayersService } from "../players/service.js";
import { loadPlayerCatalog } from "./datasets.js";

function setup() {
  const client = createNbaApiClient();
  vi.spyOn(client, "getPlayerIndex").mockResolvedValue({
    resultSets: [{ headers: ["PERSON_ID", "DISPLAY_FIRST_LAST", "TEAM_ID", "ROSTER_STATUS"], rowSet: [
      ...TEAM_DIRECTORY.map((team, index) => [100 + index, `Roster ${index}`, team.teamId, 1]),
      [999, "Former player", TEAM_DIRECTORY[0].teamId, 0]
    ] }]
  });
  vi.spyOn(client, "getLeagueDashPlayerStats").mockResolvedValue({
    resultSets: [{ headers: ["PLAYER_ID", "PLAYER_NAME", "PTS", "GP", "TEAM_ID"], rowSet: [
      [100, "Roster 0", 0, 0, TEAM_DIRECTORY[1].teamId],
      [999, "Former player", 25, 10, TEAM_DIRECTORY[0].teamId]
    ] }]
  });
  client.getLeagueLeaders = vi.fn().mockResolvedValue({
    resultSet: { headers: ["PLAYER_ID", "PLAYER", "PTS"], rowSet: [[100, "Roster 0", 20]] }
  });
  const roster = vi.spyOn(client, "getCommonTeamRoster").mockImplementation(async (teamId) => ({
    resultSets: [{ name: "CommonTeamRoster", headers: ["TeamID", "PLAYER_ID", "PLAYER"], rowSet: [
      [teamId, 100 + TEAM_DIRECTORY.findIndex((team) => team.teamId === teamId),
        `Roster ${TEAM_DIRECTORY.findIndex((team) => team.teamId === teamId)}`]
    ] }]
  }));
  client.getEspnRoster = vi.fn().mockRejectedValue(new Error("ESPN must not decide NBA membership"));
  client.getNbaContentRoster = undefined;
  return { client, cache: new MemoryCache(), roster };
}

describe("current player rosters", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("uses roster membership independently of statistics, keeps zero and missing values, and excludes former players", async () => {
    const deps = setup();
    const state = await loadPlayerCatalog(deps);
    expect(state.value).toHaveLength(30);
    expect(state.value.find((player) => player.playerId === 100)).toMatchObject({
      team: { teamId: TEAM_DIRECTORY[0].teamId },
      averages: { points: 0, gamesPlayed: 0, rebounds: null }
    });
    expect(state.value.find((player) => player.playerId === 101)?.averages).toBeNull();
    expect(state.value.some((player) => player.playerId === 999)).toBe(false);
    await loadPlayerCatalog(deps);
    expect(deps.client.getPlayerIndex).toHaveBeenCalledTimes(1);
    expect(deps.roster).not.toHaveBeenCalled();
    expect(deps.client.getEspnRoster).not.toHaveBeenCalled();
    const service = createPlayersService(deps);
    const first = await service.getPlayers({ pageSize: 20 });
    const second = await service.getPlayers({ pageSize: 20, page: 2 });
    expect(first.data.total).toBe(30);
    expect(new Set([...first.data.items, ...second.data.items].map((player) => player.playerId)).size).toBe(30);
  });

  it("falls back to all 30 official team rosters, never to a statistics-only catalog", async () => {
    const deps = setup();
    vi.mocked(deps.client.getPlayerIndex).mockRejectedValue(new Error("503"));
    const state = await loadPlayerCatalog(deps);
    expect(state.value).toHaveLength(30);
    expect(deps.roster).toHaveBeenCalledTimes(30);
    expect(state.value.some((player) => player.playerId === 999)).toBe(false);
    expect(deps.client.getEspnRoster).not.toHaveBeenCalled();
  });

  it("keeps a complete stale catalog when membership providers fail and rejects partial cold loads", async () => {
    vi.useFakeTimers();
    const deps = setup();
    const previous = await loadPlayerCatalog(deps);
    await vi.advanceTimersByTimeAsync(TTL.stats + 1);
    vi.mocked(deps.client.getPlayerIndex).mockRejectedValue(new Error("503"));
    deps.roster.mockRejectedValue(new Error("503"));
    const stale = await loadPlayerCatalog(deps);
    await deps.cache.waitForRefreshes();
    expect(stale.stale).toBe(true);
    expect(stale.value).toEqual(previous.value);
    await expect(loadPlayerCatalog({ client: deps.client, cache: new MemoryCache() })).rejects.toThrow("503");
  });

  it("uses validated NBA content rosters and their statistics, excluding explicitly unassigned players", async () => {
    const deps = setup();
    vi.mocked(deps.client.getPlayerIndex).mockRejectedValue(new Error("NBA index unavailable"));
    deps.client.getNbaContentRoster = vi.fn().mockImplementation(async (teamId: number) => {
      const index = TEAM_DIRECTORY.findIndex((team) => team.teamId === teamId);
      return { results: { roster: [
        {
          id: 100 + index, name: `Roster ${index}`, teamId,
          stats: { season: { games: index === 1 ? 5 : null, ppg: index === 1 ? 4.2 : null,
            rpg: null, apg: index === 1 ? 2.4 : null, spg: index === 1 ? 0 : null } }
        },
        { id: 999, name: "Unassigned player", teamId: "" }
      ] } };
    });
    const state = await loadPlayerCatalog(deps);
    expect(state.value).toHaveLength(30);
    expect(deps.client.getNbaContentRoster).toHaveBeenCalledTimes(30);
    expect(deps.roster).not.toHaveBeenCalled();
    expect(state.value.find((player) => player.playerId === 101)?.averages).toMatchObject({
      gamesPlayed: 5, points: 4.2, rebounds: null, assists: 2.4, steals: 0, minutes: null
    });
    expect(state.value.find((player) => player.playerId === 102)?.averages).toBeNull();
    expect(state.value.some((player) => player.playerId === 999)).toBe(false);
  });

  it("rejects mismatched NBA content teams and uses official Stats rosters instead", async () => {
    const deps = setup();
    vi.mocked(deps.client.getPlayerIndex).mockRejectedValue(new Error("NBA index unavailable"));
    deps.client.getNbaContentRoster = vi.fn().mockImplementation(async (teamId: number) => ({
      results: { roster: [{ id: 999, name: "Wrong membership", teamId: teamId + 1 }] }
    }));
    const state = await loadPlayerCatalog(deps);
    expect(state.value).toHaveLength(30);
    expect(deps.roster).toHaveBeenCalledTimes(30);
    expect(state.value.some((player) => player.playerId === 999)).toBe(false);
  });

  it("preserves previously fetched statistics when optional NBA providers fail", async () => {
    vi.useFakeTimers();
    const deps = setup();
    const previous = await loadPlayerCatalog(deps);
    await vi.advanceTimersByTimeAsync(TTL.stats + 1);
    vi.mocked(deps.client.getLeagueDashPlayerStats).mockRejectedValue(new Error("503"));
    deps.client.getLeagueLeaders = vi.fn().mockRejectedValue(new Error("503"));
    await loadPlayerCatalog(deps);
    await deps.cache.waitForRefreshes();
    const recovered = await loadPlayerCatalog(deps);
    expect(recovered.stale).toBe(true);
    expect(recovered.leaders).toEqual({ stale: true, updatedAt: previous.updatedAt });
    expect(recovered.value.find((player) => player.playerId === 100)?.averages)
      .toEqual(previous.value.find((player) => player.playerId === 100)?.averages);
    expect(recovered.value).toHaveLength(30);
  });

  it("keeps the complete roster even if no statistics exist", async () => {
    const deps = setup();
    vi.mocked(deps.client.getLeagueDashPlayerStats).mockRejectedValue(new Error("503"));
    deps.client.getLeagueLeaders = vi.fn().mockRejectedValue(new Error("503"));
    const state = await loadPlayerCatalog(deps);
    expect(state.value).toHaveLength(30);
    expect(state.value.every((player) => player.averages === null)).toBe(true);
  });

  it("uses available index season averages without inventing appearances or using career values", async () => {
    const deps = setup();
    vi.mocked(deps.client.getPlayerIndex).mockResolvedValue({
      resultSets: [{
        headers: ["PERSON_ID", "DISPLAY_FIRST_LAST", "TEAM_ID", "ROSTER_STATUS", "STATS_TIMEFRAME", "PTS", "REB", "AST"],
        rowSet: TEAM_DIRECTORY.map((team, index) => [
          100 + index, `Roster ${index}`, team.teamId, 1, index === 2 ? "Career" : "Season",
          index <= 2 ? 0 : null, index <= 2 ? 2 : null, null
        ])
      }]
    });
    const state = await loadPlayerCatalog(deps);
    expect(state.value.find((player) => player.playerId === 100)?.averages?.gamesPlayed).toBe(0);
    expect(state.value.find((player) => player.playerId === 101)?.averages).toMatchObject({
      points: 0, rebounds: 2, assists: null, gamesPlayed: null, minutes: null
    });
    expect(state.value.find((player) => player.playerId === 102)?.averages).toBeNull();
    expect(state.value.find((player) => player.playerId === 103)?.averages).toBeNull();
  });

  it("keeps cached metrics when the index supplies only partial fresh season averages", async () => {
    vi.useFakeTimers();
    const deps = setup();
    vi.mocked(deps.client.getLeagueDashPlayerStats).mockResolvedValue({
      resultSets: [{ headers: ["PLAYER_ID", "GP", "MIN", "PTS", "REB"], rowSet: [[100, 10, 29, 8, 5]] }]
    });
    await loadPlayerCatalog(deps);
    await vi.advanceTimersByTimeAsync(TTL.stats + 1);
    vi.mocked(deps.client.getLeagueDashPlayerStats).mockRejectedValue(new Error("503"));
    deps.client.getLeagueLeaders = vi.fn().mockRejectedValue(new Error("503"));
    vi.mocked(deps.client.getPlayerIndex).mockResolvedValue({
      resultSets: [{
        headers: ["PERSON_ID", "DISPLAY_FIRST_LAST", "TEAM_ID", "ROSTER_STATUS", "STATS_TIMEFRAME", "PTS", "REB", "AST"],
        rowSet: TEAM_DIRECTORY.map((team, index) => [
          100 + index, `Roster ${index}`, team.teamId, 1, "Season",
          index === 0 ? 12 : null, index === 0 ? 6 : null, index === 0 ? 3 : null
        ])
      }]
    });
    await loadPlayerCatalog(deps);
    await deps.cache.waitForRefreshes();
    const state = await loadPlayerCatalog(deps);
    expect(state.stale).toBe(true);
    expect(state.value.find((player) => player.playerId === 100)).toMatchObject({
      statisticsStale: true,
      averages: { points: 12, rebounds: 6, assists: 3, gamesPlayed: 10, minutes: 29, blocks: null }
    });
  });

  it("rejects duplicated membership and mismatched teams instead of guessing", async () => {
    const deps = setup();
    vi.mocked(deps.client.getPlayerIndex).mockResolvedValue({});
    deps.roster.mockImplementation(async (teamId) => ({
      resultSets: [{ name: "CommonTeamRoster", headers: ["TeamID", "PLAYER_ID", "PLAYER"], rowSet: [
        [teamId, 100, "Duplicate"]
      ] }]
    }));
    await expect(loadPlayerCatalog(deps)).rejects.toThrow("Duplicate official roster identity");
    const freshDeps = setup();
    vi.mocked(freshDeps.client.getPlayerIndex).mockResolvedValue({});
    freshDeps.roster.mockResolvedValue({
      resultSets: [{ name: "CommonTeamRoster", headers: ["TeamID", "PLAYER_ID", "PLAYER"], rowSet: [
        [0, 100, "Wrong team"]
      ] }]
    });
    await expect(loadPlayerCatalog(freshDeps)).rejects.toThrow("Invalid official roster identity");
  });
});
