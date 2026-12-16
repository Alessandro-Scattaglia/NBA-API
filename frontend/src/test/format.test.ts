import { describe, expect, it } from "vitest";
import { formatMatchup, isWinningGameScore } from "../lib/format";
import type { GameSummary } from "../lib/types";

function game(status: GameSummary["status"], homeScore: number | null, awayScore: number | null) {
  return {
    status,
    homeTeam: { teamId: 1, name: "Home", code: "H", logo: "", score: homeScore, record: null },
    awayTeam: { teamId: 2, name: "Away", code: "A", logo: "", score: awayScore, record: null }
  } satisfies Pick<GameSummary, "status" | "homeTeam" | "awayTeam">;
}

describe("isWinningGameScore", () => {
  it("identifies only the winner after a final game", () => {
    const finalGame = game("final", 110, 102);

    expect(isWinningGameScore(finalGame, "home")).toBe(true);
    expect(isWinningGameScore(finalGame, "away")).toBe(false);
  });

  it("does not mark scheduled, live, tied, or unavailable scores as wins", () => {
    expect(isWinningGameScore(game("scheduled", null, null), "home")).toBe(false);
    expect(isWinningGameScore(game("live", 80, 70), "home")).toBe(false);
    expect(isWinningGameScore(game("final", 100, 100), "home")).toBe(false);
    expect(isWinningGameScore(game("final", null, 100), "away")).toBe(false);
  });
});

describe("formatMatchup", () => {
  it.each(["BOS @ NYK", "BOS vs. NYK", "BOS vs NYK"])("normalizes %s to the requested matchup label", (matchup) => {
    expect(formatMatchup(matchup)).toBe("BOS vs NYK");
  });
});
