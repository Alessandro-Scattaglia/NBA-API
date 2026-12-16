import { describe, expect, it } from "vitest";
import type { GameSummary } from "../../types/dto/index.js";
import { mergeRecentGame, mergeUniqueRecentGames, resolveTeamBaseRow, selectTeamGames } from "./service.js";
import { TEAM_DIRECTORY } from "../../config/teams.js";

function game(status: GameSummary["status"], homeScore: number | null, awayScore: number | null): GameSummary {
  return {
    gameId: "game-1",
    gameCode: null,
    dateTimeUtc: "2026-11-01T00:00:00Z",
    dateLabel: "",
    status,
    statusText: status,
    phase: "regular-season",
    arena: null,
    nationalTv: [],
    clock: null,
    period: null,
    homeTeam: { teamId: 1, name: "Home", code: "H", logo: "", score: homeScore, record: null },
    awayTeam: { teamId: 2, name: "Away", code: "A", logo: "", score: awayScore, record: null }
  };
}

describe("team recent game merging", () => {
  it("uses the game log result when the schedule has an incomplete final", () => {
    const merged = mergeRecentGame(game("final", 101, 99), { WL: "W" }, game("final", 0, 0));

    expect(merged.homeTeam.score).toBe(101);
    expect(merged.awayTeam.score).toBe(99);
  });

  it("does not replace a reliable final result with incomplete data", () => {
    const merged = mergeUniqueRecentGames([game("final", 101, 99)], [game("final", null, null)]);

    expect(merged[0]?.status).toBe("final");
    expect(merged[0]?.homeTeam.score).toBe(101);
    expect(merged[0]?.awayTeam.score).toBe(99);
  });

  it("selects last 5 finals and next 5 scheduled from mixed sources, ignoring other teams", () => {
    const teamId = 1610612759;
    const day = 86_400_000;
    const mk = (offsetDays: number, status: GameSummary["status"], homeId = teamId, awayId = 1610612738): GameSummary => ({
      ...game(status, status === "final" ? 110 : null, status === "final" ? 100 : null),
      gameId: `g${offsetDays}-${homeId}`,
      canonicalId: `c${offsetDays}-${homeId}-${awayId}`,
      dateTimeUtc: new Date(Date.now() + offsetDays * day).toISOString(),
      homeTeam: { teamId: homeId, name: "H", code: "H", logo: "", score: status === "final" ? 110 : null, record: null },
      awayTeam: { teamId: awayId, name: "A", code: "A", logo: "", score: status === "final" ? 100 : null, record: null }
    });
    const finals = [-1, -3, -5, -7, -9, -11, -13].map((d) => mk(d, "final"));
    const scheduled = [2, 4, 6, 8, 10, 12].map((d) => mk(d, "scheduled"));
    const otherTeams = [mk(-2, "final", 1610612738, 1610612747), mk(3, "scheduled", 1610612738, 1610612747)];
    const pastScheduled = mk(-4, "scheduled");

    const { recentGames, upcomingGames } = selectTeamGames(teamId, [
      [...finals.slice(0, 3), ...otherTeams],
      [...finals.slice(3), ...scheduled, pastScheduled]
    ]);

    expect(recentGames).toHaveLength(5);
    expect(recentGames[0].dateTimeUtc > recentGames[4].dateTimeUtc).toBe(true);
    expect(recentGames.every((g) => g.status === "final")).toBe(true);
    expect(upcomingGames).toHaveLength(5);
    expect(upcomingGames[0].dateTimeUtc < upcomingGames[4].dateTimeUtc).toBe(true);
    expect(upcomingGames.every((g) => Date.parse(g.dateTimeUtc) >= Date.now())).toBe(true);
  });

  it("produces recent and upcoming games from the fallback source alone, without duplicates", () => {
    const teamId = 1610612759;
    const day = 86_400_000;
    const mk = (offsetDays: number, status: GameSummary["status"], gameId: string): GameSummary => ({
      ...game(status, status === "final" ? 105 : null, status === "final" ? 99 : null),
      gameId,
      canonicalId: `2026-12-${20 + offsetDays}:BOS:SAS`,
      dateTimeUtc: new Date(Date.now() + offsetDays * day).toISOString(),
      homeTeam: { teamId, name: "Spurs", code: "SAS", logo: "", score: status === "final" ? 105 : null, record: null },
      awayTeam: { teamId: 1610612738, name: "Celtics", code: "BOS", logo: "", score: status === "final" ? 99 : null, record: null }
    });
    // Same match from two sources with different provider ids (NBA vs ESPN).
    const espn = [mk(-2, "final", "401900001"), mk(3, "scheduled", "401900002")];
    const nba = [mk(-2, "final", "0022600001"), mk(-5, "final", "0022600002")];

    const { recentGames, upcomingGames } = selectTeamGames(teamId, [[], espn, nba]);

    expect(recentGames).toHaveLength(2);
    expect(upcomingGames).toHaveLength(1);
    expect(new Set(recentGames.map((g) => g.canonicalId)).size).toBe(2);
  });

  it("creates a fallback base row from team identity when standings are unavailable", () => {
    const teamId = TEAM_DIRECTORY[0].teamId;
    const base = resolveTeamBaseRow([], teamId);

    expect(base).not.toBeNull();
    expect(base?.teamId).toBe(teamId);
    expect(base?.wins).toBe(0);
    expect(base?.homeRecord).toBe("--");
  });
  it("fills null scores from a duplicate source shifted by timezone", () => {
    const teamId = 1610612759;
    const base = {
      ...game("final", null, null),
      homeTeam: { teamId: 1610612739, name: "Cavaliers", code: "CLE", logo: "", score: null, record: null },
      awayTeam: { teamId, name: "Spurs", code: "SAS", logo: "", score: null, record: null }
    };
    const espn = { ...base, gameId: "401910115", canonicalId: "game:2026-12-16:SAS:CLE", dateTimeUtc: "2026-12-16T01:00:00Z" };
    const log = {
      ...base,
      gameId: "0022600001",
      canonicalId: undefined,
      dateTimeUtc: "2026-12-15T00:00:00Z",
      homeTeam: { ...base.homeTeam, score: 113 },
      awayTeam: { ...base.awayTeam, score: 117 }
    };
    const { recentGames } = selectTeamGames(teamId, [[espn], [log]]);
    expect(recentGames).toHaveLength(1);
    expect(recentGames[0].homeTeam.score).toBe(113);
    expect(recentGames[0].awayTeam.score).toBe(117);
  });

});
