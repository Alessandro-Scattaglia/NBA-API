export interface PlayerAverageLine {
  gamesPlayed: number | null;
  minutes: number | null;
  points: number | null;
  rebounds: number | null;
  assists: number | null;
  steals: number | null;
  blocks: number | null;
  threesMade: number | null;
  fgPct: number | null;
  threePct: number | null;
  ftPct: number | null;
}

export interface TeamReference {
  teamId: number;
  name: string;
  code: string;
  logo: string;
}

export interface PlayerSummary {
  playerId: number;
  statisticsStale?: boolean;
  leaderStatsFallbackAt?: string;
  firstName: string;
  lastName: string;
  fullName: string;
  headshot: string;
  team: TeamReference | null;
  jersey: string | null;
  position: string | null;
  height: string | null;
  weight: string | null;
  averages: PlayerAverageLine | null;
}

export interface PlayerRecentGame {
  homeScore?: number;
  awayScore?: number;
  gameId: string;
  gameDate: string;
  matchup: string;
  homeTeam: TeamReference | null;
  awayTeam: TeamReference | null;
  result: string;
  minutes: number;
  points: number;
  rebounds: number;
  assists: number;
  steals: number;
  blocks: number;
}

export interface PlayerDetail extends PlayerSummary {
  birthDate: string | null;
  age: number | null;
  country: string | null;
  school: string | null;
  experience: string | null;
  draft: string | null;
  recentGames: PlayerRecentGame[];
}
