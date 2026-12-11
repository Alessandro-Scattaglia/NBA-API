import { describe, expect, it } from "vitest";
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
