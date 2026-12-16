import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { NbaImage } from "../../components/common/NbaImage";
import { DataStamp, EmptyState, ErrorState, LoadingState, PageHeader } from "../../components/common/States";
import { SurfaceCard } from "../../components/cards/SurfaceCard";
import { GameList } from "../../components/tables/GameList";
import { apiGet } from "../../lib/api";
import { formatConference, formatDivision, formatHeight, formatNumber, formatPlayoffStatus, formatPosition } from "../../lib/format";
import type { TeamDetail } from "../../lib/types";
import "./TeamDetailPage.css";

export function TeamDetailPage() {
  const params = useParams();
  const teamId = params.teamId ?? "";
  const query = useQuery({
    queryKey: ["team", teamId],
    queryFn: () => apiGet<TeamDetail>(`/api/teams/${teamId}`)
  });

  if (query.isLoading) {
    return <LoadingState label="Sto caricando il dettaglio della squadra..." />;
  }

  if (query.error && !query.data) {
    return <ErrorState message={query.error.message} />;
  }

  if (!query.data) {
    return <EmptyState label="Squadra non disponibile." />;
  }

  const { data, meta } = query.data;
  const coaches = Array.isArray(data.coaches) ? data.coaches : [];
  const roster = Array.isArray(data.roster) ? data.roster : [];
  const recentGames = Array.isArray(data.recentGames) ? data.recentGames : [];
  const upcomingGames = Array.isArray(data.upcomingGames) ? data.upcomingGames : [];

  return (
    <>
      <PageHeader
        title={data.name}
        description="Profilo squadra con rendimento stagionale, rosa, statistiche aggregate e ultime partite."
        showBackButton
      />
      {query.error ? <ErrorState message={query.error.message} /> : null}

      <SurfaceCard>
        <div className="team-detail-hero">
          <NbaImage src={data.logo} alt={`${data.name} logo`} className="team-logo-large" />
          <div className="team-detail-hero-copy">
            <span className="eyebrow">NBA Team Profile</span>
            <h1>{data.name}</h1>
            <p className="detail-subtitle">
              Profilo squadra, rosa, rendimento stagionale e ultime partite.
            </p>
            <p className="team-detail-hero-meta">
              {formatConference(data.conference)} · {formatDivision(data.division)} · {data.wins}-{data.losses} · {formatPlayoffStatus(data.playoffStatus)}
            </p>
          </div>
        </div>
      </SurfaceCard>

      <DataStamp updatedAt={meta.updatedAt} stale={meta.stale} />

      <div className="stats-grid">
        <div className="stat-box"><span>Arena</span><strong>{data.arena ?? "--"}</strong></div>
        <div className="stat-box"><span>Allenatore</span><strong>{coaches[0] ?? "--"}</strong></div>
        <div className="stat-box"><span>Anno di fondazione</span><strong>{data.foundedYear ?? "--"}</strong></div>
        <div className="stat-box">
          <span>Casa / trasferta</span>
          <strong>
            {data.homeRecord} · {data.awayRecord}
          </strong>
        </div>
      </div>

      {data.stats ? (
        <SurfaceCard title="Statistiche di squadra">
          <div className="stats-grid">
            <div className="stat-box">
              <span>Punti segnati</span>
              <strong>{formatNumber(data.stats.pointsPerGame)}</strong>
            </div>
            <div className="stat-box">
              <span>Punti concessi</span>
              <strong>{formatNumber(data.stats.opponentPointsPerGame)}</strong>
            </div>
            <div className="stat-box">
              <span>Rimbalzi</span>
              <strong>{formatNumber(data.stats.reboundsPerGame)}</strong>
            </div>
            <div className="stat-box">
              <span>Assist</span>
              <strong>{formatNumber(data.stats.assistsPerGame)}</strong>
            </div>
            <div className="stat-box">
              <span>Saldo netto</span>
              <strong>{formatNumber(data.stats.netRating)}</strong>
            </div>
            <div className="stat-box">
              <span>% al tiro</span>
              <strong>{formatNumber(data.stats.fgPct)}%</strong>
            </div>
          </div>
        </SurfaceCard>
      ) : null}

      <div className="team-detail-sections">
        <SurfaceCard title="Rosa">
          {roster.length > 0 ? (
            <div className="team-roster-grid">
              {roster.map((player) => (
                <Link key={player.playerId} to={`/players/${player.playerId}`} className="team-roster-card">
                  <div className="team-roster-card-head">
                    <NbaImage src={player.headshot} alt="" className="player-headshot-large" />
                    <div>
                      <strong>{player.fullName}</strong>
                      <p>
                        {formatPosition(player.position)} · #{player.jersey ?? "--"}
                      </p>
                    </div>
                  </div>
                  <div className="team-roster-meta">
                    <span>{formatHeight(player.height)}</span>
                    <span>{player.age ?? "--"} anni</span>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <EmptyState label="Rosa non disponibile." />
          )}
        </SurfaceCard>

        <div className="grid-2 team-games-grid">
          <SurfaceCard title="Ultime 5 partite">
            {recentGames.length > 0 ? (
              <div className="team-game-list">
                <GameList games={recentGames} teamId={data.teamId} />
              </div>
            ) : (
              <EmptyState label="Nessuna partita recente disponibile." />
            )}
          </SurfaceCard>
          <SurfaceCard title="Prossime 5 partite">
            {upcomingGames.length > 0 ? (
              <div className="team-game-list">
                <GameList games={upcomingGames} teamId={data.teamId} />
              </div>
            ) : (
              <EmptyState label="Nessuna partita programmata disponibile." />
            )}
          </SurfaceCard>
        </div>
      </div>
    </>
  );
}
