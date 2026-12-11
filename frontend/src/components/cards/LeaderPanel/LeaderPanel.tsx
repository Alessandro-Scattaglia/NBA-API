import { Link } from "react-router-dom";
import { NbaImage } from "../../common/NbaImage";
import type { LeaderCategory } from "../../../lib/types";
import { formatNumber } from "../../../lib/format";
import { SurfaceCard } from "../SurfaceCard";
import "./LeaderPanel.css";

export function LeaderPanel({ category }: { category: LeaderCategory }) {
  return (
    <SurfaceCard title={category.label}>
      <div className="leader-list">
        {category.leaders.map((leader, index) => (
          <Link key={leader.playerId} to={`/players/${leader.playerId}`} className="leader-row">
            <div className="leader-rank">{index + 1}</div>
            <NbaImage src={leader.headshot} alt="" className="leader-headshot" />
            <div className="leader-copy">
              <strong>{leader.fullName}</strong>
              <p>{leader.team?.code ?? "Svincolato"} · {formatNumber(leader.gamesPlayed, 0)} presenze</p>
            </div>
            <span className="leader-value">{leader.value.toFixed(1)}</span>
          </Link>
        ))}
      </div>
    </SurfaceCard>
  );
}
