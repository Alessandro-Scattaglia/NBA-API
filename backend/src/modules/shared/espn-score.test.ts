import { describe, expect, it } from "vitest";
import { mapEspnScoreboardGames } from "./datasets.js";

function event(score: unknown, completed = true) {
  return {
    id: "401910115",
    date: "2026-12-16T01:00Z",
    competitions: [{
      date: "2026-12-16T01:00Z",
      status: { type: { state: completed ? "post" : "pre", completed, description: completed ? "Final" : "Scheduled" } },
      competitors: [
        { homeAway: "home", team: { abbreviation: "CLE" }, ...(score === undefined ? {} : { score }) },
        { homeAway: "away", team: { abbreviation: "SA" }, ...(score === undefined ? {} : { score: typeof score === "object" ? { value: 117, displayValue: "117" } : "117" }) }
      ]
    }]
  };
}

describe("ESPN score parsing", () => {
  it("reads the team-schedule score object ({ value, displayValue })", () => {
    const [game] = mapEspnScoreboardGames({ events: [event({ value: 113, displayValue: "113" })] });
    expect(game.status).toBe("final");
    expect(game.homeTeam.score).toBe(113);
    expect(game.awayTeam.score).toBe(117);
  });

  it("still reads the scoreboard string score", () => {
    const [game] = mapEspnScoreboardGames({ events: [event("113")] });
    expect(game.homeTeam.score).toBe(113);
    expect(game.awayTeam.score).toBe(117);
  });

  it("keeps scheduled games without a score key at null", () => {
    const [game] = mapEspnScoreboardGames({ events: [event(undefined, false)] });
    expect(game.status).toBe("scheduled");
    expect(game.homeTeam.score).toBeNull();
    expect(game.awayTeam.score).toBeNull();
  });
});
