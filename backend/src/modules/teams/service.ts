import { mapAllStatsRows, mapStatsRows } from "../../utils/stats.js";
import type { ApiEnvelope, GameSummary, StandingsRow, TeamDetail, TeamsResponse } from "../../types/dto/index.js";
import { getCurrentSeason, TTL } from "../../config/season.js";
import { cache } from "../../cache/memoryCache.js";
import { getTeamIdentity, getTeamIdentityByCode } from "../../config/teams.js";
import { buildPlayerHeadshotUrl } from "../../utils/assets.js";
import { standingsKey, loadEspnTeamScheduleGames, loadPlayerCatalog, loadRecentGames, loadScheduleSnapshotGames, loadStandings, loadTeamStats, splitByConference, withTimeout } from "../shared/datasets.js";
import { toEnvelope } from "../shared/envelope.js";
import type { ServiceDeps } from "../shared/types.js";

type StatsRow = Record<string, unknown>;

function getNullableNumber(row: StatsRow, key: string) {
  const value = row[key];

  if (value === undefined || value === null || value === "") {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function getRecentGameScores(row: StatsRow) {
  const teamScore = getNullableNumber(row, "PTS");
  const plusMinus = getNullableNumber(row, "PLUS_MINUS");
  const opponentScore = teamScore !== null && plusMinus !== null ? Math.round(teamScore - plusMinus) : null;

  return {
    teamScore,
    opponentScore
  };
}

function hasReliableFinalScore(game: GameSummary) {
  return game.status === "final" && game.homeTeam.score !== null && game.awayTeam.score !== null && game.homeTeam.score + game.awayTeam.score > 0;
}

function buildFallbackRecentGame(teamId: number, row: StatsRow): GameSummary {
  const team = getTeamIdentity(teamId);
  const matchup = String(row.MATCHUP ?? "");
  const opponentCode = matchup.split(" ").pop() ?? "";
  const opponent = getTeamIdentityByCode(opponentCode);
  const isHome = matchup.includes("vs.");
  const { teamScore, opponentScore } = getRecentGameScores(row);

  return {
    gameId: String(row.Game_ID ?? row.GAME_ID ?? ""),
    gameCode: null,
    dateTimeUtc: new Date(String(row.GAME_DATE ?? new Date().toISOString())).toISOString(),
    dateLabel: new Date(String(row.GAME_DATE ?? new Date().toISOString())).toLocaleString("it-IT", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Europe/Rome"
    }),
    status: "final",
    statusText: String(row.WL ?? ""),
    phase: "regular-season",
    arena: null,
    nationalTv: [],
    clock: null,
    period: null,
    homeTeam: {
      teamId: isHome ? teamId : opponent?.teamId ?? 0,
      name: isHome ? team?.name ?? "Home Team" : opponent?.name ?? opponentCode,
      code: isHome ? team?.code ?? "" : opponent?.code ?? opponentCode,
      logo: isHome ? team?.logo ?? "" : opponent?.logo ?? "",
      score: isHome ? teamScore : opponentScore,
      record: null
    },
    awayTeam: {
      teamId: isHome ? opponent?.teamId ?? 0 : teamId,
      name: isHome ? opponent?.name ?? opponentCode : team?.name ?? "Away Team",
      code: isHome ? opponent?.code ?? opponentCode : team?.code ?? "",
      logo: isHome ? opponent?.logo ?? "" : team?.logo ?? "",
      score: isHome ? opponentScore : teamScore,
      record: null
    }
  };
}

export function mergeRecentGame(
  fallbackGame: GameSummary,
  row: StatsRow,
  scheduledGame: GameSummary | undefined
) {
  if (!scheduledGame) {
    return fallbackGame;
  }

  return {
    ...scheduledGame,
    status: hasReliableFinalScore(scheduledGame) ? scheduledGame.status : fallbackGame.status,
    statusText: String(row.WL ?? "") || scheduledGame.statusText,
    homeTeam: {
      ...scheduledGame.homeTeam,
      score: hasReliableFinalScore(scheduledGame) ? scheduledGame.homeTeam.score : fallbackGame.homeTeam.score
    },
    awayTeam: {
      ...scheduledGame.awayTeam,
      score: hasReliableFinalScore(scheduledGame) ? scheduledGame.awayTeam.score : fallbackGame.awayTeam.score
    }
  } satisfies GameSummary;
}

function mapRecentGames(teamId: number, rows: StatsRow[], scheduleByGameId: Map<string, GameSummary>): GameSummary[] {
  return rows.slice(0, 5).map((row) => {
    const fallbackGame = buildFallbackRecentGame(teamId, row);
    return mergeRecentGame(fallbackGame, row, scheduleByGameId.get(fallbackGame.gameId));
  });
}

function buildRecentGamesFromSchedule(teamId: number, scheduleGames: GameSummary[]) {
  const now = Date.now();

  return scheduleGames
    .filter((game) => game.homeTeam.teamId === teamId || game.awayTeam.teamId === teamId)
    .filter((game) => game.status === "final" && Date.parse(game.dateTimeUtc) <= now)
    .sort((left, right) => Date.parse(right.dateTimeUtc) - Date.parse(left.dateTimeUtc))
    .slice(0, 5);
}

function buildUpcomingGamesFromSchedule(teamId: number, scheduleGames: GameSummary[]) {
  const now = Date.now();

  return scheduleGames
    .filter((game) => game.status === "scheduled" && Date.parse(game.dateTimeUtc) >= now)
    .filter((game) => game.homeTeam.teamId === teamId || game.awayTeam.teamId === teamId)
    .sort((left, right) => Date.parse(left.dateTimeUtc) - Date.parse(right.dateTimeUtc))
    .slice(0, 5);
}

/**
 * Pick the last 5 finals and next 5 scheduled games for a team from any
 * mix of schedule sources (NBA snapshot, ESPN team schedule, game log).
 * Sources use different game ids for the same match, so deduplication
 * keys on the canonical id (date + teams) when available.
 */
export function selectTeamGames(teamId: number, sources: GameSummary[][]) {
  const merged: GameSummary[] = [];
  for (const games of sources) {
    for (const game of games) {
      if (game.homeTeam.teamId !== teamId && game.awayTeam.teamId !== teamId) continue;
      // Same match from different providers: ids differ and even the
      // canonical date can shift by timezone (ESPN UTC vs game-log local),
      // so also match on the team pair within 36 hours.
      const index = merged.findIndex((current) =>
        (current.canonicalId && game.canonicalId && current.canonicalId === game.canonicalId) ||
        current.gameId === game.gameId ||
        (current.homeTeam.teamId === game.homeTeam.teamId &&
          current.awayTeam.teamId === game.awayTeam.teamId &&
          Math.abs(Date.parse(current.dateTimeUtc) - Date.parse(game.dateTimeUtc)) < 36 * 60 * 60_000)
      );
      if (index === -1) {
        merged.push(game);
        continue;
      }
      const current = merged[index];
      const preferred = hasReliableFinalScore(game) && !hasReliableFinalScore(current) ? game : current;
      const other = preferred === game ? current : game;
      merged[index] = {
        ...preferred,
        homeTeam: {
          ...preferred.homeTeam,
          score: preferred.homeTeam.score ?? other.homeTeam.score,
          record: preferred.homeTeam.record ?? other.homeTeam.record
        },
        awayTeam: {
          ...preferred.awayTeam,
          score: preferred.awayTeam.score ?? other.awayTeam.score,
          record: preferred.awayTeam.record ?? other.awayTeam.record
        }
      };
    }
  }
  const all = merged;
  return {
    recentGames: buildRecentGamesFromSchedule(teamId, all),
    upcomingGames: buildUpcomingGamesFromSchedule(teamId, all)
  };
}

export function mergeUniqueRecentGames(primary: GameSummary[], fallback: GameSummary[]) {
  const byGameId = new Map<string, GameSummary>();

  for (const game of primary) {
    byGameId.set(game.gameId, game);
  }

  for (const game of fallback) {
    const current = byGameId.get(game.gameId);
    if (!current) {
      byGameId.set(game.gameId, game);
      continue;
    }

    byGameId.set(game.gameId, {
      ...current,
      status: hasReliableFinalScore(current) ? current.status : game.status,
      statusText: hasReliableFinalScore(current) ? current.statusText : game.statusText || current.statusText,
      homeTeam: {
        ...current.homeTeam,
        score: hasReliableFinalScore(current) ? current.homeTeam.score : game.homeTeam.score,
        record: current.homeTeam.record ?? game.homeTeam.record
      },
      awayTeam: {
        ...current.awayTeam,
        score: hasReliableFinalScore(current) ? current.awayTeam.score : game.awayTeam.score,
        record: current.awayTeam.record ?? game.awayTeam.record
      }
    });
  }

  return Array.from(byGameId.values())
    .sort((left, right) => Date.parse(right.dateTimeUtc) - Date.parse(left.dateTimeUtc))
    .slice(0, 5);
}

export function resolveTeamBaseRow(standings: StandingsRow[], teamId: number) {
  const fromStandings = standings.find((team) => team.teamId === teamId);
  if (fromStandings) {
    return fromStandings;
  }

  const identity = getTeamIdentity(teamId);
  if (!identity) {
    return null;
  }

  return {
    ...identity,
    wins: 0,
    losses: 0,
    winPct: 0,
    gamesBehind: 0,
    conferenceRank: 15,
    homeRecord: "--",
    awayRecord: "--",
    lastTen: "--",
    streak: "--",
    playoffStatus: "in-the-hunt" as const,
    clinchedPlayoff: false,
    clinchedDivision: false,
    clinchedConference: false,
    seed: 15,
    gamesPlayed: 0,
    remainingGames: 82,
    divisionRank: 5
  } satisfies StandingsRow;
}

export function createTeamsService(deps: ServiceDeps) {
  return {
    async getTeams(): Promise<ApiEnvelope<TeamsResponse>> {
      const standingsState = await loadStandings(deps);
      const split = splitByConference(standingsState.value);

      return toEnvelope(
        {
          season: getCurrentSeason(),
          east: split.east,
          west: split.west
        },
        standingsState.updatedAt,
        standingsState.stale,
        [
          "stats.nba.com/leaguestandings",
          "cdn.nba.com/static/json/staticData/scheduleLeagueV2_1.json"
        ]
      );
    },

    async getTeamDetail(teamId: number): Promise<ApiEnvelope<TeamDetail>> {
      // v5: v4 entries were cached with null recent-game scores (ESPN
      // team-schedule score object) and a 12h fresh TTL.
      const result = (deps.cache ?? cache).getOrLoadFresh(`team-detail:v6:${getCurrentSeason()}:${teamId}`, TTL.profile, async () => {
        // Enrichment sources are capped: NBA Stats regularly hangs to the
        // 6s provider timeout, and Promise.allSettled would otherwise wait
        // for the slowest failure (~13s with retry) even though ESPN +
        // cached datasets already carry the page.
        const cap = <T,>(promise: Promise<T>, label: string) => withTimeout(promise, 3_500, label);
        const [standingsResult, teamStatsResult, scheduleResult, espnScheduleGames, teamInfoResult, rosterResult, teamGameLogResult] = await Promise.allSettled([
          cap(loadStandings(deps), "team standings"),
          cap(loadTeamStats(deps), "team stats"),
          cap(loadScheduleSnapshotGames(deps), "team schedule snapshot"),
          loadEspnTeamScheduleGames(deps, teamId),
          cap(deps.client.getTeamInfoCommon(teamId), "team info"),
          cap(deps.client.getCommonTeamRoster(teamId), "team roster"),
          cap(deps.client.getTeamGameLog(teamId), "team game log")
        ]);

        const standingsRows = standingsResult.status === "fulfilled" ? standingsResult.value.value : [];
        const base = resolveTeamBaseRow(standingsRows, teamId);
        if (!base) {
          throw new Error(`Team ${teamId} not found`);
        }

        const teamInfo = teamInfoResult.status === "fulfilled"
          ? mapAllStatsRows<StatsRow>(teamInfoResult.value).find((row) =>
              Object.keys(row).some((key) => key.toLowerCase() === "arena" || key.toLowerCase() === "headcoach")
            ) ?? mapStatsRows<StatsRow>(teamInfoResult.value)[0] ?? {}
          : {};
        const rosterRows = rosterResult.status === "fulfilled" ? mapAllStatsRows<StatsRow>(rosterResult.value) : [];
        let roster = rosterRows.map((row) => {
          const playerId = Number(row.PLAYER_ID ?? row.PlayerID ?? 0);
          const birthDate = row.BIRTH_DATE ? new Date(String(row.BIRTH_DATE)) : null;
          const age =
            birthDate && !Number.isNaN(birthDate.getTime())
              ? Math.floor((Date.now() - birthDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000))
              : null;

          return {
            playerId,
            fullName: String(row.PLAYER ?? row.PLAYER_NAME ?? ""),
            position: String(row.POSITION ?? "") || null,
            jersey: String(row.NUM ?? row.JERSEY ?? "") || null,
            height: String(row.HEIGHT ?? "") || null,
            weight: String(row.WEIGHT ?? "") || null,
            age,
            headshot: buildPlayerHeadshotUrl(playerId)
          };
        }).filter((player) => player.playerId > 0 && player.fullName.length > 0);
        if (roster.length === 0) {
          try {
            const catalog = await loadPlayerCatalog(deps);
            roster = catalog.value
              .filter((player) => player.team?.teamId === teamId)
              .map((player) => ({
                playerId: player.playerId,
                fullName: player.fullName,
                position: player.position,
                jersey: player.jersey,
                height: player.height,
                weight: player.weight,
                age: null,
                headshot: player.headshot
              }));
          } catch (error) {
            console.warn("[teams] roster catalog fallback unavailable", error instanceof Error ? error.message : error);
          }
        }
        // The NBA Stats schedule snapshot regularly times out, and the old
        // fallback (recent ESPN games only) could never produce upcoming
        // games: merge every reachable source instead of picking one.
        const espnGames = espnScheduleGames.status === "fulfilled" ? espnScheduleGames.value : [];
        let scheduleGames = scheduleResult.status === "fulfilled" ? scheduleResult.value.value : [];
        if (scheduleGames.length === 0 && espnGames.length === 0) {
          scheduleGames = await loadRecentGames(deps);
        }
        const scheduleByGameId = new Map([...scheduleGames, ...espnGames].map((game) => [game.gameId, game]));
        const recentRows = [
          ...(teamGameLogResult.status === "fulfilled" ? mapStatsRows<StatsRow>(teamGameLogResult.value) : [])
        ].sort((a, b) => {
          const dateA = new Date(String(a.GAME_DATE ?? 0)).getTime();
          const dateB = new Date(String(b.GAME_DATE ?? 0)).getTime();
          return dateB - dateA;
        });
        const recentGamesFromLog = mapRecentGames(teamId, recentRows, scheduleByGameId);
        const { recentGames, upcomingGames } = selectTeamGames(teamId, [
          scheduleGames,
          espnGames,
          recentGamesFromLog
        ]);

        return {
          ...base,
          arena: String(teamInfo.ARENA ?? teamInfo.ARENA_NAME ?? "") || null,
          foundedYear: Number(teamInfo.YEARFOUNDED ?? 0) || null,
          coaches: [String(teamInfo.HEADCOACH ?? teamInfo.HEAD_COACH ?? "")].filter(Boolean),
          stats: teamStatsResult.status === "fulfilled" ? teamStatsResult.value.value.get(teamId) ?? null : null,
          roster,
          recentGames,
          upcomingGames
        } satisfies TeamDetail;
        // Never cache a detail with no games at all: that is a provider
        // outage snapshot, and serving it stale would hide the recovery.
      }, (detail) => detail.recentGames.length + detail.upcomingGames.length > 0, 600);
      const state = await withTimeout(result,800,"team profile").catch(async () => {
        const saved = await (deps.cache ?? cache).getCached<StandingsRow[]>(standingsKey());
        const base = saved?.value.find(t=>t.teamId===teamId);
        if (!base || !saved) return result;
        return {value:{...base,arena:null,foundedYear:null,coaches:[],stats:null,roster:[],recentGames:[],upcomingGames:[]},
          updatedAt:saved.updatedAt,stale:true};
      });
      const standings = await (deps.cache ?? cache).getCached<StandingsRow[]>(standingsKey());
      const row = standings?.value.find(team => team.teamId === teamId);

      return toEnvelope({ ...state.value, ...row }, state.updatedAt, state.stale || !row || Boolean(standings?.stale), [
        "stats.nba.com/leaguestandings",
        "cdn.nba.com/static/json/staticData/scheduleLeagueV2_1.json",
        "site.api.espn.com team schedule",
        "stats.nba.com/teaminfocommon",
        "stats.nba.com/commonteamroster",
        "stats.nba.com/teamgamelog",
        "stats.nba.com/leaguedashteamstats"
      ]);
    }
  };
}
