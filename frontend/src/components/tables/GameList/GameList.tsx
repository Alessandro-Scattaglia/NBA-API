import { Link } from "react-router-dom";
import { GameScore } from "../../common/GameScore";
import { NbaImage } from "../../common/NbaImage";
import type { GameSummary } from "../../../lib/types";
import { formatDate, formatGameDateLabel, formatGameStatusText, formatStatusLabel } from "../../../lib/format";
import { Badge } from "../../common/States";
import "./GameList.css";

export function GameList({ games, teamId }: { games: GameSummary[]; teamId?: number }) {
  return (
    <div className="game-list">
      {games.map((game) => (
        <Link
          key={game.gameId}
          to={`/games/${game.gameId}`}
          className={`game-card game-card-${game.status}`}
        >
          <div className="game-card-head">
            <span>{game.status === "scheduled" ? formatDate(game.dateTimeUtc) : formatGameDateLabel(game)}</span>
            <Badge tone={game.status === "live" ? "live" : game.status === "final" ? "neutral" : "warning"}>
              {formatStatusLabel(game.status)}
            </Badge>
          </div>

          <div className="game-matchup">
            <div className="game-team">
              <NbaImage src={game.awayTeam.logo} alt="" className="mini-logo" />
              <span>{game.awayTeam.code}</span>
            </div>
            <strong className="game-card-score"><GameScore game={game} /></strong>
            <div className="game-team game-team-right">
              <span>{game.homeTeam.code}</span>
              <NbaImage src={game.homeTeam.logo} alt="" className="mini-logo" />
            </div>
          </div>

          <div className="game-card-meta">
            <span>{formatGameStatusText(game)}</span>
            {teamId && game.status === "final" && game.homeTeam.score !== null && game.awayTeam.score !== null ? (
              <span className={teamId === (game.homeTeam.score > game.awayTeam.score ? game.homeTeam.teamId : game.awayTeam.teamId) ? "result-pill result-pill-win" : "result-pill result-pill-loss"}>
                {teamId === (game.homeTeam.score > game.awayTeam.score ? game.homeTeam.teamId : game.awayTeam.teamId) ? "W" : "L"}
              </span>
            ) : null}
          </div>
        </Link>
      ))}
    </div>
  );
}
