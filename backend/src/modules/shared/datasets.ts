import { cache } from "../../cache/memoryCache.js";
import { createRuntimeEnv } from "../../config/env.js";
import { TEAM_DIRECTORY, getTeamIdentity, getTeamIdentityByCode } from "../../config/teams.js";
import { getCurrentSeason, TTL } from "../../config/season.js";
import type {
  GamePhase,
  GameSummary,
  PlayoffStatus,
  PlayerSummary,
  StandingsRow,
  TeamReference,
  TeamSeasonStats
} from "../../types/dto/index.js";
import { buildPlayerHeadshotUrl } from "../../utils/assets.js";
import { addCalendarDays, clampToSeason, enumerateDates, round, safeNumber, parseNbaDate, getItalianDate } from "../../utils/date.js";
import { mapAllStatsRows, mapStatsRows } from "../../utils/stats.js";
import type { NbaApiClient } from "../../nba-client/client.js";
import type { ServiceDeps } from "./types.js";
import { canonicalGameId, registerGameIdentity } from "./gameIdentity.js";
import { loadCurrentRosters } from "./rosters.js";

type StatsRow = Record<string, unknown>;
type TeamRecordSnapshot = {
  wins: number;
  losses: number;
  observedAt: string;
};

const STANDINGS_LOAD_TIMEOUT_MS = Math.max(createRuntimeEnv().requestTimeoutMs + 1_000, 6_000);
const nbaGameIdsByCanonicalId = new Map<string, string>();

function getNumber(row: StatsRow, keys: string[], fallback = 0) {
  for (const key of keys) {
    const actualKey = Object.keys(row).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
    if (actualKey && row[actualKey] !== undefined && row[actualKey] !== null && row[actualKey] !== "") {
      return safeNumber(row[actualKey], fallback);
    }
  }

  return fallback;
}

function getString(row: StatsRow, keys: string[], fallback = "") {
  for (const key of keys) {
    const actualKey = Object.keys(row).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
    const value = actualKey ? row[actualKey] : undefined;
    if (value !== undefined && value !== null && value !== "") {
      return String(value);
    }
  }

  return fallback;
}

function getOptionalNumber(row: StatsRow, keys: string[], multiplier = 1) {
  for (const key of keys) {
    const actualKey = Object.keys(row).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
    const value = actualKey ? row[actualKey] : undefined;

    if (value !== undefined && value !== null && value !== "") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? round(parsed * multiplier) : null;
    }
  }

  return null;
}

function resolveTeamReference(teamId: number, code = ""): TeamReference | null {
  const team = getTeamIdentity(teamId);
  if (!team) {
    return teamId
      ? {
          teamId,
          name: code || "NBA",
          code,
          logo: ""
        }
      : null;
  }

  return {
    teamId: team.teamId,
    name: team.name,
    code: team.code,
    logo: team.logo
  };
}

export function derivePlayoffStatus(conferenceRank: number): PlayoffStatus {
  if (conferenceRank <= 6) {
    return "playoff";
  }

  if (conferenceRank <= 10) {
    return "play-in";
  }

  return "in-the-hunt";
}

function extractPlayoffFlags(row: StatsRow) {
  return {
    clinchedPlayoff:
      getString(row, ["ClinchedPlayoffBirth", "CLINCHED_PLAYOFF_BIRTH", "xClinchedPlayoffBirth"]) === "1" ||
      getString(row, ["ClinchedPlayoffsCode", "ClinchedPlayoffCode"]) !== "",
    clinchedConference:
      getString(row, ["ClinchedConferenceTitle", "CLINCHED_CONFERENCE_TITLE"]) === "1" ||
      getString(row, ["ClinchedConferenceCode"]) !== "",
    clinchedDivision:
      getString(row, ["ClinchedDivisionTitle", "CLINCHED_DIVISION_TITLE"]) === "1" ||
      getString(row, ["ClinchedDivisionCode"]) !== "",
    eliminated:
      getString(row, ["EliminatedPlayoffContention", "ELIMINATED_PLAYOFF_CONTENTION", "PostSeasonEliminated"]) === "1"
  };
}

function mapStandingsRow(row: StatsRow, playoffRow?: StatsRow): StandingsRow | null {
  const teamId = getNumber(row, ["TeamID", "TEAM_ID"]);
  const identity = getTeamIdentity(teamId);

  if (!identity) {
    return null;
  }

  const conferenceRank = getNumber(row, ["PlayoffRank", "ConferenceRank", "CONF_RANK", "RANK"], 99);
  const wins = getNumber(row, ["WINS", "W", "Win"]);
  const losses = getNumber(row, ["LOSSES", "L", "Loss"]);
  const gamesPlayed = wins + losses;
  const playoffFlags = extractPlayoffFlags({ ...row, ...(playoffRow ?? {}) });
  const playoffStatus = playoffFlags.eliminated
    ? "eliminated"
    : derivePlayoffStatus(conferenceRank);

  return {
    ...identity,
    seed: conferenceRank,
    wins,
    losses,
    gamesPlayed,
    remainingGames: Math.max(82 - gamesPlayed, 0),
    winPct: gamesPlayed > 0 ? wins / gamesPlayed : 0,
    gamesBehind: round(getNumber(row, ["ConferenceGamesBack", "GB", "CONF_GB"]), 1),
    conferenceRank,
    divisionRank: getNumber(row, ["DivisionRank", "DIV_RANK", "DIVISION_RANK"], 99),
    homeRecord: getString(row, ["HOME", "HomeRecord"], "--"),
    awayRecord: getString(row, ["ROAD", "AWAY", "RoadRecord"], "--"),
    lastTen: normalizeStandingForm(getString(row, ["L10", "LastTen"], "--")),
    streak: normalizeStandingForm(getString(row, ["strCurrentStreak", "CurrentStreak", "Streak"], "--")),
    playoffStatus,
    clinchedPlayoff: playoffFlags.clinchedPlayoff,
    clinchedDivision: playoffFlags.clinchedDivision,
    clinchedConference: playoffFlags.clinchedConference
  };
}

function normalizeStandingForm(value: string) {
  const normalized = value.trim();
  return !normalized || normalized === "-" || normalized === "—" || normalized.toLowerCase() === "n/a"
    ? "--"
    : normalized;
}

function extractPlayoffPictureStandingsRows(response: unknown) {
  const eastStandings = mapStatsRows<StatsRow>(response, "EastConfStandings");
  const westStandings = mapStatsRows<StatsRow>(response, "WestConfStandings");

  if (eastStandings.length > 0 || westStandings.length > 0) {
    return [...eastStandings, ...westStandings];
  }

  return mapAllStatsRows<StatsRow>(response).filter((row) => getNumber(row, ["TEAM_ID", "TeamID"]) > 0);
}

function parseTeamRecord(record: string | null) {
  if (!record) {
    return null;
  }

  const match = record.trim().match(/^(\d+)\s*-\s*(\d+)$/);
  if (!match) {
    return null;
  }

  const wins = Number(match[1]);
  const losses = Number(match[2]);

  if (!Number.isFinite(wins) || !Number.isFinite(losses)) {
    return null;
  }

  return {
    wins,
    losses
  };
}

function upsertLatestRecord(
  recordsByTeamId: Map<number, TeamRecordSnapshot>,
  teamId: number,
  record: { wins: number; losses: number },
  observedAt: string
) {
  const current = recordsByTeamId.get(teamId);
  const currentGamesPlayed = current ? current.wins + current.losses : -1;
  const candidateGamesPlayed = record.wins + record.losses;

  if (
    !current ||
    candidateGamesPlayed > currentGamesPlayed ||
    (candidateGamesPlayed === currentGamesPlayed && observedAt > current.observedAt)
  ) {
    recordsByTeamId.set(teamId, {
      wins: record.wins,
      losses: record.losses,
      observedAt
    });
  }
}

function buildConferenceRows(
  conference: "East" | "West",
  recordsByTeamId: Map<number, TeamRecordSnapshot>
) {
  const teams = TEAM_DIRECTORY
    .filter((team) => team.conference === conference)
    .map((team) => {
      const record = recordsByTeamId.get(team.teamId) ?? {
        wins: 0,
        losses: 0,
        observedAt: ""
      };

      return {
        team,
        wins: record.wins,
        losses: record.losses
      };
    })
    .sort((left, right) => {
      if (right.wins !== left.wins) {
        return right.wins - left.wins;
      }

      if (left.losses !== right.losses) {
        return left.losses - right.losses;
      }

      return 0;
    });

  const leader = teams[0] ?? null;
  const leaderWins = leader?.wins ?? 0;
  const leaderLosses = leader?.losses ?? 0;

  return teams.map((entry, index) => {
    const conferenceRank = index + 1;
    const gamesPlayed = entry.wins + entry.losses;

    return {
      ...entry.team,
      seed: conferenceRank,
      wins: entry.wins,
      losses: entry.losses,
      gamesPlayed,
      remainingGames: Math.max(82 - gamesPlayed, 0),
      winPct: gamesPlayed > 0 ? entry.wins / gamesPlayed : 0,
      gamesBehind:
        conferenceRank === 1
          ? 0
          : round((leaderWins - entry.wins + entry.losses - leaderLosses) / 2, 1),
      conferenceRank,
      divisionRank: 0,
      homeRecord: "--",
      awayRecord: "--",
      lastTen: "--",
      streak: "--",
      playoffStatus: derivePlayoffStatus(conferenceRank),
      clinchedPlayoff: false,
      clinchedDivision: false,
      clinchedConference: false
    } satisfies StandingsRow;
  });
}

export function buildStandingsFromScheduleSnapshot(scheduleGames: GameSummary[]): StandingsRow[] | null {
  scheduleGames = Array.from(new Map(scheduleGames.filter((game) => game.phase === "regular-season")
    .map((game) => [game.gameId, game])).values());
  const completedGames = scheduleGames.filter(
    (game) => game.status === "final" && Number.isFinite(game.homeTeam.score) &&
      Number.isFinite(game.awayTeam.score) && game.homeTeam.score !== game.awayTeam.score
  );
  const observedTeams = new Set(completedGames.flatMap((game) => [game.homeTeam.teamId, game.awayTeam.teamId]));
  const scheduledCounts = new Map<number, number>();
  for (const game of scheduleGames) {
    for (const teamId of [game.homeTeam.teamId, game.awayTeam.teamId]) {
      scheduledCounts.set(teamId, (scheduledCounts.get(teamId) ?? 0) + 1);
    }
  }
  if (completedGames.length === 0 || !TEAM_DIRECTORY.every((team) =>
    observedTeams.has(team.teamId) && (scheduledCounts.get(team.teamId) ?? 0) >= 82
  )) {
    return null;
  }

  const recordsByTeamId = new Map<number, TeamRecordSnapshot>(
    TEAM_DIRECTORY.map((team) => [team.teamId, { wins: 0, losses: 0, observedAt: "" }])
  );

  for (const game of completedGames) {
    const home = recordsByTeamId.get(game.homeTeam.teamId);
    const away = recordsByTeamId.get(game.awayTeam.teamId);
    if (!home || !away) {
      continue;
    }

    const homeScore = game.homeTeam.score;
    const awayScore = game.awayTeam.score;
    if (homeScore === null || awayScore === null) {
      continue;
    }

    const homeWon = homeScore > awayScore;
    home.wins += homeWon ? 1 : 0;
    home.losses += homeWon ? 0 : 1;
    home.observedAt = game.dateTimeUtc > home.observedAt ? game.dateTimeUtc : home.observedAt;

    away.wins += homeWon ? 0 : 1;
    away.losses += homeWon ? 1 : 0;
    away.observedAt = game.dateTimeUtc > away.observedAt ? game.dateTimeUtc : away.observedAt;
  }

  for (const game of scheduleGames) {
    const homeRecord = parseTeamRecord(game.homeTeam.record);
    if (homeRecord) {
      const current = recordsByTeamId.get(game.homeTeam.teamId);
      const currentGames = current ? current.wins + current.losses : 0;
      const candidateGames = homeRecord.wins + homeRecord.losses;
      if (candidateGames >= currentGames) {
        upsertLatestRecord(recordsByTeamId, game.homeTeam.teamId, homeRecord, game.dateTimeUtc);
      }
    }

    const awayRecord = parseTeamRecord(game.awayTeam.record);
    if (awayRecord) {
      const current = recordsByTeamId.get(game.awayTeam.teamId);
      const currentGames = current ? current.wins + current.losses : 0;
      const candidateGames = awayRecord.wins + awayRecord.losses;
      if (candidateGames >= currentGames) {
        upsertLatestRecord(recordsByTeamId, game.awayTeam.teamId, awayRecord, game.dateTimeUtc);
      }
    }
  }

  const rows = [...buildConferenceRows("East", recordsByTeamId), ...buildConferenceRows("West", recordsByTeamId)];
  const gamesByTeam = new Map<number, GameSummary[]>();

  for (const game of scheduleGames) {
    if (game.status !== "final" || game.homeTeam.score === null || game.awayTeam.score === null) {
      continue;
    }

    for (const teamId of [game.homeTeam.teamId, game.awayTeam.teamId]) {
      const games = gamesByTeam.get(teamId) ?? [];
      games.push(game);
      gamesByTeam.set(teamId, games);
    }
  }

  const rowsWithDivisionRanks = rows.map((row) => {
    const games = (gamesByTeam.get(row.teamId) ?? [])
      .sort((left, right) => Date.parse(right.dateTimeUtc) - Date.parse(left.dateTimeUtc));
    const outcomes = games.map((game) => {
      const teamScore = game.homeTeam.teamId === row.teamId ? game.homeTeam.score : game.awayTeam.score;
      const opponentScore = game.homeTeam.teamId === row.teamId ? game.awayTeam.score : game.homeTeam.score;
      return teamScore !== null && opponentScore !== null && teamScore > opponentScore ? "W" : "L";
    });
    const lastTenOutcomes = outcomes.slice(0, 10);
    const wins = lastTenOutcomes.filter((outcome) => outcome === "W").length;
    const losses = lastTenOutcomes.length - wins;
    const streakOutcome = outcomes[0];
    let streakLength = 0;
    for (const outcome of outcomes) {
      if (outcome !== streakOutcome) break;
      streakLength += 1;
    }

    const homeGames = games.filter((game) => game.homeTeam.teamId === row.teamId);
    const awayGames = games.filter((game) => game.awayTeam.teamId === row.teamId);
    const formatRecord = (teamGames: GameSummary[]) => {
      const wins = teamGames.filter((game) => {
        const own = game.homeTeam.teamId === row.teamId ? game.homeTeam.score : game.awayTeam.score;
        const opponent = game.homeTeam.teamId === row.teamId ? game.awayTeam.score : game.homeTeam.score;
        return own !== null && opponent !== null && own > opponent;
      }).length;
      return `${wins}-${teamGames.length - wins}`;
    };
    const remainingGames = scheduleGames.filter(
      (game) =>
        game.status !== "final" &&
        (game.homeTeam.teamId === row.teamId || game.awayTeam.teamId === row.teamId)
    ).length;

    return {
      ...row,
      remainingGames,
      homeRecord: formatRecord(homeGames),
      awayRecord: formatRecord(awayGames),
      lastTen: outcomes.length > 0 ? `${wins}-${losses}` : row.lastTen,
      streak: streakOutcome ? `${streakOutcome}${streakLength}` : row.streak
    };
  });

  const rankedRows = assignDivisionRanks(rowsWithDivisionRanks);
  return (['East', 'West'] as const).flatMap((conference) =>
    rankedRows
      .filter((row) => row.conference === conference)
      .sort((left, right) => compareFallbackStandings(left, right, scheduleGames))
      .map((row, index) => ({
        ...row,
        conferenceRank: index + 1,
        seed: index + 1,
        playoffStatus: derivePlayoffStatus(index + 1)
      }))
  );
}

export function buildScheduleFormByTeam(scheduleGames: GameSummary[]) {
  const gamesByTeam = new Map<number, GameSummary[]>();
  for (const game of scheduleGames) {
    if (
      game.status !== "final" ||
      !Number.isFinite(game.homeTeam.score) ||
      !Number.isFinite(game.awayTeam.score)
    ) continue;
    for (const teamId of [game.homeTeam.teamId, game.awayTeam.teamId]) {
      const games = gamesByTeam.get(teamId) ?? [];
      games.push(game);
      gamesByTeam.set(teamId, games);
    }
  }
  return new Map([...gamesByTeam.entries()].map(([teamId, games]) => {
    const ordered = games.sort((left, right) => Date.parse(right.dateTimeUtc) - Date.parse(left.dateTimeUtc));
    const outcomes = ordered.map((game) => {
      const own = game.homeTeam.teamId === teamId ? game.homeTeam.score : game.awayTeam.score;
      const opponent = game.homeTeam.teamId === teamId ? game.awayTeam.score : game.homeTeam.score;
      if (typeof own !== "number" || typeof opponent !== "number" || !Number.isFinite(own) || !Number.isFinite(opponent)) return null;
      return own > opponent ? "W" : "L";
    }).filter((outcome): outcome is "W" | "L" => outcome !== null);
    const recent = outcomes.slice(0, 10);
    const streakOutcome = outcomes[0];
    let streakLength = 0;
    for (const outcome of outcomes) {
      if (outcome !== streakOutcome) break;
      streakLength += 1;
    }
    return [teamId, {
      lastTen: `${recent.filter((outcome) => outcome === "W").length}-${recent.filter((outcome) => outcome === "L").length}`,
      streak: streakOutcome ? `${streakOutcome}${streakLength}` : "--"
    }];
  }));
}

function assignDivisionRanks(rows: StandingsRow[]) {
  for (const conference of ["East", "West"] as const) {
    const divisionGroups = new Map<string, StandingsRow[]>();
    for (const row of rows.filter((candidate) => candidate.conference === conference)) {
      const group = divisionGroups.get(row.division) ?? [];
      group.push(row);
      divisionGroups.set(row.division, group);
    }
    for (const divisionRows of divisionGroups.values()) {
      divisionRows
        .sort((left, right) => right.winPct - left.winPct || right.wins - left.wins || left.losses - right.losses)
        .forEach((row, index) => {
          if (row.divisionRank <= 0 || row.divisionRank >= 99) {
            row.divisionRank = index + 1;
          }
        });
    }
  }
  return rows;
}

function compareFallbackStandings(left: StandingsRow, right: StandingsRow, games: GameSummary[]) {
  if (left.winPct !== right.winPct) return right.winPct - left.winPct;

  const completed = games.filter((game) => game.status === "final" && game.homeTeam.score !== null && game.awayTeam.score !== null);
  const headToHead = (teamId: number, opponentId: number) => {
    let wins = 0;
    let losses = 0;
    for (const game of completed) {
      if (!((game.homeTeam.teamId === teamId && game.awayTeam.teamId === opponentId) ||
        (game.homeTeam.teamId === opponentId && game.awayTeam.teamId === teamId))) continue;
      const own = game.homeTeam.teamId === teamId ? game.homeTeam.score : game.awayTeam.score;
      const other = game.homeTeam.teamId === teamId ? game.awayTeam.score : game.homeTeam.score;
      if (own! > other!) wins += 1;
      else losses += 1;
    }
    return wins - losses;
  };

  const h2h = headToHead(left.teamId, right.teamId);
  if (h2h !== 0) return h2h > 0 ? -1 : 1;

  if (left.division !== right.division) {
    const leftDivisionBest = left.divisionRank === 1;
    const rightDivisionBest = right.divisionRank === 1;
    if (leftDivisionBest !== rightDivisionBest) return leftDivisionBest ? -1 : 1;
  }

  const recordAgainst = (row: StandingsRow, predicate: (opponentId: number) => boolean) => {
    let wins = 0;
    let gamesPlayed = 0;
    for (const game of completed) {
      const isHome = game.homeTeam.teamId === row.teamId;
      const isAway = game.awayTeam.teamId === row.teamId;
      if (!isHome && !isAway) continue;
      const opponentId = isHome ? game.awayTeam.teamId : game.homeTeam.teamId;
      if (!predicate(opponentId)) continue;
      const own = isHome ? game.homeTeam.score : game.awayTeam.score;
      const other = isHome ? game.awayTeam.score : game.homeTeam.score;
      gamesPlayed += 1;
      if (own! > other!) wins += 1;
    }
    return gamesPlayed ? wins / gamesPlayed : null;
  };
  const sameDivision = left.division === right.division;
  if (sameDivision) {
    const leftRecord = recordAgainst(left, (id) => TEAM_DIRECTORY.find((team) => team.teamId === id)?.division === left.division);
    const rightRecord = recordAgainst(right, (id) => TEAM_DIRECTORY.find((team) => team.teamId === id)?.division === right.division);
    if (leftRecord !== null && rightRecord !== null && leftRecord !== rightRecord) return rightRecord - leftRecord;
  }

  const leftConference = recordAgainst(left, (id) => TEAM_DIRECTORY.find((team) => team.teamId === id)?.conference === left.conference);
  const rightConference = recordAgainst(right, (id) => TEAM_DIRECTORY.find((team) => team.teamId === id)?.conference === right.conference);
  if (leftConference !== null && rightConference !== null && leftConference !== rightConference) {
    return rightConference - leftConference;
  }

  const pointDifferential = (row: StandingsRow) => completed.reduce((total, game) => {
    if (game.homeTeam.teamId === row.teamId) return total + game.homeTeam.score! - game.awayTeam.score!;
    if (game.awayTeam.teamId === row.teamId) return total + game.awayTeam.score! - game.homeTeam.score!;
    return total;
  }, 0);
  return pointDifferential(right) - pointDifferential(left);
}

export function mapEspnScoreboardGames(response: unknown, phase: GamePhase = "regular-season"): GameSummary[] {
  const events = (response as { events?: Array<Record<string, unknown>> }).events ?? [];

  return events.flatMap((event) => {
    const competition = (event.competitions as Array<Record<string, unknown>> | undefined)?.[0];
    const competitors = competition?.competitors as Array<Record<string, unknown>> | undefined;
    if (!competition || !competitors || competitors.length < 2) return [];

    const home = competitors.find((competitor) => competitor.homeAway === "home") ?? competitors[0];
    const away = competitors.find((competitor) => competitor.homeAway === "away") ?? competitors[1];
    const homeData = home.team as Record<string, unknown>;
    const awayData = away.team as Record<string, unknown>;
    const homeIdentity = getTeamIdentityByCode(String(homeData.abbreviation ?? ""));
    const awayIdentity = getTeamIdentityByCode(String(awayData.abbreviation ?? ""));
    if (!homeIdentity || !awayIdentity) return [];

    const dateTimeUtc = String(competition.date ?? event.date ?? new Date().toISOString());
    const statusType = (competition.status as Record<string, unknown> | undefined)?.type as Record<string, unknown> | undefined;
    const homeRecord = (home.records as Array<Record<string, unknown>> | undefined)?.find((record) => record.type === "total");
    const awayRecord = (away.records as Array<Record<string, unknown>> | undefined)?.find((record) => record.type === "total");

    const eventId = String(event.id ?? "");
    if (!eventId) return [];

    const statusState = String(statusType?.state ?? "").toLowerCase();
    const statusDescription = String(statusType?.description ?? "").toLowerCase();
    const isFinal = statusState === "post" || statusState === "final" || Boolean(statusType?.completed) || statusDescription.includes("final");
    const readScore = (value: unknown) => {
      // Scoreboard returns score as a string ("113"); the team-schedule
      // endpoint returns an object ({ value: 113, displayValue: "113" })
      // and omits the key entirely for scheduled games.
      const raw = value && typeof value === "object"
        ? (value as { value?: unknown; displayValue?: unknown }).value
          ?? (value as { displayValue?: unknown }).displayValue
        : value;
      if (raw === undefined || raw === null || raw === "") return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    };
    const mapped = {
      gameId: eventId,
      canonicalId: canonicalGameId(dateTimeUtc, homeIdentity.code, awayIdentity.code),
      gameCode: null,
      dateTimeUtc: new Date(dateTimeUtc).toISOString(),
      dateLabel: new Date(dateTimeUtc).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" }),
      status: statusState === "in" ? "live" : isFinal ? "final" : "scheduled",
      statusText: String(statusType?.description ?? "Final"),
      phase,
      arena: null,
      nationalTv: [],
      clock: null,
      period: null,
      homeTeam: {
        teamId: homeIdentity.teamId,
        name: homeIdentity.name,
        code: homeIdentity.code,
        logo: homeIdentity.logo,
        score: readScore(home.score),
        record: String(homeRecord?.summary ?? "") || null
      },
      awayTeam: {
        teamId: awayIdentity.teamId,
        name: awayIdentity.name,
        code: awayIdentity.code,
        logo: awayIdentity.logo,
        score: readScore(away.score),
        record: String(awayRecord?.summary ?? "") || null
      }
    } satisfies GameSummary;
    registerGameIdentity({
      canonicalGameId: canonicalGameId(dateTimeUtc, homeIdentity.code, awayIdentity.code),
      nbaGameId: null,
      espnEventId: eventId,
    date: dateTimeUtc.slice(0, 10),
      homeCode: homeIdentity.code,
      awayCode: awayIdentity.code
    });
    return [mapped];
  });
}

function getCalendarDate(dateTimeUtc: string) {
  return getItalianDate(dateTimeUtc);
}

export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string) {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Timeout while loading ${label}`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

function inferPhase(values: {
  seriesText?: string;
  seasonStage?: string;
  stageText?: string;
  gameId?: string;
}) {
  const normalizedText = [values.seriesText, values.seasonStage, values.stageText]
    .filter((value) => Boolean(value && value.trim()))
    .join(" ")
    .toLowerCase();
  const normalizedGameId = (values.gameId ?? "").trim();

  if (normalizedText.includes("play-in") || normalizedText.includes("play in")) {
    return "play-in" satisfies GamePhase;
  }

  if (normalizedText.includes("playoff")) {
    return "playoffs" satisfies GamePhase;
  }

  if (normalizedText.includes("regular")) {
    return "regular-season" satisfies GamePhase;
  }

  if (normalizedText.includes("pre")) {
    return "preseason" satisfies GamePhase;
  }

  if (normalizedGameId.startsWith("005")) {
    return "play-in" satisfies GamePhase;
  }

  if (normalizedGameId.startsWith("004")) {
    return "playoffs" satisfies GamePhase;
  }

  if (normalizedGameId.startsWith("002")) {
    return "regular-season" satisfies GamePhase;
  }

  if (normalizedGameId.startsWith("001")) {
    return "preseason" satisfies GamePhase;
  }

  return "other" satisfies GamePhase;
}

function asGameStatus(statusValue: number, statusText: string) {
  if (statusValue >= 3 || statusText.toLowerCase().includes("final")) {
    return "final" as const;
  }

  if (statusValue === 2 || statusText.toLowerCase().includes("qtr") || statusText.toLowerCase().includes("halftime")) {
    return "live" as const;
  }

  return "scheduled" as const;
}

function mapScoreboardGame(row: StatsRow, teamsById = new Map<number, string>()): GameSummary {
  const homeTeamId = getNumber(row, ["HOME_TEAM_ID", "hTeamId"]);
  const awayTeamId = getNumber(row, ["VISITOR_TEAM_ID", "vTeamId"]);
  const homeIdentity = getTeamIdentity(homeTeamId);
  const awayIdentity = getTeamIdentity(awayTeamId);
  const gameStatusText = getString(row, ["GAME_STATUS_TEXT", "gameStatusText"]);
  const gameStatusId = getNumber(row, ["GAME_STATUS_ID", "gameStatus"]);
  // the api might return GAME_DATE_UTC in some cases, so let's check it first
  const gameDate = getString(row, ["gameDateTimeUTC", "GAME_DATE_UTC", "GAME_DATE_EST", "gameEt", "gameDateTimeEst"], new Date().toISOString());
  const parsedDate = parseNbaDate(gameDate);
  const arena = getString(row, ["ARENA_NAME", "arenaName"], "");
  const broadcasters = [
    getString(row, ["NATL_TV_BROADCASTER_ABBREVIATION", "natlTvBroadcaster"]),
    getString(row, ["HOME_TV_BROADCASTER_ABBREVIATION", "homeTvBroadcaster"]),
    getString(row, ["AWAY_TV_BROADCASTER_ABBREVIATION", "awayTvBroadcaster"])
  ].filter(Boolean);

  return {
    gameId: getString(row, ["GAME_ID", "gameId"]),
    gameCode: getString(row, ["GAMECODE", "gameCode"], null as unknown as string),
    dateTimeUtc: parsedDate.toISOString(),
    dateLabel: parsedDate.toLocaleString("it-IT", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Europe/Rome"
    }),
    status: asGameStatus(gameStatusId, gameStatusText),
    statusText: gameStatusText || getString(row, ["gameStatusText", "gameLabel"]),
    phase: inferPhase({
      gameId: getString(row, ["GAME_ID", "gameId"]),
      seriesText: getString(row, ["seriesText", "SERIES_TEXT"], ""),
      stageText: getString(row, ["stageText", "STAGE_TEXT"], ""),
      seasonStage: getString(row, ["SEASON_STAGE", "SEASON_STAGE_ID"], "")
    }),
    arena: arena || null,
    nationalTv: broadcasters,
    clock: getString(row, ["GAME_CLOCK", "gameClock"], "") || null,
    period: getNumber(row, ["PERIOD", "period"], 0) || null,
    homeTeam: {
      teamId: homeTeamId,
      name: homeIdentity?.name ?? teamsById.get(homeTeamId) ?? "Home Team",
      code: homeIdentity?.code ?? getString(row, ["HOME_TEAM_ABBREVIATION", "hTeamTricode"]),
      logo: homeIdentity?.logo ?? "",
      score: row.HOME_TEAM_SCORE !== undefined ? getNumber(row, ["HOME_TEAM_SCORE", "hTeamScore"]) : null,
      record: getString(row, ["HOME_TEAM_WINS_LOSSES", "hTeamRecord"], "") || null
    },
    awayTeam: {
      teamId: awayTeamId,
      name: awayIdentity?.name ?? teamsById.get(awayTeamId) ?? "Away Team",
      code: awayIdentity?.code ?? getString(row, ["VISITOR_TEAM_ABBREVIATION", "vTeamTricode"]),
      logo: awayIdentity?.logo ?? "",
      score: row.VISITOR_TEAM_SCORE !== undefined ? getNumber(row, ["VISITOR_TEAM_SCORE", "vTeamScore"]) : null,
      record: getString(row, ["VISITOR_TEAM_WINS_LOSSES", "vTeamRecord"], "") || null
    }
  };
}

function getCache(deps: ServiceDeps) {
  return deps.cache ?? cache;
}


export function isMissingStandingForm(row: StandingsRow) {
  return row.lastTen === "--" || row.streak === "--";
}

/** Fill missing streak/lastTen from completed games; never overwrite valid values. */
export function fillStandingsFormFromGames(rows: StandingsRow[], games: GameSummary[]) {
  const formByTeam = buildScheduleFormByTeam(games);
  for (const row of rows) {
    const form = formByTeam.get(row.teamId);
    if (!form) continue;
    if (row.lastTen === "--" && form.lastTen !== "--") row.lastTen = form.lastTen;
    if (row.streak === "--" && form.streak !== "--") row.streak = form.streak;
  }
  return rows;
}

/**
 * Carry form/home/away over from the previous snapshot only when the team's
 * record is unchanged, so a valid value is never replaced by "--" and stale
 * form is never attached to a newer record.
 */
export function mergePreviousStandingsForm(rows: StandingsRow[], previous: StandingsRow[] | undefined) {
  if (!previous?.length) return rows;
  const previousByTeam = new Map(previous.map((row) => [row.teamId, row]));
  for (const row of rows) {
    const prev = previousByTeam.get(row.teamId);
    if (!prev || prev.wins !== row.wins || prev.losses !== row.losses) continue;
    if (row.lastTen === "--" && prev.lastTen !== "--") row.lastTen = prev.lastTen;
    if (row.streak === "--" && prev.streak !== "--") row.streak = prev.streak;
    if (row.homeRecord === "--" && prev.homeRecord !== "--") row.homeRecord = prev.homeRecord;
    if (row.awayRecord === "--" && prev.awayRecord !== "--") row.awayRecord = prev.awayRecord;
  }
  return rows;
}

export async function loadStandings(deps: ServiceDeps, forceRefresh = false) {
  const key = `standings-dataset:v6-${getCurrentSeason()}-espn-fallback`;
  const loader = async () => {
    try {
      const [standingsResponseResult, playoffPictureResponseResult] = await Promise.allSettled([
        withTimeout(deps.client.getLeagueStandings(), STANDINGS_LOAD_TIMEOUT_MS, "league standings"),
        withTimeout(deps.client.getPlayoffPicture(), STANDINGS_LOAD_TIMEOUT_MS, "playoff picture")
      ]);

      const standingsRows =
        standingsResponseResult.status === "fulfilled" ? mapAllStatsRows<StatsRow>(standingsResponseResult.value) : [];
      const playoffRows =
        playoffPictureResponseResult.status === "fulfilled"
          ? mapAllStatsRows<StatsRow>(playoffPictureResponseResult.value).filter(
              (row) => getNumber(row, ["TEAM_ID", "TeamID"]) > 0
            )
          : [];
      const playoffStandingsRows =
        playoffPictureResponseResult.status === "fulfilled"
          ? extractPlayoffPictureStandingsRows(playoffPictureResponseResult.value)
          : [];
      const sourceRows = standingsRows.length > 0 ? standingsRows : playoffStandingsRows;
      const playoffByTeamId = new Map(playoffRows.map((row) => [getNumber(row, ["TEAM_ID", "TeamID"]), row]));
      const mappedRows = sourceRows
        .map((row) => mapStandingsRow(row, playoffByTeamId.get(getNumber(row, ["TeamID", "TEAM_ID"]))))
        .filter((row): row is StandingsRow => row !== null);

      if (mappedRows.length === TEAM_DIRECTORY.length &&
        new Set(mappedRows.map((row) => row.teamId)).size === TEAM_DIRECTORY.length &&
        mappedRows.some((row) => row.gamesPlayed > 0)) {
        if (mappedRows.some(isMissingStandingForm)) {
          // The primary standings source often omits L10/streak. Derive form
          // from completed games: first the schedule snapshot, then recent
          // ESPN results. Cron refreshes get a realistic timeout; the old
          // code gave up after ~7s and published "--" for every team,
          // overwriting the previous complete snapshot in KV.
          const formTimeoutMs = forceRefresh ? 25_000 : STANDINGS_LOAD_TIMEOUT_MS;
          try {
            const scheduleState = await withTimeout(
              loadScheduleSnapshotGames(deps),
              formTimeoutMs,
              "standings form"
            );
            fillStandingsFormFromGames(mappedRows, scheduleState.value);
          } catch (error) {
            console.warn("[standings] Schedule form unavailable", error instanceof Error ? error.message : error);
          }
          if (mappedRows.some(isMissingStandingForm)) {
            try {
              const recentGames = await withTimeout(loadRecentGames(deps, 45), formTimeoutMs, "standings recent form");
              fillStandingsFormFromGames(mappedRows, recentGames);
            } catch (error) {
              console.warn("[standings] Recent-games form unavailable", error instanceof Error ? error.message : error);
            }
          }
          const previous = await getCache(deps).getCached<StandingsRow[]>(key).catch(() => null);
          mergePreviousStandingsForm(mappedRows, previous?.value);
          const previousHadForm = previous?.value.some((row) => !isMissingStandingForm(row)) ?? false;
          if (previousHadForm && mappedRows.every(isMissingStandingForm)) {
            // Refuse to replace a complete snapshot with a form-less one;
            // callers keep serving the previous snapshot as stale.
            throw new Error("Standings regeneration lost streak/lastTen for every team; keeping previous snapshot.");
          }
        }

        return assignDivisionRanks(
          mappedRows.sort((left, right) => left.conference.localeCompare(right.conference) || left.seed - right.seed)
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("keeping previous snapshot")) throw error;
      console.warn("[standings] Stats unavailable", error instanceof Error ? error.message : error);
    }

    try {
      const scheduleState = await withTimeout(
        loadScheduleSnapshotGames(deps),
        STANDINGS_LOAD_TIMEOUT_MS,
        "standings schedule snapshot"
      );

      const hasScheduleRecords = scheduleState.value.some(
        (game) => {
          const homeRecord = parseTeamRecord(game.homeTeam.record);
          const awayRecord = parseTeamRecord(game.awayTeam.record);
          return Boolean(
            (homeRecord && homeRecord.wins + homeRecord.losses > 0) ||
              (awayRecord && awayRecord.wins + awayRecord.losses > 0)
          );
        }
      );
      if (hasScheduleRecords || scheduleState.value.some((game) => game.status === "final")) {
        const fallback = buildStandingsFromScheduleSnapshot(scheduleState.value);
        if (fallback) return fallback;
      }
    } catch (error) {
      console.warn("[standings] NBA schedule snapshot fallback failed", error instanceof Error ? error.message : error);
    }

    throw new Error("No complete standings snapshot is available.");
  };
  const cacheStore = getCache(deps);
  return forceRefresh
    ? cacheStore.refresh(key, TTL.standings, loader, (rows) => rows.length === TEAM_DIRECTORY.length)
    : cacheStore.getOrLoad(key, TTL.standings, loader, true, (rows) => rows.length === TEAM_DIRECTORY.length);
}

export async function loadPlayerCatalog(deps: ServiceDeps, forceRefresh = false) {
  const key = `players-catalog:v3-official-rosters:${getCurrentSeason()}`;
  const loader = async () => {
    const previous = await getCache(deps).getCached<PlayerSummary[]>(key, false);
    const leagueLeadersRequest = deps.client.getLeagueLeaders
      ? deps.client.getLeagueLeaders("PTS")
      : Promise.reject(new Error("leagueleaders endpoint not available"));

    const [playerIndexResult, playerStatsResult, leagueLeadersResult] = await Promise.allSettled([
      deps.client.getPlayerIndex(),
      deps.client.getLeagueDashPlayerStats(),
      leagueLeadersRequest
    ]);

    for (const [source, result] of [
      ["player index", playerIndexResult], ["player stats", playerStatsResult], ["league leaders", leagueLeadersResult]
    ] as const) {
      if (result.status === "rejected") {
        console.warn(`[players] Optional ${source} unavailable`, result.reason instanceof Error ? result.reason.message : result.reason);
      }
    }

    const playerRows = playerIndexResult.status === "fulfilled" ? mapStatsRows<StatsRow>(playerIndexResult.value) : [];
    const statsRows = playerStatsResult.status === "fulfilled" ? mapStatsRows<StatsRow>(playerStatsResult.value) : [];
    const leaderRows = leagueLeadersResult.status === "fulfilled" ? mapStatsRows<StatsRow>(leagueLeadersResult.value) : [];
    const statsByPlayerId = new Map<number, PlayerSummary["averages"]>();
    const statsIdentityByPlayerId = new Map<
      number,
      {
        fullName: string;
        teamId: number;
        teamCode: string;
      }
    >();

    const ingestStatsRow = (row: StatsRow) => {
      const playerId = getNumber(row, ["PLAYER_ID", "PERSON_ID"]);
      if (playerId <= 0) {
        return;
      }

      if (!statsByPlayerId.has(playerId)) {
        statsByPlayerId.set(playerId, {
          gamesPlayed: getOptionalNumber(row, ["GP"]),
          minutes: getOptionalNumber(row, ["MIN"]),
          points: getOptionalNumber(row, ["PTS"]),
          rebounds: getOptionalNumber(row, ["REB"]),
          assists: getOptionalNumber(row, ["AST"]),
          steals: getOptionalNumber(row, ["STL"]),
          blocks: getOptionalNumber(row, ["BLK"]),
          threesMade: getOptionalNumber(row, ["FG3M"]),
          fgPct: getOptionalNumber(row, ["FG_PCT"], 100),
          threePct: getOptionalNumber(row, ["FG3_PCT"], 100),
          ftPct: getOptionalNumber(row, ["FT_PCT"], 100)
        });
      }

      statsIdentityByPlayerId.set(playerId, {
        fullName: getString(row, ["PLAYER_NAME", "PLAYER"], `Player ${playerId}`),
        teamId: getNumber(row, ["TEAM_ID"]),
        teamCode: getString(row, ["TEAM_ABBREVIATION", "TEAM_CODE", "TEAM"])
      });
    };

    for (const row of statsRows) {
      ingestStatsRow(row);
    }

    for (const row of leaderRows) {
      ingestStatsRow(row);
    }

    for (const row of playerRows) {
      if (getString(row, ["STATS_TIMEFRAME"]) === "Season" &&
        ["PTS", "REB", "AST"].some((key) => getOptionalNumber(row, [key]) !== null)) {
        ingestStatsRow(row);
      }
    }

    const mappedFromIndex = playerRows
      .map((row) => {
        const playerId = getNumber(row, ["PLAYER_ID", "PERSON_ID"]);
        if (playerId <= 0) {
          return null;
        }

        const statsIdentity = statsIdentityByPlayerId.get(playerId);
        const firstName = getString(row, ["PLAYER_FIRST_NAME", "FIRST_NAME"]);
        const lastName = getString(row, ["PLAYER_LAST_NAME", "LAST_NAME"]);
        const fullName =
          getString(row, ["PLAYER_NAME", "DISPLAY_FIRST_LAST"]) ||
          `${firstName} ${lastName}`.trim() ||
          statsIdentity?.fullName || "";
        if (!fullName) return null;
        const teamId = getNumber(row, ["TEAM_ID"], statsIdentity?.teamId ?? 0);
        const teamCode = getString(
          row,
          ["TEAM_ABBREVIATION", "TEAM_CODE", "TEAM"],
          statsIdentity?.teamCode ?? ""
        );

        return {
          playerId,
          firstName,
          lastName,
          fullName,
          headshot: buildPlayerHeadshotUrl(playerId),
          team: resolveTeamReference(teamId, teamCode),
          jersey: getString(row, ["JERSEY", "JERSEY_NUMBER"]) || null,
          position: getString(row, ["POSITION"]) || null,
          height: getString(row, ["HEIGHT"]) || null,
          weight: getString(row, ["WEIGHT"]) || null,
          averages: statsByPlayerId.get(playerId) ?? null
        } satisfies PlayerSummary;
      })
      .filter((player): player is PlayerSummary => player !== null);

    const currentIds = new Set(playerRows.filter((row) =>
      getNumber(row, ["ROSTER_STATUS"], 0) === 1 && getTeamIdentity(getNumber(row, ["TEAM_ID"])) !== null
    ).map((row) => getNumber(row, ["PERSON_ID", "PLAYER_ID"])));
    const indexedRoster = mappedFromIndex.filter((player) => currentIds.has(player.playerId));
    const representedTeams = new Set(indexedRoster.map((player) => player.team?.teamId));
    const hasCompleteIndex = indexedRoster.length === currentIds.size &&
      TEAM_DIRECTORY.every((team) => representedTeams.has(team.teamId)) &&
      new Set(indexedRoster.map((player) => player.playerId)).size === indexedRoster.length;
    const roster = hasCompleteIndex ? indexedRoster : await loadCurrentRosters(deps, forceRefresh);
    const previousById = new Map((previous?.value ?? []).map((player) => [player.playerId, player]));
    const statsUnavailable = playerStatsResult.status === "rejected" || leagueLeadersResult.status === "rejected";

    return roster.map((player): PlayerSummary => {
      const currentAverages = statsByPlayerId.get(player.playerId) ?? player.averages;
      const staleAverages = statsUnavailable ? previousById.get(player.playerId)?.averages : null;
      const averages = currentAverages ? { ...currentAverages } : staleAverages ?? null;
      let statisticsStale = !currentAverages && Boolean(staleAverages);
      if (averages) {
        for (const metric of Object.keys(averages) as Array<keyof typeof averages>) {
          if (averages[metric] !== null) continue;
          const rosterMetric = player.averages?.[metric] ?? null;
          const cachedMetric = staleAverages?.[metric] ?? null;
          averages[metric] = rosterMetric ?? cachedMetric;
          statisticsStale ||= rosterMetric === null && cachedMetric !== null;
        }
      }
      return {
        ...player,
        statisticsStale,
        averages
      };
    }).sort((left, right) => left.fullName.localeCompare(right.fullName));
  };
  const state = await (forceRefresh
    ? getCache(deps).refresh(key, TTL.stats, loader, (players) => players.length > 0)
    : getCache(deps).getOrLoad(key, TTL.stats, loader));
  return { ...state, stale: state.stale || state.value.some((player) => player.statisticsStale) };
}

export async function loadTeamStats(deps: ServiceDeps, forceRefresh = false) {
  const key = `team-stats-dataset:v3:${getCurrentSeason()}`;
  const loader = async () => {
    const [baseResult, advancedResult] = await Promise.allSettled([
      deps.client.getLeagueDashTeamStats("Base"),
      deps.client.getLeagueDashTeamStats("Advanced")
    ]);
    const baseRows = baseResult.status === "fulfilled" ? mapStatsRows<StatsRow>(baseResult.value) : [];
    const advancedRows = advancedResult.status === "fulfilled" ? mapStatsRows<StatsRow>(advancedResult.value) : [];
    const rows = baseRows.length > 0 ? baseRows : advancedRows;
    const advancedByTeamId = new Map(
      advancedRows.map((row) => [getNumber(row, ["TEAM_ID"]), row])
    );

    return new Map<number, TeamSeasonStats>(
      rows.map((row) => {
        const teamId = getNumber(row, ["TEAM_ID", "TeamID"]);
        const advancedRow = advancedByTeamId.get(teamId) ?? {};
        const pointsPerGame = getOptionalNumber(row, ["PTS", "PTS_PER_GAME", "PTS_PG"]);
        const plusMinus = getOptionalNumber(row, ["PLUS_MINUS", "PLUS_MINUS_PER_GAME"]);
        const opponentPointsPerGame =
          getOptionalNumber(row, ["OPP_PTS", "OPP_PTS_PER_GAME", "OPP_PTS_PG"]) ??
          (plusMinus !== null && pointsPerGame !== null ? round(pointsPerGame - plusMinus) : null);
        const values: TeamSeasonStats = {
          pointsPerGame: pointsPerGame === null ? 0 : round(pointsPerGame),
          opponentPointsPerGame: opponentPointsPerGame ?? 0,
          reboundsPerGame: round(getNumber(row, ["REB"])),
          assistsPerGame: round(getNumber(row, ["AST"])),
          netRating: getOptionalNumber(advancedRow, ["NET_RATING"]),
          offensiveRating: getOptionalNumber(advancedRow, ["OFF_RATING", "OFF_RTG", "OFFENSIVE_RATING"]),
          defensiveRating: getOptionalNumber(advancedRow, ["DEF_RATING", "DEF_RTG", "DEFENSIVE_RATING"]),
          pace: getOptionalNumber(advancedRow, ["PACE"]),
          fgPct: getOptionalNumber(row, ["FG_PCT"], 100),
          threePct: getOptionalNumber(row, ["FG3_PCT"], 100)
        };

        return [teamId, values];
      })
    );
  };
  return forceRefresh
    ? getCache(deps).refresh(key, TTL.stats, loader, (stats) => stats instanceof Map && stats.size > 0)
    : getCache(deps).getOrLoad(key, TTL.stats, loader, true, (stats) => stats instanceof Map && stats.size > 0);
}

function mapLiveGame(game: Record<string, unknown>): GameSummary {
  const homeTeam = game.homeTeam as Record<string, unknown>;
  const awayTeam = game.awayTeam as Record<string, unknown>;
  const watch = (game.watch as Record<string, unknown> | undefined) ?? {};
  const broadcast = (watch.broadcast as Record<string, unknown> | undefined) ?? {};
  const nationalBroadcasters = (broadcast.national as Array<Record<string, unknown>> | undefined) ?? [];
  const period = safeNumber((game.period as number | undefined) ?? 0);
  const statusText = String(game.gameStatusText ?? game.gameStatus ?? "");
  const statusValue = safeNumber(game.gameStatus ?? 1);
  const parsedDate = parseNbaDate(String(game.gameDateTimeUTC ?? game.gameEt ?? new Date().toISOString()));
  const canonicalId = canonicalGameId(
    parsedDate.toISOString(),
    String(homeTeam.teamTricode ?? ""),
    String(awayTeam.teamTricode ?? "")
  );
  const nbaGameId = String(game.gameId ?? "");
  registerGameIdentity({
    canonicalGameId: canonicalId,
    nbaGameId,
    espnEventId: null,
    date: parsedDate.toISOString().slice(0, 10),
    homeCode: String(homeTeam.teamTricode ?? ""),
    awayCode: String(awayTeam.teamTricode ?? "")
  });

  return {
    gameId: nbaGameId,
    canonicalId,
    gameCode: String(game.gameCode ?? ""),
    dateTimeUtc: parsedDate.toISOString(),
    dateLabel: parsedDate.toLocaleString("it-IT", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Europe/Rome"
    }),
    status: asGameStatus(statusValue, statusText),
    statusText,
    phase: inferPhase({
      gameId: String(game.gameId ?? ""),
      seriesText: String(game.seriesText ?? ""),
      stageText: String(game.stageText ?? ""),
      seasonStage: String(game.seasonStage ?? "")
    }),
    arena: String((game.arena as Record<string, unknown> | undefined)?.arenaName ?? "") || null,
    nationalTv: nationalBroadcasters.map((item) => String(item.displayName ?? item.callLetters ?? "")).filter(Boolean),
    clock: String(game.gameClock ?? "") || null,
    period: period || null,
    homeTeam: {
      teamId: safeNumber(homeTeam.teamId),
      name: `${homeTeam.teamCity ?? ""} ${homeTeam.teamName ?? ""}`.trim(),
      code: String(homeTeam.teamTricode ?? ""),
      logo: getTeamIdentity(safeNumber(homeTeam.teamId))?.logo ?? "",
      score: homeTeam.score !== undefined ? safeNumber(homeTeam.score) : null,
      record: String(homeTeam.wins ?? "") && String(homeTeam.losses ?? "") ? `${homeTeam.wins}-${homeTeam.losses}` : null
    },
    awayTeam: {
      teamId: safeNumber(awayTeam.teamId),
      name: `${awayTeam.teamCity ?? ""} ${awayTeam.teamName ?? ""}`.trim(),
      code: String(awayTeam.teamTricode ?? ""),
      logo: getTeamIdentity(safeNumber(awayTeam.teamId))?.logo ?? "",
      score: awayTeam.score !== undefined ? safeNumber(awayTeam.score) : null,
      record: String(awayTeam.wins ?? "") && String(awayTeam.losses ?? "") ? `${awayTeam.wins}-${awayTeam.losses}` : null
    }
  };
}

function mapScheduleSnapshotGame(game: Record<string, unknown>): GameSummary {
  const homeTeamData = (game.homeTeam as Record<string, unknown> | undefined) ?? {};
  const awayTeamData = (game.awayTeam as Record<string, unknown> | undefined) ?? {};
  const homeTeamId = safeNumber(homeTeamData.teamId);
  const awayTeamId = safeNumber(awayTeamData.teamId);
  const homeTeam = getTeamIdentity(homeTeamId);
  const awayTeam = getTeamIdentity(awayTeamId);
  const broadcasters = (game.broadcasters as Record<string, unknown> | undefined) ?? {};
  const broadcasterLists = [
    broadcasters.nationalTvBroadcasters,
    broadcasters.nationalBroadcasters,
    broadcasters.homeTvBroadcasters,
    broadcasters.awayTvBroadcasters
  ].filter((value): value is Array<Record<string, unknown>> => Array.isArray(value));
  const nationalTv = [...new Set(
    broadcasterLists
      .flat()
      .map((item) => String(item.displayName ?? item.broadcasterDisplay ?? item.broadcasterAbbreviation ?? ""))
      .filter(Boolean)
  )];
  const statusValue = safeNumber(game.gameStatus, 1);
  const rawStatusText = String(game.gameStatusText ?? "");
  const status = asGameStatus(statusValue, rawStatusText);
  const statusText =
    status === "scheduled"
      ? rawStatusText && rawStatusText.includes("ET")
        ? rawStatusText
        : "In programma"
      : rawStatusText || (status === "final" ? "Finale" : "Live");
  const homeScoreRaw = homeTeamData.score;
  const awayScoreRaw = awayTeamData.score;
  const homeScore =
    homeScoreRaw !== undefined && homeScoreRaw !== null && homeScoreRaw !== "" ? safeNumber(homeScoreRaw) : null;
  const awayScore =
    awayScoreRaw !== undefined && awayScoreRaw !== null && awayScoreRaw !== "" ? safeNumber(awayScoreRaw) : null;
  const parsedDate = parseNbaDate(String(game.gameDateTimeUTC ?? game.gameDateEst ?? new Date().toISOString()));
  const canonicalId = canonicalGameId(parsedDate.toISOString(), homeTeam?.code ?? "", awayTeam?.code ?? "");
  const nbaGameId = String(game.gameId ?? "");
  if (nbaGameId) {
    nbaGameIdsByCanonicalId.set(canonicalId, nbaGameId);
    registerGameIdentity({
      canonicalGameId: canonicalId,
      nbaGameId,
      espnEventId: null,
      date: parsedDate.toISOString().slice(0, 10),
      homeCode: homeTeam?.code ?? "",
      awayCode: awayTeam?.code ?? ""
    });
  }

  return {
    gameId: nbaGameId,
    canonicalId,
    gameCode: String(game.gameCode ?? "") || null,
    dateTimeUtc: parsedDate.toISOString(),
    dateLabel: parsedDate.toLocaleString("it-IT", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Europe/Rome"
    }),
    status,
    statusText,
    phase: inferPhase({
      gameId: String(game.gameId ?? ""),
      seriesText: String(game.seriesText ?? ""),
      stageText: String(game.stageText ?? ""),
      seasonStage: String(game.seasonStage ?? "")
    }),
    arena: String((game.arenaName as string | undefined) ?? "") || null,
    nationalTv,
    clock: null,
    period: null,
    homeTeam: {
      teamId: homeTeamId,
      name: homeTeam?.name ?? `${String(homeTeamData.teamCity ?? "")} ${String(homeTeamData.teamName ?? "")}`.trim(),
      code: homeTeam?.code ?? String(homeTeamData.teamTricode ?? ""),
      logo: homeTeam?.logo ?? "",
      score: homeScore,
      record:
        homeTeamData.wins !== undefined && homeTeamData.losses !== undefined
          ? `${homeTeamData.wins}-${homeTeamData.losses}`
          : null
    },
    awayTeam: {
      teamId: awayTeamId,
      name: awayTeam?.name ?? `${String(awayTeamData.teamCity ?? "")} ${String(awayTeamData.teamName ?? "")}`.trim(),
      code: awayTeam?.code ?? String(awayTeamData.teamTricode ?? ""),
      logo: awayTeam?.logo ?? "",
      score: awayScore,
      record:
        awayTeamData.wins !== undefined && awayTeamData.losses !== undefined
          ? `${awayTeamData.wins}-${awayTeamData.losses}`
          : null
    }
  };
}

export function resolveNbaGameId(canonicalId: string) {
  return nbaGameIdsByCanonicalId.get(canonicalId) ?? null;
}

export async function loadTodayGames(deps: ServiceDeps, forceRefresh = false) {
  const key = `today-games:${getItalianDate()}`;
  const loader = async () => {
    const response = (await deps.client.getLiveScoreboard()) as { scoreboard?: { games?: Array<Record<string, unknown>> } };
    return (response.scoreboard?.games ?? []).map((game) => mapLiveGame(game));
  };
  const cacheStore = getCache(deps);
  const cached = await cacheStore.getCached<GameSummary[]>(key);
  if (!forceRefresh && cached && !cached.stale && !cached.value.some((game) => game.status === "live")) return cached;
  try {
    const value = await loader();
    const now = Date.now();
    const updatedAt = new Date().toISOString();
    let previousPersisted: { value?: GameSummary[]; updatedAt?: string } | null = null;
    let persistedReadFailed = false;
    if (deps.runtimeEnv?.cache) {
      try {
        previousPersisted = await deps.runtimeEnv.cache.get<{ value?: GameSummary[]; updatedAt?: string }>(key, "json");
      } catch {
        persistedReadFailed = true;
      }
    }
    const persistedGames = previousPersisted?.value ?? [];
    const oldById = new Map(persistedGames.map((game) => [game.gameId, game]));
    const finalized = value.some((game) => game.status === "final" && oldById.get(game.gameId)?.status !== "final");
    let persist = false;
    if (deps.allowKvPut && !persistedReadFailed) {
      const lastPersistedAt = previousPersisted?.updatedAt ? Date.parse(previousPersisted.updatedAt) : 0;
      const neverPersisted = !previousPersisted?.updatedAt;
      const structurallyChanged = !previousPersisted?.value || hasMeaningfulGameChange(persistedGames, value);
      const urgent = finalized || (previousPersisted?.value ? hasAddedOrRemovedGames(persistedGames, value) : false);
      persist = structurallyChanged && (Boolean(urgent) || neverPersisted || now - lastPersistedAt >= 5 * 60_000);
    }
    const retainedUpdatedAt = persist
      ? updatedAt
      : previousPersisted?.updatedAt ?? (persistedReadFailed ? updatedAt : cached?.updatedAt ?? updatedAt);
    await cacheStore.set(key, value, TTL.live, retainedUpdatedAt, persist, 7 * 24 * 60 * 60 * 1000);
    return { value, updatedAt: retainedUpdatedAt, stale: false };
  } catch (error) {
    if (cached) return { ...cached, stale: true };
    throw error;
  }
}

export async function fetchTodayGamesFromProvider(deps: ServiceDeps) {
  const date = getItalianDate();
  const key = `today-games:${date}`;
  const loader = async () => {
    const response = (await deps.client.getLiveScoreboard()) as { scoreboard?: { games?: Array<Record<string, unknown>> } };
    return (response.scoreboard?.games ?? []).map((game) => mapLiveGame(game));
  };
  return getCache(deps).getOrLoad(key, TTL.live, loader, true, () => true);
}

export function liveStandingsSignature(games: GameSummary[]) {
  return JSON.stringify(games.map((game) => [game.gameId, game.status, game.homeTeam.score, game.awayTeam.score])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

export function liveVisualSignature(games: GameSummary[]) {
  return JSON.stringify(games.map((game) => [game.gameId, game.status, game.statusText, game.period, game.clock, game.homeTeam.teamId, game.awayTeam.teamId, game.homeTeam.score, game.awayTeam.score, game.dateTimeUtc])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

function hasAddedOrRemovedGames(previous: GameSummary[], next: GameSummary[]) {
  const previousIds = new Set(previous.map((game) => game.gameId));
  const nextIds = new Set(next.map((game) => game.gameId));
  return previousIds.size !== nextIds.size || Array.from(previousIds).some((id) => !nextIds.has(id));
}

function hasMeaningfulGameChange(previous: GameSummary[], next: GameSummary[]) {
  return liveStandingsSignature(previous) !== liveStandingsSignature(next);
}

export async function loadResultCheckGames(deps: ServiceDeps, italianDate: string, forceRefresh = false) {
  let live: Awaited<ReturnType<typeof loadTodayGames>>;
  let liveFailed = false;
  try {
    live = await loadTodayGames(deps, forceRefresh);
  } catch (error) {
    liveFailed = true;
    console.warn("[results] live scoreboard failed", error instanceof Error ? error.message : error);
    live = { value: [], updatedAt: new Date().toISOString(), stale: true };
  }
  let previousDayGames: GameSummary[] = [];
  let previousDayFailed = false;
  try {
    if (deps.client.getEspnScoreboardByDate) {
      previousDayGames = mapEspnScoreboardGames(await deps.client.getEspnScoreboardByDate(addCalendarDays(italianDate, -1)));
    }
  } catch (error) {
    previousDayFailed = true;
    console.warn("[results] ESPN previous-day scoreboard failed", error instanceof Error ? error.message : error);
  }

  const needsCdnFallback = true;
  let cdnFailed = false;
  if (needsCdnFallback) {
    try {
      const snapshot = await loadScheduleSnapshotGames(deps, forceRefresh);
      const cdnGames = snapshot.value.filter((game) => {
        const date = getCalendarDate(game.dateTimeUtc);
        return date === addCalendarDays(italianDate, -1) || date === italianDate;
      });
      const mergedPrevious = new Map(previousDayGames.map((game) => [game.canonicalId, game]));
      for (const game of cdnGames) {
        const current = mergedPrevious.get(game.canonicalId);
        if (!current || (game.status === "final" && current.status !== "final")) mergedPrevious.set(game.canonicalId, game);
      }
      previousDayGames = Array.from(mergedPrevious.values());
    } catch (error) {
      cdnFailed = true;
      console.warn("[results] NBA CDN result fallback failed", error instanceof Error ? error.message : error);
    }
  }

  if (liveFailed && previousDayFailed && cdnFailed) {
    throw new Error("All result sources failed.");
  }

  const byId = new Map(live.value.map((game) => [game.canonicalId, game]));
  for (const game of previousDayGames) {
    const key = game.canonicalId;
    const current = byId.get(key);
    if (!current || (game.status === "final" && current.status !== "final")) byId.set(key, game);
  }
  return { ...live, value: Array.from(byId.values()), liveSourceFailed: liveFailed };
}

export async function loadScheduleSnapshotGames(deps: ServiceDeps, forceRefresh = false) {
  const loader = async () => {
    const scheduleSnapshot = (await deps.client.getScheduleSnapshot()) as {
      leagueSchedule?: {
        gameDates?: Array<{ gameDate: string; games: Array<Record<string, unknown>> }>;
      };
    };

    return (scheduleSnapshot.leagueSchedule?.gameDates ?? [])
      .flatMap((entry) => entry.games)
      .map((game) => mapScheduleSnapshotGame(game))
      .sort((left, right) => left.dateTimeUtc.localeCompare(right.dateTimeUtc));
  };
  const key = `schedule-snapshot-games:${getCurrentSeason()}:v2`;
  return forceRefresh ? getCache(deps).refresh(key, TTL.calendar, loader, (games) => games.length > 0) : getCache(deps).getOrLoad(key, TTL.calendar, loader, true, (games) => games.length > 0);
}

/**
 * Full-season schedule for one team from ESPN (single request, ~40 KB).
 * The NBA Stats schedule snapshot used elsewhere regularly exceeds the
 * 6s provider timeout (plus retry), which left team detail pages with
 * zero recent/upcoming games; this is the reliable per-team source.
 */
export async function loadEspnTeamScheduleGames(deps: ServiceDeps, teamId: number) {
  if (!deps.client.getEspnTeamSchedule) {
    return [];
  }
  const key = `espn-team-schedule:v2:${getCurrentSeason()}:${teamId}`;
  try {
    const state = await withTimeout(
      getCache(deps).getOrLoad(
        key,
        TTL.calendar,
        async () => mapEspnScoreboardGames(await deps.client.getEspnTeamSchedule!(teamId)),
        true,
        (games) => games.length > 0
      ),
      12_000,
      "ESPN team schedule"
    );
    return state.value;
  } catch (error) {
    console.warn("[teams] ESPN team schedule unavailable", error instanceof Error ? error.message : error);
    return [];
  }
}

export async function loadRecentGames(deps: ServiceDeps, days = 45) {
  if (!deps.client.getGamesSchedule) {
    return [];
  }

  const to = getItalianDate();
  const from = addCalendarDays(to, 1 - days);
  const key = `espn-recent-games:v3:${days}`;
  const cacheStore = getCache(deps);
  const previous = await cacheStore.getCached<GameSummary[]>(key, false);
  if (previous && !previous.stale && getItalianDate(new Date(previous.updatedAt)) !== to) {
    await cacheStore.set(key, previous.value, 0, previous.updatedAt);
  }
  const inRange = (game: GameSummary) => {
    const date = getItalianDate(new Date(game.dateTimeUtc));
    return date >= from && date <= to;
  };
  const loader = async () => {
    const response = (await deps.client.getGamesSchedule(from, to)) as {
      data?: unknown[];
    };
    if (!Array.isArray(response.data)) throw new Error("Invalid ESPN recent-games response.");
    return mapEspnScoreboardGames({ events: response.data }).filter(inRange);
  };

  try {
    const cached = await cacheStore.getOrLoad(
      key,
      TTL.calendar,
      loader,
      true,
      Array.isArray,
      undefined,
      false
    );
    return cached.value.filter(inRange);
  } catch (error) {
    console.warn("[games] ESPN recent-games fallback failed", error instanceof Error ? error.message : error);
    return [];
  }
}

export interface CalendarChunk { from: string; to: string }

/** Split a range into calendar-month chunks (ESPN is queried day by day). */
export function splitRangeIntoMonthlyChunks(from: string, to: string): CalendarChunk[] {
  const chunks: CalendarChunk[] = [];
  let cursor = from;
  while (cursor <= to) {
    const [year, month] = cursor.split("-").map(Number);
    const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const chunkTo = monthEnd < to ? monthEnd : to;
    chunks.push({ from: cursor, to: chunkTo });
    cursor = addCalendarDays(chunkTo, 1);
  }
  return chunks;
}

function rangeDayCount(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

function mergeCalendarGames(espnGames: GameSummary[], cdnGames: GameSummary[], liveGames: GameSummary[] | null, range: CalendarChunk) {
  const buildMergeKey = (game: GameSummary) => {
    const teamIds = [game.homeTeam.teamId, game.awayTeam.teamId].filter((id) => id > 0).sort((a, b) => a - b);
    const codes = [game.homeTeam.code, game.awayTeam.code].filter(Boolean).sort();
    return `${getCalendarDate(game.dateTimeUtc)}:${teamIds.join(":") || codes.join(":")}`;
  };
  const mergeGameData = (primary: GameSummary, secondary: GameSummary): GameSummary => {
    const statusRank = { scheduled: 0, live: 1, final: 2 } as const;
    const useSecondaryStatus = statusRank[secondary.status] > statusRank[primary.status];
    const primaryHasScores = primary.homeTeam.score !== null && primary.awayTeam.score !== null;
    const secondaryHasScores = secondary.homeTeam.score !== null && secondary.awayTeam.score !== null;
    const useSecondaryScores =
      secondaryHasScores &&
      (secondary.status === "final" ||
        !primaryHasScores ||
        statusRank[secondary.status] >= statusRank[primary.status]);
    return {
      ...primary,
      status: useSecondaryStatus ? secondary.status : primary.status,
      statusText: useSecondaryStatus ? secondary.statusText : primary.statusText,
      clock: useSecondaryScores ? secondary.clock : primary.clock ?? secondary.clock,
      period: useSecondaryScores ? secondary.period : primary.period ?? secondary.period,
      homeTeam: {
        ...primary.homeTeam,
        score: useSecondaryScores ? secondary.homeTeam.score : primary.homeTeam.score ?? secondary.homeTeam.score,
        record: primary.homeTeam.record ?? secondary.homeTeam.record
      },
      awayTeam: {
        ...primary.awayTeam,
        score: useSecondaryScores ? secondary.awayTeam.score : primary.awayTeam.score ?? secondary.awayTeam.score,
        record: primary.awayTeam.record ?? secondary.awayTeam.record
      }
    };
  };
  const mergedByKey = new Map<string, GameSummary>();
  for (const game of espnGames) mergedByKey.set(buildMergeKey(game), game);
  for (const game of cdnGames) {
    const key = buildMergeKey(game);
    const current = mergedByKey.get(key);
    mergedByKey.set(key, current ? mergeGameData(current, game) : game);
  }
  for (const game of liveGames ?? []) {
    const key = buildMergeKey(game);
    const current = mergedByKey.get(key);
    mergedByKey.set(key, current ? mergeGameData(current, game) : game);
  }
  return Array.from(mergedByKey.values())
    .filter((game) => {
      const date = getCalendarDate(game.dateTimeUtc);
      return date >= range.from && date <= range.to;
    })
    .sort((left, right) => left.dateTimeUtc.localeCompare(right.dateTimeUtc));
}

async function loadEspnGamesForRange(deps: ServiceDeps, range: CalendarChunk) {
  let response: { data?: unknown[] };
  if (range.from === range.to && deps.client.getEspnScoreboardByDate) {
    // An Italian day can contain late US-Eastern games from the previous
    // provider date, so query both adjacent American dates.
    const [previous, current] = await Promise.all([
      deps.client.getEspnScoreboardByDate(addCalendarDays(range.from, -1)),
      deps.client.getEspnScoreboardByDate(range.from)
    ]);
    response = {
      data: [
        ...(((previous as { events?: unknown[] }).events) ?? []),
        ...(((current as { events?: unknown[] }).events) ?? [])
      ]
    };
  } else {
    response = (await deps.client.getGamesSchedule(range.from, range.to)) as { data?: unknown[] };
  }
  return mapEspnScoreboardGames({ events: response.data ?? [] }).filter((game) => {
    const date = getCalendarDate(game.dateTimeUtc);
    return date >= range.from && date <= range.to;
  });
}

function espnChunkKey(chunk: CalendarChunk) {
  return `espn-calendar:v2:${chunk.from}:${chunk.to}`;
}

function espnChunkTtlMs(chunk: CalendarChunk) {
  const today = getItalianDate();
  if (chunk.to < today) return 7 * 24 * 60 * 60_000; // past month: results are final
  if (chunk.from > today) return 24 * 60 * 60_000; // future month: schedule rarely changes
  return TTL.calendar; // current month
}

export async function loadCalendarRange(deps: ServiceDeps, from?: string, to?: string, forceRefresh = false) {
  const range = clampToSeason(from, to);
  const key = `calendar:v8:${range.from}:${range.to}`;
  const today = getItalianDate();
  const isCurrentDay = range.from <= today && range.to >= today;
  const providerTimeoutMs = Math.min(deps.runtimeEnv?.requestTimeoutMs ?? 6_000, 2_000);
  const ttl = isCurrentDay ? TTL.live : TTL.calendar;
  // A season range queried day-by-day on ESPN is ~304 subrequests: it can
  // never finish inside the 2s interactive timeout nor the Workers
  // subrequest budget, which is why the full calendar stayed 503 and the
  // 6h cron never regenerated it. Large ranges therefore use the single
  // schedule-snapshot request as the base and overlay monthly ESPN chunks
  // cached in KV; the cron refreshes one chunk per run.
  const isLargeRange = rangeDayCount(range.from, range.to) > 31;

  const loader = async () => {
    let espnGames: GameSummary[] = [];
    let espnPartial = false;
    let espnFailed = false;

    if (!isLargeRange) {
      const espnKey = espnChunkKey(range);
      const espnRequest = forceRefresh
        ? getCache(deps).refresh(espnKey, ttl, () => loadEspnGamesForRange(deps, range), () => true)
        : getCache(deps).getOrLoad(espnKey, ttl, () => loadEspnGamesForRange(deps, range), true, () => true);
      const espnResult = await Promise.allSettled([
        forceRefresh ? espnRequest : withTimeout(espnRequest, providerTimeoutMs, "ESPN calendar")
      ]).then(([result]) => result);
      if (espnResult.status === "fulfilled") {
        espnGames = espnResult.value.value;
        espnPartial = espnResult.value.stale;
      } else {
        espnFailed = true;
        console.warn("[calendar] ESPN unavailable", espnResult.reason instanceof Error ? espnResult.reason.message : espnResult.reason);
      }
    } else {
      const chunks = splitRangeIntoMonthlyChunks(range.from, range.to);
      const cachedChunks = await Promise.all(
        chunks.map(async (chunk) => ({ chunk, state: await getCache(deps).getCached<GameSummary[]>(espnChunkKey(chunk)).catch(() => null) }))
      );
      if (forceRefresh) {
        // Refresh at most one monthly chunk per invocation (~31 ESPN
        // subrequests): current month first, then missing, then stale.
        const priority = (entry: (typeof cachedChunks)[number]) => {
          const isCurrent = entry.chunk.from <= today && entry.chunk.to >= today;
          if (isCurrent && (!entry.state || entry.state.stale)) return 0;
          if (!entry.state) return 1;
          if (entry.state.stale) return 2;
          return 3;
        };
        const target = [...cachedChunks].sort((a, b) => priority(a) - priority(b) || a.chunk.from.localeCompare(b.chunk.from))[0];
        if (target && priority(target) < 3) {
          try {
            const refreshed = await getCache(deps).refresh(
              espnChunkKey(target.chunk),
              espnChunkTtlMs(target.chunk),
              () => loadEspnGamesForRange(deps, target.chunk),
              () => true
            );
            target.state = { value: refreshed.value, updatedAt: refreshed.updatedAt, stale: false };
          } catch (error) {
            console.warn("[calendar] ESPN chunk refresh failed", target.chunk, error instanceof Error ? error.message : error);
          }
        }
      }
      let anyChunkAvailable = false;
      for (const { state } of cachedChunks) {
        if (state) {
          anyChunkAvailable = true;
          espnGames.push(...state.value);
          if (state.stale) espnPartial = true;
        } else {
          espnPartial = true;
        }
      }
      espnFailed = !anyChunkAvailable;
    }

    const cdnTimeoutMs = forceRefresh ? 25_000 : isLargeRange ? 10_000 : providerTimeoutMs;
    const [cdnResult, liveResult] = await Promise.allSettled([
      withTimeout(loadScheduleSnapshotGames(deps, forceRefresh), cdnTimeoutMs, "NBA calendar enrichment"),
      isCurrentDay
        ? forceRefresh
          ? loadTodayGames(deps, true)
          : withTimeout(fetchTodayGamesFromProvider(deps), providerTimeoutMs, "NBA live scoreboard")
        : Promise.resolve(null)
    ]);
    const cdnGames = cdnResult.status === "fulfilled"
      ? cdnResult.value.value.filter((game) => {
        const date = getCalendarDate(game.dateTimeUtc);
        return date >= range.from && date <= range.to;
      })
      : [];
    if (cdnResult.status === "rejected") {
      console.warn("[calendar] NBA CDN schedule unavailable",
        cdnResult.reason instanceof Error ? cdnResult.reason.message : cdnResult.reason);
    }
    if (liveResult.status === "rejected") {
      console.warn("[calendar] NBA live scoreboard unavailable",
        liveResult.reason instanceof Error ? liveResult.reason.message : liveResult.reason);
    }
    if (espnFailed && cdnResult.status === "rejected") {
      throw new Error("All calendar sources failed.");
    }

    return {
      games: mergeCalendarGames(
        espnGames,
        cdnGames,
        liveResult.status === "fulfilled" ? liveResult.value?.value ?? null : null,
        range
      ),
      partial: espnPartial || espnFailed || cdnResult.status === "rejected" ||
        liveResult.status === "rejected" ||
        (cdnResult.status === "fulfilled" && cdnResult.value.stale) ||
        (liveResult.status === "fulfilled" && Boolean(liveResult.value?.stale))
    };
  };
  // An empty day is a valid calendar response (there may simply be no games).
  const state = forceRefresh ? await getCache(deps).refresh(key, ttl, loader, () => true) : await getCache(deps).getOrLoad(key, ttl, loader, true, () => true);
  if (state.value.partial && !state.stale) {
    // Retry partial snapshots on the next read without blocking the response.
    await getCache(deps).set(key, state.value, 0, state.updatedAt);
  }
  return {
    ...state,
    stale: state.stale || state.value.partial,
    value: state.value.games.filter((game) => {
      const date = getCalendarDate(game.dateTimeUtc);
      return date >= range.from && date <= range.to;
    })
  };
}

export function splitByConference(rows: StandingsRow[]) {
  return {
    east: rows.filter((row) => row.conference === "East"),
    west: rows.filter((row) => row.conference === "West")
  };
}

export function getDirectoryTeams() {
  return TEAM_DIRECTORY;
}
