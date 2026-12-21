import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { apiGet } from "../../lib/api";
import type { HomeResponse } from "../../lib/types";
import { GameScore } from "../../components/common/GameScore";
import { DataStamp, EmptyState, ErrorState, LoadingState, PageHeader } from "../../components/common/States";
import { NbaImage } from "../../components/common/NbaImage";
import { SurfaceCard } from "../../components/cards/SurfaceCard";
import { LeaderPanel } from "../../components/cards/LeaderPanel";
import { GameList } from "../../components/tables/GameList";
import { StandingsTable } from "../../components/tables/StandingsTable";
import { formatConference, formatDate, formatGameDateLabel, formatGameStatusText } from "../../lib/format";
import type { StandingsResponse } from "../../lib/types";
import "./HomePage.css";

export function HomePage() {
  const homeQuery = useQuery({
    queryKey: ["home"],
    queryFn: () => apiGet<HomeResponse>("/api/home"),
    refetchInterval: 60_000
  });
  const standingsQuery = useQuery({
    queryKey: ["standings"],
    queryFn: () => apiGet<StandingsResponse>("/api/standings"),
    refetchInterval: 60_000
  });

  const data = homeQuery.data?.data;
  return (
    <>
      <PageHeader
        title="Home"
        description="Dati NBA aggiornati, classifica e partite in un'unica vista."
      />

      <section className="home-standings-section">
        <div className="home-section-heading">
          <div>
            <p className="eyebrow">Stagione regolare</p>
            <h2>{standingsQuery.data?.meta.stale || standingsQuery.error ? "Classifica" : "Classifica aggiornata"}</h2>
          </div>
          <Link to="/standings" className="home-section-link">
            Vista completa
          </Link>
        </div>
        {standingsQuery.error ? <ErrorState message={standingsQuery.error.message} /> : null}
        {standingsQuery.isLoading ? <LoadingState label="Sto caricando la classifica..." /> : null}
        {standingsQuery.data ? (
          <>
          <DataStamp updatedAt={standingsQuery.data.meta.updatedAt} stale={standingsQuery.data.meta.stale || Boolean(standingsQuery.error)} />
          <div className="grid-2 home-standings-grid">
            <SurfaceCard title="Conference Ovest">
              <StandingsTable teams={standingsQuery.data.data.west} />
            </SurfaceCard>
            <SurfaceCard title="Conference Est">
              <StandingsTable teams={standingsQuery.data.data.east} />
            </SurfaceCard>
          </div>
          </>
        ) : null}
      </section>

      {homeQuery.error ? <ErrorState message={homeQuery.error.message} /> : null}
      {homeQuery.isLoading ? <LoadingState label="Sto caricando la panoramica NBA..." /> : null}
      {!homeQuery.isLoading && !homeQuery.error && !data ? <EmptyState label="Nessun dato home disponibile." /> : null}
      {data && homeQuery.data ? (
      <>
      <DataStamp updatedAt={homeQuery.data.meta.updatedAt} stale={homeQuery.data.meta.stale || Boolean(homeQuery.error)} dataStatus={homeQuery.data.meta.dataStatus} />
      {data.featuredGame ? (
        <SurfaceCard title="Partita in evidenza" subtitle="La sfida piu` rilevante del momento">
          <Link to={`/games/${data.featuredGame.gameId}`} className="game-card home-featured-game">
            <div className="game-card-head">
              <span>
                {data.featuredGame.status === "scheduled"
                  ? formatDate(data.featuredGame.dateTimeUtc)
                  : formatGameDateLabel(data.featuredGame)}
              </span>
              <span className="home-featured-game-status">{formatGameStatusText(data.featuredGame)}</span>
            </div>
            <div className="game-matchup">
              <div className="game-team">
                <NbaImage src={data.featuredGame.awayTeam.logo} alt="" className="mini-logo" />
                <strong title={data.featuredGame.awayTeam.name}>{data.featuredGame.awayTeam.name}</strong>
              </div>
              <strong className="game-score-pair"><GameScore game={data.featuredGame} /></strong>
              <div className="game-team game-team-right">
                <strong title={data.featuredGame.homeTeam.name}>{data.featuredGame.homeTeam.name}</strong>
                <NbaImage src={data.featuredGame.homeTeam.logo} alt="" className="mini-logo" />
              </div>
            </div>
          </Link>
        </SurfaceCard>
      ) : null}

      <div className="grid-2">
        <SurfaceCard title={`Capolista ${formatConference("East", true)}`}>
          {data.conferenceLeaders.east ? (
            <Link to={`/teams/${data.conferenceLeaders.east.teamId}`} className="entity-card">
              <div className="entity-card-head">
                <NbaImage src={data.conferenceLeaders.east.logo} alt="" />
                <div>
                  <strong>{data.conferenceLeaders.east.name}</strong>
                  <p>
                    {data.conferenceLeaders.east.wins}-{data.conferenceLeaders.east.losses} · Posizione{" "}
                    {data.conferenceLeaders.east.conferenceRank}
                  </p>
                </div>
              </div>
            </Link>
          ) : (
            <EmptyState label="Nessuna capolista dell'Est disponibile." />
          )}
        </SurfaceCard>

        <SurfaceCard title={`Capolista ${formatConference("West", true)}`}>
          {data.conferenceLeaders.west ? (
            <Link to={`/teams/${data.conferenceLeaders.west.teamId}`} className="entity-card">
              <div className="entity-card-head">
                <NbaImage src={data.conferenceLeaders.west.logo} alt="" />
                <div>
                  <strong>{data.conferenceLeaders.west.name}</strong>
                  <p>
                    {data.conferenceLeaders.west.wins}-{data.conferenceLeaders.west.losses} · Posizione{" "}
                    {data.conferenceLeaders.west.conferenceRank}
                  </p>
                </div>
              </div>
            </Link>
          ) : (
            <EmptyState label="Nessuna capolista dell'Ovest disponibile." />
          )}
        </SurfaceCard>
      </div>

      <div className="grid-3">
        {data.playerLeaders.map((category: HomeResponse["playerLeaders"][number]) => (
          <LeaderPanel key={category.key} category={category} />
        ))}
      </div>

      <div className="grid-2 home-games-layout">
        <SurfaceCard title="Partite di oggi">
          {data.todayGames.length > 0 ? <GameList games={data.todayGames} /> : <EmptyState label={homeQuery.data.meta.stale ? "Partite di oggi da verificare." : "Oggi non risultano partite."} />}
        </SurfaceCard>
        <SurfaceCard title="Prossime partite">
          {data.upcomingGames.length > 0 ? (
            <GameList games={data.upcomingGames} />
          ) : (
            <EmptyState label={homeQuery.data.meta.stale ? "Calendario da verificare." : "Non ci sono ancora partite in calendario in questo intervallo."} />
          )}
        </SurfaceCard>
      </div>

      <section className="hero-card hero-card-secondary">
        <p className="eyebrow">Home</p>
        <h2 className="hero-title">Panoramica rapida della stagione NBA {data.season}</h2>
        <p className="hero-copy">
          Dalla home puoi passare subito ai playoff, controllare squadre e giocatori, consultare il calendario e vedere
          i leader statistici in un'unica interfaccia.
        </p>
        <div className="pill-row">
          <span className="metric-pill">{data.todayGames.length} partite oggi</span>
          <span className="metric-pill">{data.upcomingGames.length} partite in arrivo</span>
          <span className="metric-pill">{data.playerLeaders.length} classifiche leader</span>
        </div>
      </section>
      </>
      ) : null}
    </>
  );
}
