import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useState } from "react";
import { DataStamp, ErrorState, LoadingState } from "../components/common/States";
import { apiGet } from "../lib/api";
import "./RecordsPage.css";

type Board = Record<
  string,
  {
    player?: string;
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

function Ranking({ title, board }: { title: string; board: Board }) {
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
              const content = (
                <>
                  <span>
                    {r.player ?? r.team}
                    {r.newRecord && " · Nuovo record NBA"}
                    <small>
                      {r.player && r.team} vs {r.opponent} · {r.date.length === 4 ? "Stagione " + r.date : r.date}
                    </small>
                  </span>
                  <strong>{r.value}</strong>
                </>
              );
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
        Regular season {data.season} · {data.games} partite concluse · Prestazioni in gara singola e strisce di
        squadra
      </p>
      {meta.updatedAt && <DataStamp updatedAt={meta.updatedAt} stale={meta.stale} />}
      <div className="record-grid">
        <Ranking title="Record di stagione" board={data.players} />
        <Ranking title="Record di squadra" board={data.teams} />
        <Ranking title="All-time" board={data.history} />
      </div>
    </main>
  );
}
