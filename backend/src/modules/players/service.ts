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
        state.stale,
        ["cdn.nba.com/static/json/staticData/playerIndex.json", "stats.nba.com/playerindex", "content-api-prod.nba.com/public/1/leagues/nba/teams", "stats.nba.com/commonteamroster", "stats.nba.com/leaguedashplayerstats", "stats.nba.com/leagueleaders"]
      );
    },

    async getPlayerDetail(playerId: number): Promise<ApiEnvelope<PlayerDetail>> {
      const state = await (deps.cache ?? cache).getOrLoad(`player-detail:v4:${getCurrentSeason()}:${playerId}`, TTL.profile, async () => {
        const catalogState = await loadPlayerCatalog(deps);
        const base = catalogState.value.find((player) => player.playerId === playerId);
        if (!base) {
          throw new Error(`Player ${playerId} not found`);
        }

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
        const normalizedName = base.fullName.trim().toLowerCase();
        const rosterAthlete = rosterResult.status === "fulfilled"
          ? rosterResult.value.athletes.find((athlete) =>
              athlete.fullName.trim().toLowerCase() === normalizedName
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

        let recentGames = allGameLogs
          .slice(0, 5)
          .map((row) => {
            const matchup = String(row.MATCHUP ?? "");
            return {
              gameId: String(row.GAME_ID ?? ""),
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

        if (recentGames.length === 0 && base.team && deps.client.getEspnTeamSchedule && deps.client.getEspnGameSummary) {
          const scheduleResult = await Promise.allSettled([
            deps.client.getEspnTeamSchedule(base.team.teamId)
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
            completedEvents.map((event) => deps.client.getEspnGameSummary!(String(event.id)))
          );
          const normalizedName = base.fullName.trim().toLowerCase();
          recentGames = summaries.flatMap((summary, index) => {
            if (summary.status !== "fulfilled") {
              return [];
            }
            const payload = summary.value as {
              boxscore?: { players?: Array<Record<string, unknown>> };
            };
            const playerGroup = payload.boxscore?.players?.find((group) =>
              ((group.statistics as Array<Record<string, unknown>> | undefined) ?? []).some((stat) =>
                ((stat.athletes as Array<Record<string, unknown>> | undefined) ?? []).some((athlete) =>
                  String((athlete.athlete as Record<string, unknown> | undefined)?.displayName ?? "")
                    .trim()
                    .toLowerCase() === normalizedName
                )
              )
            );
            const athlete = ((playerGroup?.statistics as Array<Record<string, unknown>> | undefined) ?? [])
              .flatMap((stat) => (stat.athletes as Array<Record<string, unknown>> | undefined) ?? [])
              .find((candidate) =>
                String((candidate.athlete as Record<string, unknown> | undefined)?.displayName ?? "")
                  .trim()
                  .toLowerCase() === normalizedName
              ) as Record<string, unknown> | undefined;
            if (!athlete) {
              return [];
            }
            const stats = (athlete.stats as string[] | undefined) ?? [];
            const competition = (completedEvents[index].competitions as Array<Record<string, unknown>> | undefined)?.[0];
            const competitors = (competition?.competitors as Array<Record<string, unknown>> | undefined) ?? [];
            const homeCompetitor = competitors.find((competitor) => competitor.homeAway === "home");
            const awayCompetitor = competitors.find((competitor) => competitor.homeAway === "away");
            const result = competitors.find((competitor) =>
              String((competitor.team as Record<string, unknown> | undefined)?.abbreviation ?? "").toLowerCase() ===
              base.team?.code.toLowerCase()
            );
            return [{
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
        }

        const birthDate =
          getInfoValue(info, ["BIRTHDATE", "BIRTH_DATE"]) ||
          getInfoValue((rosterAthlete ?? {}) as StatsRow, ["birthDate", "dateOfBirth"]) ||
          null;
        const draftParts = [
          getInfoValue(info, ["DRAFT_YEAR"]) ? `Anno ${getInfoValue(info, ["DRAFT_YEAR"])}` : "",
          getInfoValue(info, ["DRAFT_ROUND"]) ? `Round ${getInfoValue(info, ["DRAFT_ROUND"])}` : "",
          getInfoValue(info, ["DRAFT_NUMBER"]) ? `Pick ${getInfoValue(info, ["DRAFT_NUMBER"])}` : ""
        ].filter(Boolean);

        return {
          ...base,
          position: base.position ?? (String(rosterPosition?.abbreviation ?? "") || null),
          height: base.height ?? (String(rosterAthlete?.displayHeight ?? "") || null),
          weight: base.weight ?? (String(rosterAthlete?.displayWeight ?? "") || null),
          birthDate,
          age: calculateAge(birthDate),
          country: getInfoValue(info, ["COUNTRY", "COUNTRY_CODE"]) || null,
          school: getInfoValue(info, ["SCHOOL", "COLLEGE"]) || null,
          experience: getInfoValue(info, ["SEASON_EXP", "EXPERIENCE"]) || null,
          draft: draftParts.length > 0 ? draftParts.join(" - ") : null,
          recentGames
        } satisfies PlayerDetail;
      });

      return toEnvelope(state.value, state.updatedAt, state.stale, [
        "stats.nba.com/commonplayerinfo",
        "stats.nba.com/playergamelogs"
      ]);
    }
  };
}
