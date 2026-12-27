import { cache } from "../../cache/memoryCache.js";
import { getTeamIdentityByCode } from "../../config/teams.js";
import { getCurrentSeason, getSeasonPhase, TTL } from "../../config/season.js";
import type { ApiEnvelope, PlayerDetail, PlayerRecentGame, PlayersResponse, TeamReference } from "../../types/dto/index.js";
import { calculateAge, round, safeNumber } from "../../utils/date.js";
import { mapAllStatsRows, mapStatsRows } from "../../utils/stats.js";
import { loadPlayerCatalog, withTimeout } from "../shared/datasets.js";
import { toEnvelope } from "../shared/envelope.js";
import type { ServiceDeps } from "../shared/types.js";
import { loadEspnRoster } from "../shared/rosters.js";

type StatsRow = Record<string, unknown>;

function getInfoValue(row: StatsRow, keys: string[]) {
  for (const key of keys) {
    const actualKey = Object.keys(row).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
    const value = actualKey ? row[actualKey] : undefined;
    if (value !== undefined && value !== null && value !== "") {
      return String(value);
    }
  }

  return "";
}

interface PlayerFilters {
  search?: string;
  teamId?: number;
  position?: string;
  page?: number;
  pageSize?: number;
}

export function getResultFromWinnerFlag(winner: unknown) {
  if (winner === true) {
    return "W";
  }
  if (winner === false) {
    return "L";
  }
  return "";
}

function getTeamReferenceByCode(code: string): TeamReference | null {
  const team = getTeamIdentityByCode(code);
  return team
    ? { teamId: team.teamId, name: team.name, code: team.code, logo: team.logo }
    : null;
}

export function getPlayerGameTeams(matchup: string): Pick<PlayerRecentGame, "homeTeam" | "awayTeam"> {
  const match = matchup.match(/^\s*([A-Z]{2,4})\s+(vs\.?|@)\s+([A-Z]{2,4})\s*$/i);
  const firstTeam = match ? getTeamReferenceByCode(match[1]) : null;
  const secondTeam = match ? getTeamReferenceByCode(match[3]) : null;

  if (!match || !firstTeam || !secondTeam) {
    return { homeTeam: null, awayTeam: null };
  }

  return match[2] === "@"
    ? { awayTeam: firstTeam, homeTeam: secondTeam }
    : { homeTeam: firstTeam, awayTeam: secondTeam };
}

function getEspnTeamReference(competitor: StatsRow | undefined): TeamReference | null {
  const team = (competitor?.team as StatsRow | undefined) ?? {};
  return getTeamReferenceByCode(String(team.abbreviation ?? ""));
}

function normalizeName(name: string) {
  return name.normalize("NFD").replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

interface EspnLog {
  labels: string[];
  events: Record<string, {
    gameDate: string; gameResult: string; homeTeamId: string; homeTeamScore: string; awayTeamScore: string;
    team: { id: string; abbreviation: string }; opponent: { abbreviation: string };
  }>;
  seasonTypes: Array<{ displayName: string; categories: Array<{ events: Array<{ eventId: string; stats: string[] }> }> }>;
}

export function mapPlayerLog(payload: unknown): PlayerRecentGame[] {
  const log = payload as EspnLog;
  const games = new Map<string, PlayerRecentGame>();
  for (const season of log.seasonTypes) {
    if (!/regular season|playoffs|play-in|postseason/i.test(season.displayName)) continue;
    for (const { eventId, stats } of season.categories.flatMap(category => category.events)) {
      const event = log.events[eventId];
      if (!event || !["W", "L"].includes(event.gameResult) || !Number.isFinite(Date.parse(event.gameDate))) continue;
      const stat = (key: string) => Number(stats[log.labels.indexOf(key)] || NaN);
      const line = { minutes: stat("MIN"), points: stat("PTS"), assists: stat("AST"),
        rebounds: stat("REB"), steals: stat("STL"), blocks: stat("BLK") };
      const homeScore = Number(event.homeTeamScore);
      const awayScore = Number(event.awayTeamScore);
      if (!Object.values(line).every(Number.isFinite) || !(homeScore > 0 && awayScore > 0)) continue;
      const matchup = `${event.team.abbreviation} ${event.team.id === event.homeTeamId ? "vs" : "@"} ${event.opponent.abbreviation}`;
      games.set(eventId, { gameId: eventId, gameDate: new Date(event.gameDate).toISOString(),
        matchup, ...getPlayerGameTeams(matchup), homeScore, awayScore, result: event.gameResult, ...line });
    }
  }
  return [...games.values()].sort((a, b) => b.gameDate.localeCompare(a.gameDate)).slice(0, 5);
}

export function createPlayersService(deps: ServiceDeps) {
  return {
    async getPlayers(filters: PlayerFilters): Promise<ApiEnvelope<PlayersResponse>> {
      const state = await loadPlayerCatalog(deps);
      const search = filters.search?.trim().toLowerCase() ?? "";
      const page = filters.page && filters.page > 0 ? filters.page : 1;
      const pageSize = filters.pageSize && filters.pageSize > 0 ? Math.min(filters.pageSize, 50) : 30;

      const filtered = state.value.filter((player) => {
        const matchesSearch =
          search.length === 0 ||
          player.fullName.toLowerCase().includes(search) ||
          player.team?.name.toLowerCase().includes(search) === true;
        const matchesTeam = !filters.teamId || player.team?.teamId === filters.teamId;
        const matchesPosition = !filters.position || player.position?.includes(filters.position) === true;

        return matchesSearch && matchesTeam && matchesPosition;
      });

      const items = filtered.slice((page - 1) * pageSize, page * pageSize);

      return toEnvelope(
        {
          season: getCurrentSeason(),
          total: filtered.length,
          page,
          pageSize,
          items
        },
        state.updatedAt,
        Boolean(state.snapshotStale),
        ["cdn.nba.com/static/json/staticData/playerIndex.json", "stats.nba.com/playerindex", "content-api-prod.nba.com/public/1/leagues/nba/teams", "stats.nba.com/commonteamroster", "stats.nba.com/leaguedashplayerstats", "stats.nba.com/leagueleaders"],
        { fallbackAveragesAt: state.fallbackAt ?? (state.value.some(p=>p.statisticsStale) ? state.updatedAt : undefined) }
      );
    },

    async getPlayerDetail(playerId: number): Promise<ApiEnvelope<PlayerDetail>> {
      const store = deps.cache ?? cache;
      const key = `player-detail:v4:${getCurrentSeason()}:${playerId}`;
      const previous = await store.getCached<PlayerDetail>(key);
      const missing = (detail: PlayerDetail) => !detail.recentGames.length && (detail.averages?.gamesPlayed ?? 0) > 0;
      let catalogUpdatedAt = "";
      let incomplete: PlayerDetail | undefined;
      let ready!: () => void;
      const baseReady = new Promise<void>(resolve => { ready = resolve; });
      const load = async () => {
        const catalogState = await loadPlayerCatalog(deps);
        catalogUpdatedAt = catalogState.updatedAt;
        const base = catalogState.value.find((player) => player.playerId === playerId);
        if (!base) {
          throw new Error(`Player ${playerId} not found`);
        }

        incomplete = { ...base, birthDate:null, age:null, country:null, school:null, experience:null, draft:null, recentGames:[] };
        ready();
        // Cap enrichment calls (NBA Stats hangs to the provider timeout)
        // and skip playoff game logs outside the postseason: that call's
        // result is always empty in the regular season.
        const cap = <T,>(promise: Promise<T>, label: string) => withTimeout(promise, 3_500, label);
        const phase = getSeasonPhase();
        const [infoResult, gameLogsResult, playoffGameLogsResult, rosterResult] = await Promise.allSettled([
          cap(deps.client.getCommonPlayerInfo(playerId), "player info"),
          cap(deps.client.getPlayerGameLogs(playerId), "player game logs"),
          phase === "playoffs" || phase === "play-in"
            ? cap(deps.client.getPlayerGameLogs(playerId, "Playoffs"), "player playoff logs")
            : Promise.reject(new Error("Playoff logs not applicable in this phase")),
          base.team ? cap(loadEspnRoster(deps, base.team.teamId).then((state) => state.value), "player roster") : Promise.reject(new Error("Roster fallback unavailable"))
        ]);

        const info = infoResult.status === "fulfilled" && infoResult.value
          ? mapAllStatsRows<StatsRow>(infoResult.value).find((row) =>
              getInfoValue(row, ["DISPLAY_FIRST_LAST", "BIRTHDATE", "BIRTH_DATE", "COUNTRY"]).length > 0
            ) ?? mapStatsRows<StatsRow>(infoResult.value)[0] ?? {}
          : {};
        const normalizedName = normalizeName(base.fullName);
        const rosterAthlete = rosterResult.status === "fulfilled"
          ? rosterResult.value.athletes.find((athlete) =>
              normalizeName(athlete.fullName) === normalizedName
            )
          : undefined;
        const rosterPosition = rosterAthlete?.position as Record<string, unknown> | undefined;
        const allGameLogs = [
          ...(playoffGameLogsResult.status === "fulfilled" && playoffGameLogsResult.value ? mapStatsRows<StatsRow>(playoffGameLogsResult.value) : []),
          ...(gameLogsResult.status === "fulfilled" && gameLogsResult.value ? mapStatsRows<StatsRow>(gameLogsResult.value) : [])
        ].sort((a, b) => {
          const dateA = new Date(String(a.GAME_DATE ?? 0)).getTime();
          const dateB = new Date(String(b.GAME_DATE ?? 0)).getTime();
          return dateB - dateA;
        });

        let recentGames: PlayerRecentGame[] = allGameLogs
          .filter(row => Number.isFinite(Date.parse(String(row.GAME_DATE))) && (row.GAME_ID || row.Game_ID))
          .slice(0, 5)
          .map((row) => {
            const matchup = String(row.MATCHUP ?? "");
            return {
              gameId: String(row.GAME_ID ?? row.Game_ID ?? ""),
              gameDate: new Date(String(row.GAME_DATE ?? new Date().toISOString())).toISOString(),
              matchup,
              ...getPlayerGameTeams(matchup),
              result: String(row.WL ?? "").trim().toUpperCase() === "W" ? "W" : String(row.WL ?? "").trim().toUpperCase() === "L" ? "L" : "",
              minutes: round(safeNumber(row.MIN)),
              points: safeNumber(row.PTS),
              rebounds: safeNumber(row.REB),
              assists: safeNumber(row.AST),
              steals: safeNumber(row.STL),
              blocks: safeNumber(row.BLK)
            };
          });

        if (rosterAthlete && deps.client.getEspnPlayerLog) {
          const log = await cap(deps.client.getEspnPlayerLog(rosterAthlete.id), "ESPN player log")
            .then(mapPlayerLog).catch(() => []);
          if (log.length && log.length >= recentGames.length &&
              (!recentGames.length || log[0].gameDate >= recentGames[0].gameDate)) recentGames = log;
        }

        if (recentGames.length < 5 && base.team && deps.client.getEspnTeamSchedule && deps.client.getEspnGameSummary) {
          const scheduleResult = await Promise.allSettled([
            cap(deps.client.getEspnTeamSchedule(base.team.teamId), "ESPN schedule")
          ]);
          const events = scheduleResult[0].status === "fulfilled"
            ? ((scheduleResult[0].value as { events?: Array<Record<string, unknown>> }).events ?? [])
            : [];
          const completedEvents = events
            .filter((event) => {
              const status = (event.competitions as Array<Record<string, unknown>> | undefined)?.[0]
                ?.status as Record<string, unknown> | undefined;
              return status?.type && (status.type as Record<string, unknown>).completed === true;
            })
            .sort((left, right) => String(right.date ?? "").localeCompare(String(left.date ?? "")))
            .slice(0, 5);
          const summaries = await Promise.allSettled(
            completedEvents.map((event) => cap(deps.client.getEspnGameSummary!(String(event.id)), "ESPN summary"))
          );
          const fallbackGames = summaries.flatMap((summary, index) => {
            if (summary.status !== "fulfilled") {
              return [];
            }
            const payload = summary.value as {
              boxscore?: { players?: Array<Record<string, unknown>> };
            };
            const athlete = payload.boxscore?.players
              ?.flatMap(group => (group.statistics as StatsRow[] | undefined) ?? [])
              .flatMap(stat => (stat.athletes as StatsRow[] | undefined) ?? [])
              .find(candidate => normalizeName(String((candidate.athlete as StatsRow)?.displayName ?? "")) === normalizedName);
            const stats = athlete?.stats as string[] | undefined;
            if (athlete?.didNotPlay || !stats?.length || stats.length < 10) return [];
            const competition = (completedEvents[index].competitions as Array<Record<string, unknown>> | undefined)?.[0];
            const competitors = (competition?.competitors as Array<Record<string, unknown>> | undefined) ?? [];
            const homeCompetitor = competitors.find((competitor) => competitor.homeAway === "home");
            const awayCompetitor = competitors.find((competitor) => competitor.homeAway === "away");
            const result = competitors.find((competitor) =>
              String((competitor.team as Record<string, unknown> | undefined)?.abbreviation ?? "").toLowerCase() ===
              base.team?.code.toLowerCase()
            );
            const score = (team?: StatsRow) => Number((team?.score as StatsRow)?.value ?? team?.score) || undefined;
            return [{
              homeScore: score(homeCompetitor),
              awayScore: score(awayCompetitor),
              gameId: String(completedEvents[index].id ?? ""),
              gameDate: new Date(String(completedEvents[index].date ?? new Date().toISOString())).toISOString(),
              matchup: String(completedEvents[index].name ?? ""),
              homeTeam: getEspnTeamReference(homeCompetitor),
              awayTeam: getEspnTeamReference(awayCompetitor),
              result: getResultFromWinnerFlag(result?.winner),
              minutes: round(safeNumber(stats[0])),
              points: safeNumber(stats[1]),
              rebounds: safeNumber(stats[5]),
              assists: safeNumber(stats[6]),
              steals: safeNumber(stats[8]),
              blocks: safeNumber(stats[9])
            }];
          });
          // Merge by date: ESPN log may return 1 game while team
          // summaries have the rest (Gordon case).
          const byDate = new Map(recentGames.map(g => [g.gameDate.slice(0, 10), g]));
          for (const g of fallbackGames) if (!byDate.has(g.gameDate.slice(0, 10))) byDate.set(g.gameDate.slice(0, 10), g);
          recentGames = [...byDate.values()].sort((x, y) => y.gameDate.localeCompare(x.gameDate)).slice(0, 5);
        }

        const old = previous?.value.recentGames ?? [];
        if (old.length > recentGames.length || (old.length && old[0].gameDate > recentGames[0]?.gameDate)) {
          throw new Error("Incomplete player game log");
        }
        for (const game of recentGames) {
          const saved = old.find(entry => entry.gameId === game.gameId);
          if (saved) {
            game.homeScore ??= saved.homeScore;
            game.awayScore ??= saved.awayScore;
          }
        }
        const prior = previous?.value;
        const birthDate =
          getInfoValue(info, ["BIRTHDATE", "BIRTH_DATE"]) ||
          getInfoValue((rosterAthlete ?? {}) as StatsRow, ["birthDate", "dateOfBirth"]) ||
          prior?.birthDate || null;
        const draftParts = [
          getInfoValue(info, ["DRAFT_YEAR"]) ? `Anno ${getInfoValue(info, ["DRAFT_YEAR"])}` : "",
          getInfoValue(info, ["DRAFT_ROUND"]) ? `Round ${getInfoValue(info, ["DRAFT_ROUND"])}` : "",
          getInfoValue(info, ["DRAFT_NUMBER"]) ? `Pick ${getInfoValue(info, ["DRAFT_NUMBER"])}` : ""
        ].filter(Boolean);

        const detail = {
          ...base,
          averages: base.averages ?? prior?.averages ?? null,
          position: base.position ?? (String(rosterPosition?.abbreviation ?? "") || null),
          height: base.height ?? (String(rosterAthlete?.displayHeight ?? "") || null),
          weight: base.weight ?? (String(rosterAthlete?.displayWeight ?? "") || null),
          birthDate,
          age: calculateAge(birthDate),
          country: getInfoValue(info, ["COUNTRY", "COUNTRY_CODE"]) || prior?.country || null,
          school: getInfoValue(info, ["SCHOOL", "COLLEGE"]) || prior?.school || null,
          experience: getInfoValue(info, ["SEASON_EXP", "EXPERIENCE"]) || prior?.experience || null,
          draft: draftParts.length > 0 ? draftParts.join(" - ") : prior?.draft || null,
          recentGames
        } satisfies PlayerDetail;
        if (missing(detail)) {
          incomplete = detail;
          throw new Error("Player games unavailable");
        }
        return detail;
      };
      const result = previous && !previous.stale && !missing(previous.value)
        ? Promise.resolve(previous)
        : (previous && !missing(previous.value) ? store.getOrLoad(key, TTL.profile, load) : store.refresh(key, TTL.profile, load)).catch(error => {
            if (!previous && incomplete) return { value: incomplete, stale: true, updatedAt: catalogUpdatedAt };
            if (!previous) throw error;
            return { ...previous, stale: true };
          });

      const state = await withTimeout(result, 800, "player profile").catch(() => {
        if (previous) return { ...previous, stale: true };
        return Promise.race([result, baseReady.then(() => ({
          value: incomplete!, updatedAt: catalogUpdatedAt, stale: true
        }))]);
      });
      return toEnvelope(state.value, state.updatedAt, state.stale || missing(state.value), [
        "site.web.api.espn.com/gamelog",
        "stats.nba.com/commonplayerinfo",
        "stats.nba.com/playergamelog"
      ]);
    }
  };
}
