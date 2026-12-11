import type { GameSummary } from "../../lib/types";
import { formatGameScore, isWinningGameScore } from "../../lib/format";

export function GameScore({ game }: { game: Pick<GameSummary, "status" | "homeTeam" | "awayTeam"> }) {
  return (
    <>
      <span className={isWinningGameScore(game, "away") ? "game-score-winner" : undefined}>
        {formatGameScore(game, "away")}
      </span>
      <span className="game-score-divider" aria-hidden="true">-</span>
      <span className={isWinningGameScore(game, "home") ? "game-score-winner" : undefined}>
        {formatGameScore(game, "home")}
      </span>
    </>
  );
}
