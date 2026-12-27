import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useState } from "react";
import { DataStamp, ErrorState, LoadingState } from "../components/common/States";
import { apiGet } from "../lib/api";
import { buildPlayerHeadshotUrl } from "../lib/assets";
import "./RecordsPage.css";

type Board = Record<
  string,
  {
    player?: string;
    espnAthleteId?: string;
    nbaPlayerId?: number;
    startDate?: string;
    team: string;
    opponent: string;
    date: string;
    value: number;
    gameId?: string;
    newRecord?: boolean;
  }[]
>;
const labels: Record<string, string> = {
  PTS: "Punti",
  REB: "Rimbalzi",
  OREB: "Rimbalzi offensivi",
  DREB: "Rimbalzi difensivi",
  AST: "Assist",
  STL: "Rubate",
  BLK: "Stoppate",
  "3PT": "Triple segnate",
  FG: "Tiri dal campo segnati",
  FT: "Liberi segnati",
  MIN: "Minuti",
  "+/-": "Plus/minus",
  TO: "Palle perse",
  wins: "Vittorie consecutive",
  losses: "Sconfitte consecutive",
  points: "Punti segnati",
  margin: "Margine di vittoria",
  combined: "Punti combinati",
  allowed: "Meno punti subiti",
};

type Teams = Record<string, { name: string; code: string; logo: string }>;
const italian = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function recordDate(date: string) {
  if (/^\d{4}$/.test(date)) return "Stagione " + date;
  const [first, second, third] = date.split(/[-/]/).map(Number);
  const [year, month, day] = date.includes("/") ? [third, first, second] : [first, second, third];
  return italian.format(new Date(Date.UTC(year, month - 1, day)));
}

function Badge({
  src,
  label,
  fallback,
  large = false,
}: {
  src?: string;
  label: string;
  fallback: string;
  large?: boolean;
}) {
  const [failed, setFailed] = useState("");
  const size = large ? 42 : 22;
  return (
    <span className={large ? "record-avatar" : "record-logo"}>
      {src && failed !== src ? (
        <img src={src} width={size} height={size} loading="lazy" alt={label} onError={() => setFailed(src)} />
      ) : (
        <span aria-label={label} role="img">
          {fallback}
        </span>
      )}
    </span>
  );
}

export function RecordRow({ row: r, teams }: { row: Board[string][number]; teams: Teams }) {
  const team = teams[r.team];
  const opponent = teams[r.opponent];
  const portrait = r.espnAthleteId
    ? `https://a.espncdn.com/i/headshots/nba/players/full/${r.espnAthleteId}.png`
    : r.nbaPlayerId
      ? buildPlayerHeadshotUrl(r.nbaPlayerId)
      : undefined;
  const initials = r.player
    ?.split(" ")
    .filter((word) => !/^(Jr\.|II|III|IV)$/.test(word))
    .map((word) => word[0])
    .slice(0, 2)
    .join("");
  return (
    <>
      <Badge
        large
        src={r.player ? portrait : team?.logo}
        label={r.player ?? team?.name ?? r.team}
        fallback={initials ?? r.team}
      />
      <span className="record-info">
        <b>{r.player ?? team?.name ?? r.team}</b>
        {r.newRecord && <small>Nuovo record NBA</small>}
        <span className="record-match">
          {r.player && <Badge src={team?.logo} label={r.team} fallback={team?.code ?? r.team.slice(0, 3)} />}
          {!r.player && r.team}
          {r.opponent && (
            <>
              <span>{r.startDate ? "ultima vs" : "vs"}</span>
              <Badge
                src={opponent?.logo}
                label={r.opponent}
                fallback={opponent?.code ?? r.opponent.slice(0, 3)}
              />
            </>
          )}
        </span>
        <small>
          {r.startDate && r.startDate !== r.date && recordDate(r.startDate) + " – "}
          {recordDate(r.date)}
        </small>
      </span>
      <strong>{r.value}</strong>
    </>
  );
}

function Ranking({ title, board, teams }: { title: string; board: Board; teams: Teams }) {
  const [selected, select] = useState("");
  const key = board[selected] ? selected : Object.keys(board)[0];
  return (
    <section className="record-board">
      <h2>{title}</h2>
      {!key ? (
        <p>In attesa delle prime finali di stagione.</p>
      ) : (
        <>
          <select aria-label={title} value={key} onChange={(event) => select(event.target.value)}>
            {Object.keys(board).map((k) => (
              <option key={k} value={k}>
                {labels[k]}
              </option>
            ))}
          </select>
          <ol>
            {board[key].map((r, i) => {
              const content = <RecordRow row={r} teams={teams} />;
              return (
                <li key={i}>
                  {r.gameId ? <Link to={"/games/" + r.gameId}>{content}</Link> : <div>{content}</div>}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}

export function RecordsPage() {
  const query = useQuery({
    queryKey: ["records"],
    queryFn: () =>
      apiGet<{
        teamMediaByCode?: Teams;
        players: Board;
        teams: Board;
        history: Board;
        games: number;
        season: string;
      }>("/api/records"),
  });
  if (!query.data)
    return query.error ? (
      <ErrorState message={query.error.message} />
    ) : (
      <LoadingState label="Carico i record..." />
    );
  const { data, meta } = query.data;
  return (
    <main>
      <h1>Records</h1>
      <p>
        Regular season {data.season} · {data.games} partite concluse · Prestazioni in gara singola e strisce
        di squadra
      </p>
      {meta.updatedAt && <DataStamp updatedAt={meta.updatedAt} stale={meta.stale} />}
      <div className="record-grid">
        <Ranking teams={data.teamMediaByCode ?? {}} title="Record di stagione" board={data.players} />
        <Ranking teams={data.teamMediaByCode ?? {}} title="Record di squadra" board={data.teams} />
        <Ranking teams={data.teamMediaByCode ?? {}} title="All-time" board={data.history} />
      </div>
    </main>
  );
}
