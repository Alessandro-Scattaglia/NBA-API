import { getCurrentSeason, getSeasonPhase, seasonEndYear } from "../../config/season.js";
import type {
  ApiEnvelope,
  Conference,
  GameSummary,
  PlayoffsResponse,
  PostseasonConferenceSnapshot,
  PostseasonKeyDate,
  PostseasonRound,
  PostseasonSeries,
  PostseasonSeriesStatus,
  StandingsRow
} from "../../types/dto/index.js";
import { loadCalendarRange, loadStandings, loadTodayGames, splitByConference } from "../shared/datasets.js";
import { toEnvelope } from "../shared/envelope.js";
import type { ServiceDeps } from "../shared/types.js";

// Built at request time from the explicit season: deriving these dates at
// module load froze them to the Workers epoch season (1969-70 -> year 2070).
export function buildKeyDates(season: string): PostseasonKeyDate[] {
  const endYear = seasonEndYear(season);
  return [
  {
    key: "regular-season-finale",
    label: "Ultimo giorno di regular season",
    startDate: `${endYear}-04-12`,
    endDate: null,
    note: "La griglia postseason si chiude dopo le 15 partite del final Sunday."
  },
  {
    key: "play-in-window",
    label: "SoFi NBA Play-In Tournament",
    startDate: `${endYear}-04-14`,
    endDate: `${endYear}-04-17`,
    note: "Le squadre dal 7° al 10° posto di ogni conference si giocano le seed 7 e 8."
  },
  {
    key: "playoffs-begin",
    label: "Inizio playoff NBA",
    startDate: `${endYear}-04-18`,
    endDate: null,
    note: "Parte il primo turno con serie al meglio delle 7 partite."
  },
  {
    key: "finals-begin",
    label: "Inizio NBA Finals",
    startDate: `${endYear}-06-03`,
    endDate: null,
    note: "Gara 1 delle Finals in esclusiva ABC."
  }
  ];
}

export function buildFinalsDates(season: string): PostseasonKeyDate[] {
  const endYear = seasonEndYear(season);
  return [
  {
    key: "finals-game-1",
    label: `Finals ${endYear} - Gara 1`,
    startDate: `${endYear}-06-03`,
    endDate: null,
    note: "ABC, 20:30 ET"
  },
  {
    key: "finals-game-2",
    label: `Finals ${endYear} - Gara 2`,
    startDate: `${endYear}-06-05`,
    endDate: null,
    note: "ABC, 20:30 ET"
  },
  {
    key: "finals-game-3",
    label: `Finals ${endYear} - Gara 3`,
    startDate: `${endYear}-06-08`,
    endDate: null,
    note: "ABC, 20:30 ET"
  },
  {
    key: "finals-game-4",
    label: `Finals ${endYear} - Gara 4`,
    startDate: `${endYear}-06-10`,
    endDate: null,
    note: "ABC, 20:30 ET"
  },
  {
    key: "finals-game-5",
    label: `Finals ${endYear} - Gara 5`,
    startDate: `${endYear}-06-13`,
    endDate: null,
    note: "Se necessaria, ABC, 20:30 ET"
  },
  {
    key: "finals-game-6",
    label: `Finals ${endYear} - Gara 6`,
    startDate: `${endYear}-06-16`,
    endDate: null,
    note: "Se necessaria, ABC, 20:30 ET"
  },
  {
    key: "finals-game-7",
    label: `Finals ${endYear} - Gara 7`,
    startDate: `${endYear}-06-19`,
    endDate: null,
    note: "Se necessaria, ABC, 20:30 ET"
  }
  ];
}

const FORMAT_NOTES = [
  "Le seed dalla 1 alla 6 entrano direttamente nel tabellone playoff di conference.",
  "Le seed 7 e 8 si affrontano per il posto n. 7; la perdente ha un'ultima chance contro la vincente di 9 contro 10 per il posto n. 8.",
  "La perdente della sfida 9 contro 10 viene eliminata subito dalla postseason.",
  "Ogni serie playoff e Finals e al meglio delle 7 con formato 2-2-1-1-1 e vantaggio campo per la seed migliore."
];

const PLAY_IN_SLOTS = [
  {
    highSeed: 7,
    lowSeed: 8,
    note: "La vincente entra nei playoff come seed n. 7."
  },
  {
    highSeed: 9,
    lowSeed: 10,
    note: "La perdente viene eliminata; la vincente si gioca poi la seed n. 8."
  }
] as const;

const FIRST_ROUND_SLOTS = [
  {
    highSeed: 1,
    lowSeed: 8
  },
  {
    highSeed: 2,
    lowSeed: 7
  },
  {
    highSeed: 3,
    lowSeed: 6
  },
  {
    highSeed: 4,
    lowSeed: 5
  }
] as const;

function sortGames(games: GameSummary[]) {
  return games.slice().sort((left, right) => left.dateTimeUtc.localeCompare(right.dateTimeUtc));
}

function getGameTeamIds(game: GameSummary) {
  return [game.homeTeam.teamId, game.awayTeam.teamId];
}

function isMatchup(game: GameSummary, firstTeamId: number, secondTeamId: number) {
  const [homeTeamId, awayTeamId] = getGameTeamIds(game);

  return (
    (homeTeamId === firstTeamId && awayTeamId === secondTeamId) ||
    (homeTeamId === secondTeamId && awayTeamId === firstTeamId)
  );
}

function findSeriesGames(games: GameSummary[], firstTeamId: number, candidateTeamIds: number[]) {
  for (const candidateTeamId of candidateTeamIds) {
    const seriesGames = sortGames(games.filter((game) => isMatchup(game, firstTeamId, candidateTeamId)));

    if (seriesGames.length > 0) {
      return seriesGames;
    }
  }

  return [] as GameSummary[];
}

function buildSeriesLabel(
  highSeed: number,
  lowSeed: number,
  highSeedTeam: StandingsRow | null,
  lowSeedTeam: StandingsRow | null
) {
  const highLabel = highSeedTeam ? `(${highSeed}) ${highSeedTeam.name}` : `(${highSeed}) TBD`;
  const lowLabel = lowSeedTeam ? `(${lowSeed}) ${lowSeedTeam.name}` : `(${lowSeed}) TBD`;
  return `${highLabel} vs. ${lowLabel}`;
}

function getLatestUpdatedAt(values: string[]) {
  return values.slice().sort().at(-1) ?? new Date().toISOString();
}

function mergeLivePostseasonGames(scheduleGames: GameSummary[], todayGames: GameSummary[]) {
  const liveByGameId = new Map(
    todayGames
      .filter((game) => game.phase === "play-in" || game.phase === "playoffs")
      .map((game) => [game.gameId, game])
  );

  const mergedGames = scheduleGames.map((game) => liveByGameId.get(game.gameId) ?? game);
  const knownGameIds = new Set(mergedGames.map((game) => game.gameId));
  const liveOnlyGames = todayGames.filter(
    (game) =>
      (game.phase === "play-in" || game.phase === "playoffs") &&
      !knownGameIds.has(game.gameId)
  );

  return sortGames([...mergedGames, ...liveOnlyGames]);
}

function buildTeamsBySeed(rows: StandingsRow[]) {
  return new Map(rows.map((row) => [row.seed, row]));
}

function buildTeamsById(rows: StandingsRow[]) {
  return new Map(rows.map((row) => [row.teamId, row]));
}

function buildPlayInSeries(
  conference: Conference,
  teamsBySeed: Map<number, StandingsRow>,
  playInGames: GameSummary[]
) {
  return PLAY_IN_SLOTS.map<PostseasonSeries>((slot) => {
    const highSeedTeam = teamsBySeed.get(slot.highSeed) ?? null;
    const lowSeedTeam = teamsBySeed.get(slot.lowSeed) ?? null;
    const games =
      highSeedTeam && lowSeedTeam
        ? sortGames(playInGames.filter((game) => isMatchup(game, highSeedTeam.teamId, lowSeedTeam.teamId)))
        : [];

    return {
      conference,
      round: "play-in",
      status: "scheduled",
      label: buildSeriesLabel(slot.highSeed, slot.lowSeed, highSeedTeam, lowSeedTeam),
      seedHigh: slot.highSeed,
      seedLow: slot.lowSeed,
      highSeedTeam,
      lowSeedTeam,
      note: slot.note,
      games
    };
  });
}

function buildFirstRoundSeries(
  conference: Conference,
  conferenceRows: StandingsRow[],
  teamsBySeed: Map<number, StandingsRow>,
  playoffGames: GameSummary[]
) {
  const teamsById = buildTeamsById(conferenceRows);
  const playInCandidateIds = conferenceRows
    .filter((row) => row.seed >= 7 && row.seed <= 10)
    .map((row) => row.teamId);

  return FIRST_ROUND_SLOTS.map<PostseasonSeries>((slot) => {
    const highSeedTeam = teamsBySeed.get(slot.highSeed) ?? null;
    const expectedLowSeedTeam = teamsBySeed.get(slot.lowSeed) ?? null;
    const candidateTeamIds =
      slot.lowSeed <= 6 && expectedLowSeedTeam ? [expectedLowSeedTeam.teamId] : playInCandidateIds;
    const games = highSeedTeam ? findSeriesGames(playoffGames, highSeedTeam.teamId, candidateTeamIds) : [];
    const detectedOpponentId =
      highSeedTeam && games.length > 0
        ? getGameTeamIds(games[0]).find((teamId) => teamId !== highSeedTeam.teamId) ?? null
        : null;
    const lowSeedTeam =
      detectedOpponentId !== null ? (teamsById.get(detectedOpponentId) ?? null) : slot.lowSeed <= 6 ? expectedLowSeedTeam : null;
    const status: PostseasonSeriesStatus = lowSeedTeam ? "confirmed" : "awaiting-play-in";
    const note =
      lowSeedTeam !== null
        ? "Serie del primo turno confermata."
        : `La seed n. ${slot.lowSeed} verra decisa dal Play-In Tournament.`;

    return {
      conference,
      round: "first-round",
      status,
      label: buildSeriesLabel(slot.highSeed, slot.lowSeed, highSeedTeam, lowSeedTeam),
      seedHigh: slot.highSeed,
      seedLow: slot.lowSeed,
      highSeedTeam,
      lowSeedTeam,
      note,
      games
    };
  });
}

function getSeriesWinner(series: PostseasonSeries): StandingsRow | null {
  if (!series.highSeedTeam || !series.lowSeedTeam) return null;
  let h = 0, l = 0;
  for (const g of series.games) {
    if (g.status !== "final") continue;
    const homeId = g.homeTeam.teamId;
    if (g.homeTeam.score === null || g.awayTeam.score === null) continue;
    if (homeId === series.highSeedTeam.teamId) {
      g.homeTeam.score > g.awayTeam.score ? h++ : l++;
    } else {
      g.awayTeam.score > g.homeTeam.score ? h++ : l++;
    }
  }
  if (h === 4) return series.highSeedTeam;
  if (l === 4) return series.lowSeedTeam;
  return null;
}

function extractPlayedSeries(
  conference: Conference,
  round: PostseasonRound,
  slotHigh: number,
  slotLow: number,
  seriesA: PostseasonSeries | null,
  seriesB: PostseasonSeries | null,
  playoffGames: GameSummary[]
): PostseasonSeries {
  const candidatesA = [seriesA?.highSeedTeam, seriesA?.lowSeedTeam].filter((t): t is StandingsRow => t !== null);
  const candidatesB = [seriesB?.highSeedTeam, seriesB?.lowSeedTeam].filter((t): t is StandingsRow => t !== null);
  const winnerA = seriesA ? getSeriesWinner(seriesA) : null;
  const winnerB = seriesB ? getSeriesWinner(seriesB) : null;

  let highSeedTeam: StandingsRow | null = null;
  let lowSeedTeam: StandingsRow | null = null;
  let games: GameSummary[] = [];

  // Try to find if any team from A has played against any team from B
  for (const teamA of candidatesA) {
    for (const teamB of candidatesB) {
      const matchupGames = findSeriesGames(playoffGames, teamA.teamId, [teamB.teamId]);
      if (matchupGames.length > 0) {
        games = matchupGames;
        highSeedTeam = teamA.seed < teamB.seed ? teamA : teamB;
        lowSeedTeam = teamA.seed < teamB.seed ? teamB : teamA;
        break;
      }
    }
    if (games.length > 0) break;
  }

  if (games.length === 0 && winnerA && winnerB) {
    highSeedTeam = winnerA.seed < winnerB.seed ? winnerA : winnerB;
    lowSeedTeam = winnerA.seed < winnerB.seed ? winnerB : winnerA;
  }

  const hasResolvedMatchup = games.length > 0 || (winnerA !== null && winnerB !== null);
  const label = buildSeriesLabel(
    hasResolvedMatchup ? (highSeedTeam?.seed ?? slotHigh) : slotHigh,
    hasResolvedMatchup ? (lowSeedTeam?.seed ?? slotLow) : slotLow,
    hasResolvedMatchup ? highSeedTeam : null,
    hasResolvedMatchup ? lowSeedTeam : null
  );

  return {
    conference,
    round,
    status: games.length > 0 ? "confirmed" : winnerA && winnerB ? "scheduled" : "awaiting-play-in",
    label,
    seedHigh: hasResolvedMatchup ? (highSeedTeam?.seed ?? slotHigh) : slotHigh,
    seedLow: hasResolvedMatchup ? (lowSeedTeam?.seed ?? slotLow) : slotLow,
    highSeedTeam: hasResolvedMatchup ? highSeedTeam : null,
    lowSeedTeam: hasResolvedMatchup ? lowSeedTeam : null,
    note: null,
    games
  };
}

function buildSemifinalsSeries(
  conference: Conference,
  firstRoundSeries: PostseasonSeries[],
  playoffGames: GameSummary[]
): PostseasonSeries[] {
  const _1v8 = firstRoundSeries.find(s => s.seedHigh === 1) || null;
  const _4v5 = firstRoundSeries.find(s => s.seedHigh === 4) || null;
  const _2v7 = firstRoundSeries.find(s => s.seedHigh === 2) || null;
  const _3v6 = firstRoundSeries.find(s => s.seedHigh === 3) || null;

  return [
    extractPlayedSeries(conference, "semifinals", 1, 4, _1v8, _4v5, playoffGames),
    extractPlayedSeries(conference, "semifinals", 2, 3, _2v7, _3v6, playoffGames)
  ];
}

function buildConferenceFinalsSeries(
  conference: Conference,
  semifinalsSeries: PostseasonSeries[],
  playoffGames: GameSummary[]
): PostseasonSeries[] {
  const semi1 = semifinalsSeries[0] || null;
  const semi2 = semifinalsSeries[1] || null;
  
  return [
    extractPlayedSeries(conference, "conference-finals", 1, 2, semi1, semi2, playoffGames)
  ];
}

function filterConferenceGames(games: GameSummary[], rows: StandingsRow[]) {
  const teamIds = new Set(rows.map((row) => row.teamId));

  return sortGames(
    games.filter((game) => teamIds.has(game.homeTeam.teamId) && teamIds.has(game.awayTeam.teamId))
  );
}

function buildConferenceSnapshot(
  conference: Conference,
  rows: StandingsRow[],
  playInGames: GameSummary[],
  playoffGames: GameSummary[]
): PostseasonConferenceSnapshot {
  const sortedRows = rows.slice().sort((left, right) => left.seed - right.seed);
  const teamsBySeed = buildTeamsBySeed(sortedRows);
  const conferencePlayInGames = filterConferenceGames(playInGames, sortedRows);
  const conferencePlayoffGames = filterConferenceGames(playoffGames, sortedRows);
  
  const playInSeries = buildPlayInSeries(conference, teamsBySeed, conferencePlayInGames);
  const firstRoundSeries = buildFirstRoundSeries(conference, sortedRows, teamsBySeed, conferencePlayoffGames);
  const semifinalsSeries = buildSemifinalsSeries(conference, firstRoundSeries, conferencePlayoffGames);
  const conferenceFinalsSeries = buildConferenceFinalsSeries(conference, semifinalsSeries, conferencePlayoffGames);

  return {
    conference,
    directSeeds: sortedRows.filter((row) => row.seed <= 6),
    playInSeeds: sortedRows.filter((row) => row.seed >= 7 && row.seed <= 10),
    outsidePicture: sortedRows.filter((row) => row.seed > 10),
    playInSeries,
    firstRoundSeries,
    semifinalsSeries,
    conferenceFinalsSeries
  };
}

export function createPlayoffsService(deps: ServiceDeps) {
  return {
    async getPlayoffs(): Promise<ApiEnvelope<PlayoffsResponse>> {
      const nowIso = new Date().toISOString();
      const season = getCurrentSeason();
      const endYear = seasonEndYear(season);
      // Before the play-in there are no postseason games to load: asking
      // for the Apr-Jul calendar anyway cost ~10s (CDN snapshot timeout)
      // on every request. Compose the picture from standings only.
      const phase = getSeasonPhase();
      const postseasonActive = phase === "play-in" || phase === "playoffs";
      const emptyState = { value: [], updatedAt: nowIso, stale: false };
      const [standingsResult, calendarResult, todayResult] = await Promise.allSettled([
        loadStandings(deps),
        postseasonActive
          ? loadCalendarRange(deps, `${endYear}-04-14`, `${endYear}-07-31`)
          : Promise.resolve(emptyState),
        postseasonActive ? loadTodayGames(deps) : Promise.resolve(emptyState)
      ]);

      const standingsState =
        standingsResult.status === "fulfilled"
          ? standingsResult.value
          : {
              value: [],
              updatedAt: nowIso,
              stale: true
            };
      const calendarState =
        calendarResult.status === "fulfilled"
          ? calendarResult.value
          : {
              value: [],
              updatedAt: nowIso,
              stale: true
            };
      const todayState =
        todayResult.status === "fulfilled"
          ? todayResult.value
          : {
              value: [],
              updatedAt: nowIso,
              stale: true
            };

      const postseasonGames = mergeLivePostseasonGames(
        calendarState.value.filter((game) => game.phase === "play-in" || game.phase === "playoffs"),
        todayState.value
      );
      const playInGames = postseasonGames.filter((game) => game.phase === "play-in");
      const playoffGames = postseasonGames.filter((game) => game.phase === "playoffs");
      const split = splitByConference(standingsState.value);
      const east = buildConferenceSnapshot("East", split.east, playInGames, playoffGames);
      const west = buildConferenceSnapshot("West", split.west, playInGames, playoffGames);
      const confirmedFirstRoundSeries = [...east.firstRoundSeries, ...west.firstRoundSeries].filter(
        (series) => series.status === "confirmed"
      ).length;

      return toEnvelope(
        {
          season,
          overview: {
            directQualifiedTeams: east.directSeeds.length + west.directSeeds.length,
            playInTeams: east.playInSeeds.length + west.playInSeeds.length,
            confirmedFirstRoundSeries,
            playInGamesScheduled: playInGames.length,
            playoffGamesScheduled: playoffGames.length
          },
          keyDates: buildKeyDates(season),
          finalsDates: buildFinalsDates(season),
          formatNotes: FORMAT_NOTES,
          east,
          west,
          playInGames,
          playoffGames
        },
        getLatestUpdatedAt([standingsState.updatedAt, calendarState.updatedAt, todayState.updatedAt]),
        standingsState.stale ||
          calendarState.stale ||
          todayState.stale ||
          standingsResult.status === "rejected" ||
          calendarResult.status === "rejected" ||
          todayResult.status === "rejected",
        [
          "https://stats.nba.com/stats/leaguestandings",
          "https://stats.nba.com/stats/playoffpicture",
          "https://cdn.nba.com/static/json/staticData/scheduleLeagueV2_1.json",
          "https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json",
          "https://www.nba.com/playoffs/2026",
          "https://www.nba.com/news/2026-nba-playoffs-schedule",
          "https://www.nba.com/key-dates"
        ]
      );
    }
  };
}
