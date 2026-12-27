import seed from "./seed.json" with { type: "json" };
import history from "./history.json" with { type: "json" };
import { addBox, finish, type Dataset } from "./builder.js";
import type { KVNamespace } from "../../cache/kv.js";
import { getCurrentSeason, seasonStartDate, seasonEndDate } from "../../config/season.js";
import type { ServiceDeps } from "../shared/types.js";
import { mapEspnScoreboardGames, espnChunkKey, splitRangeIntoMonthlyChunks } from "../shared/datasets.js";
import { toEnvelope } from "../shared/envelope.js";
import type { GameSummary } from "../../types/dto/index.js";
import { TEAM_DIRECTORY, getTeamIdentityByCode } from "../../config/teams.js";

const key = "records:v1";
async function read(kv?: KVNamespace): Promise<Dataset> {
  const season = getCurrentSeason();
  const saved = await kv?.get<Dataset>(key, "json");
  if (saved?.season === season) {
    // Older v1 snapshots lack media IDs and streak starts. Keep their rankings and freshness.
    if (season === seed.season) {
      const ids = new Map(
        Object.values(seed.players)
          .flat()
          .map((r) => [r.gameId + ":" + r.player, r.espnAthleteId]),
      );
      for (const row of Object.values(saved.players).flat()) {
        row.espnAthleteId ??= ids.get(row.gameId + ":" + row.player);
      }
    }
    if (["wins", "losses"].some((k) => saved.teams[k]?.some((r) => !r.startDate))) {
      const rebuilt = { ...saved };
      finish(rebuilt);
      saved.teams = rebuilt.teams;
    }
    return saved;
  }
  if (season === seed.season) return seed;
  return { season, updatedAt: "", finals: {}, players: {}, teams: {} };
}

// Current franchise marks for historical aliases, not period-specific artwork.
const franchises: Record<string, string> = {
  PHW: "GSW",
  SFW: "GSW",
  SYR: "PHI",
  NJN: "BKN",
  STL: "ATL",
  MNL: "LAL",
  KCK: "SAC",
  Packers: "WAS",
};
function teamMedia(code: string) {
  const team =
    getTeamIdentityByCode(franchises[code] ?? code) ?? TEAM_DIRECTORY.find((t) => t.nickname === code);
  return team && { name: team.name, logo: team.logo, code: team.code };
}

export async function records(kv?: KVNamespace) {
  const { finals, ...data } = await read(kv);
  const codes = new Set(
    [data.players, data.teams, history].flatMap((board) =>
      Object.values(board)
        .flat()
        .flatMap((row) => [row.team, row.opponent]),
    ),
  );
  const teamMediaByCode = Object.fromEntries([...codes].map((code) => [code, teamMedia(code)]));
  return toEnvelope(
    { ...data, history, teamMediaByCode, games: Object.keys(finals).length },
    data.updatedAt,
    Object.values(finals).some((game) => game.pending) ||
      !data.updatedAt ||
      Date.now() - Date.parse(data.updatedAt) > 36 * 3600000,
    ["ESPN", "Land of Basketball", "StatMuse"],
  );
}

export async function updateRecords({ client, cache, runtimeEnv }: ServiceDeps) {
  const kv = runtimeEnv?.cache;
  if (!kv || !cache || !client.getEspnGameSummary) return;
  const data = structuredClone(await read(kv));
  let changed = false;
  const aliases: Record<string, string> = {
    NOP: "NO",
    SAS: "SA",
    NYK: "NY",
    GSW: "GS",
    UTA: "UTAH",
    WAS: "WSH",
  };
  function include(game: GameSummary) {
    if (game.phase !== "regular-season" || game.status !== "final" || data.finals[game.gameId]) return;
    const { homeTeam: home, awayTeam: away } = game;
    if (!home.score || !away.score || home.score === away.score) return;
    data.finals[game.gameId] = {
      date: new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York" }).format(
        new Date(game.dateTimeUtc),
      ),
      scores: {
        [aliases[home.code] ?? home.code]: home.score,
        [aliases[away.code] ?? away.code]: away.score,
      },
      pending: true,
    };
    changed = true;
  }
  const months = splitRangeIntoMonthlyChunks(seasonStartDate(data.season), seasonEndDate(data.season));
  for (const month of months) {
    if (month.from > new Date().toISOString().slice(0, 10)) break;
    const saved = await cache.getCached<GameSummary[]>(espnChunkKey(month));
    for (const game of saved?.value ?? []) {
      include(game);
    }
  }
  // The monthly calendar can lag the last night's finals.
  for (const offset of [1, 0]) {
    // At 00:00 UTC the US scoreboard is still on the previous date.
    const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York" }).format(
      new Date(Date.now() - offset * 86400000),
    );
    const board = await client.getEspnScoreboardByDate?.(date).catch(() => null);
    if (board)
      for (const game of mapEspnScoreboardGames(board)) {
        include(game);
      }
  }
  const pending = Object.keys(data.finals)
    .filter((id) => data.finals[id].pending)
    .sort((a, b) => data.finals[b].date.localeCompare(data.finals[a].date))
    .slice(0, 16);
  for (let i = 0; i < pending.length; i += 4) {
    const boxes = await Promise.allSettled(
      pending.slice(i, i + 4).map((id) => client.getEspnGameSummary!(id)),
    );
    for (const box of boxes) {
      if (box.status === "fulfilled" && box.value && addBox(data, box.value, history)) changed = true;
    }
  }
  if (changed) {
    finish(data);
    await kv.put(key, JSON.stringify(data));
  }
}
