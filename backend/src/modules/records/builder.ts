export const categories = [
  "PTS",
  "REB",
  "OREB",
  "DREB",
  "AST",
  "STL",
  "BLK",
  "3PT",
  "FG",
  "FT",
  "MIN",
  "+/-",
  "TO",
];
export interface Entry {
  team: string;
  opponent: string;
  date: string;
  gameId: string;
  value: number;
  player?: string;
  espnAthleteId?: string;
  startDate?: string;
  newRecord?: boolean;
}
type Board = Record<string, Entry[]>;
interface Box {
  header: {
    id: string;
    gameNote?: string;
    season: { type: number; year: number };
    competitions: {
      date: string;
      status: { type: { completed: boolean } };
      competitors: { team: { abbreviation: string }; score: string }[];
    }[];
  };
  boxscore: {
    players: {
      team: { abbreviation: string };
      statistics: {
        labels: string[];
        athletes: { athlete: { id?: string; displayName: string }; stats: string[]; didNotPlay?: boolean }[];
      }[];
    }[];
  };
}
export interface Dataset {
  season: string;
  updatedAt: string;
  players: Board;
  teams: Board;
  finals: Record<string, { pending?: boolean; date: string; scores: Record<string, number> }>;
}

function rank(board: Board, key: string, row: Entry, low = false) {
  const list = (board[key] ??= []);
  list.push(row);
  list.sort((a, b) => (low ? a.value - b.value : b.value - a.value) || a.date.localeCompare(b.date));
  if (list.length > 10) list.pop();
}

export function addBox(data: Dataset, input: unknown, history: Record<string, { value: number }[]>) {
  const { header, boxscore } = input as Box;
  if (
    !header?.competitions?.length ||
    !boxscore?.players ||
    /NBA Cup Championship/i.test(header.gameNote ?? "")
  )
    return false;
  const gameId = header.id;
  const game = header.competitions[0];
  if (
    !gameId ||
    (data.finals[gameId] && !data.finals[gameId].pending) ||
    header.season.type !== 2 ||
    header.season.year !== Number(data.season.slice(0, 4)) + 1 ||
    !game.status.type.completed
  )
    return false;
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York" }).format(new Date(game.date));
  const scores = Object.fromEntries(game.competitors.map((c) => [c.team.abbreviation, Number(c.score)]));
  const rows: [string, Entry][] = [];
  if (boxscore.players.length !== 2) return false;
  for (const side of boxscore.players) {
    const team = side.team.abbreviation;
    const opponent = Object.keys(scores).find((t) => t !== team);
    const line = side.statistics[0];
    if (!line || !opponent || !scores[team] || !categories.every((k) => line.labels.includes(k)))
      return false;
    let points = 0;
    for (const a of line.athletes) {
      if (a.didNotPlay || !a.stats.length) continue;
      for (const key of categories) {
        const value = parseInt(a.stats[line.labels.indexOf(key)], 10);
        if (!Number.isFinite(value)) continue;
        if (key === "PTS") points += value;
        const best = history[key]?.[0]?.value;
        rows.push([
          key,
          {
            player: a.athlete.displayName,
            espnAthleteId: a.athlete.id,
            team,
            opponent,
            date,
            gameId,
            value,
            newRecord: (best !== undefined && value > best) || undefined,
          },
        ]);
      }
    }
    if (points !== scores[team]) return false;
  }
  for (const [key, row] of rows) rank(data.players, key, row);
  data.finals[gameId] = { date, scores };
  return true;
}

export function finish(data: Dataset) {
  const board: Board = {};
  const runs: Record<string, number> = {};
  const active = new Map<string, Entry>();
  for (const [gameId, { date, scores }] of Object.entries(data.finals).sort((a, b) =>
    a[1].date.localeCompare(b[1].date),
  )) {
    for (const team of Object.keys(scores)) {
      const opponent = Object.keys(scores).find((t) => t !== team)!;
      const row = { gameId, date, team, opponent };
      const delta = scores[team] - scores[opponent];
      const sign = Math.sign(delta);
      runs[team] = sign + (Math.sign(runs[team]) === sign ? runs[team] : 0);
      const key = sign > 0 ? "wins" : "losses";
      const streak: Entry = { ...row, value: Math.abs(runs[team]) };
      if (streak.value === 1) {
        streak.startDate = date;
        active.set(team, streak);
        (board[key] ??= []).push(streak);
      } else Object.assign(active.get(team)!, streak);
      rank(board, "points", { ...row, value: scores[team] });
      rank(board, "allowed", { ...row, value: scores[opponent] }, true);
      if (delta > 0) {
        rank(board, "margin", { ...row, value: delta });
        rank(board, "combined", { ...row, value: scores[team] + scores[opponent] });
      }
    }
  }
  for (const key of ["wins", "losses"]) {
    board[key] = (board[key] ?? []).sort((a, b) => b.value - a.value).slice(0, 10);
  }
  data.teams = board;
  data.updatedAt = new Date().toISOString();
}
