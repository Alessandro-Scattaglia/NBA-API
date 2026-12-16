import type { GameSummary } from "../../lib/types";
import { formatGameScore, isWinningGameScore } from "../../lib/format";

export function GameScore({ game }: { game: Pick<GameSummary, "status" | "homeTeam" | "awayTeam"> }) {
  const awayScore = formatGameScore(game, "away");
  const homeScore = formatGameScore(game, "home");
  return (
    <span role="img" aria-label={`${awayScore} - ${homeScore}`}>
      <span aria-hidden="true" className={isWinningGameScore(game, "away") ? "game-score-winner" : undefined}>
        {awayScore}
      </span>
      <span className="game-score-divider" aria-hidden="true">-</span>
      <span aria-hidden="true" className={isWinningGameScore(game, "home") ? "game-score-winner" : undefined}>
        {homeScore}
      </span>
    </span>
  );
}
