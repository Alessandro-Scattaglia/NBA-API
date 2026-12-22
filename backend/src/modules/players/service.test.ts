import { MemoryCache } from "../../cache/memoryCache.js";
import { getCurrentSeason } from "../../config/season.js";
import { createNbaApiClient } from "../../nba-client/client.js";
import { createPlayersService } from "./service.js";
import { describe, expect, it, vi } from "vitest";
import { getPlayerGameTeams, getResultFromWinnerFlag } from "./service.js";

describe("player detail recent game result mapping", () => {
  it("maps winner flags without forcing a loss when winner is unknown", () => {
    expect(getResultFromWinnerFlag(true)).toBe("W");
    expect(getResultFromWinnerFlag(false)).toBe("L");
    expect(getResultFromWinnerFlag(undefined)).toBe("");
  });
});

describe("player detail recent game team mapping", () => {
  it("maps away and home team references from matchup abbreviations", () => {
    const teams = getPlayerGameTeams("SA @ MEM");

    expect(teams.awayTeam?.code).toBe("SAS");
    expect(teams.homeTeam?.code).toBe("MEM");
    expect(teams.awayTeam?.logo).toContain("1610612759");
    expect(teams.homeTeam?.logo).toContain("1610612763");
  });

  it("keeps matchup order for home games and returns null for unknown formats", () => {
    const homeGame = getPlayerGameTeams("GSW vs. CLE");
    const unknownGame = getPlayerGameTeams("Team A at Team B");

    expect(homeGame.homeTeam?.code).toBe("GSW");
    expect(homeGame.awayTeam?.code).toBe("CLE");
    expect(unknownGame).toEqual({ homeTeam: null, awayTeam: null });
  });
});

it.each([
  [203932, "Aaron Gordon", 1610612746, "LAC"],
  [201939, "Stephen Curry", 1610612744, "GS"]
] as const)("repairs an empty profile for %s and preserves scores on a failed refresh", async (playerId, fullName, teamId, code) => {
  const cache = new MemoryCache();
  const client = createNbaApiClient();
  const base = { playerId, fullName, team: { teamId, code }, averages: { gamesPlayed: 23 } };
  const key = `player-detail:v4:${getCurrentSeason()}:${playerId}`;
  await cache.set(`players-catalog:v3-official-rosters:${getCurrentSeason()}`, [base], 60000);
  await cache.set(key, { ...base, recentGames: [] }, 60000);
  client.getCommonPlayerInfo = client.getPlayerGameLogs = async () => { throw new Error("403"); };
  client.getEspnRoster = async () => ({ team: { abbreviation: code }, athletes: [{ id: "123", fullName }] });
  client.getEspnTeamSchedule = async () => ({ events: [] });
  const provider = vi.fn().mockResolvedValue({
    labels: ["MIN", "REB", "AST", "BLK", "STL", "PTS"],
    events: { "42": { gameDate: "2026-12-22T01:00Z", gameResult: "L", homeTeamId: "12",
      homeTeamScore: "88", awayTeamScore: "126", team: { id: "12", abbreviation: code }, opponent: { abbreviation: "DEN" } } },
    seasonTypes: [{ displayName: "2026-27 Regular Season", categories: [{ events: [
      { eventId: "42", stats: ["23", "7", "1", "1", "0", "13"] }
    ] }] }]
  });
  client.getEspnPlayerLog = provider;
  const service = createPlayersService({ client, cache });
  const first = await service.getPlayerDetail(playerId);
  expect(provider).toHaveBeenCalledWith(123);
  expect(first.data.recentGames).toMatchObject([{ gameId: "42", points: 13, rebounds: 7, homeScore: 88, awayScore: 126 }]);
  await cache.set(key, first.data, 0, first.meta.updatedAt);
  provider.mockRejectedValueOnce(new Error("timeout"));
  const next = await service.getPlayerDetail(playerId);
  expect(next.data.recentGames).toEqual(first.data.recentGames);
  expect(next.meta).toMatchObject({ stale: true, updatedAt: first.meta.updatedAt });
});
