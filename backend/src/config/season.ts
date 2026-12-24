export type SeasonPhase = "preseason" | "regular-season" | "nba-cup" | "play-in" | "playoffs" | "offseason";

const seasonPattern = /^(\d{4})-(\d{2})$/;

export function validateSeason(value: string | undefined): string {
  const input = value?.trim();

  if (!input) {
    throw new Error("Season is required and must use the format YYYY-YY.");
  }

  const match = input.match(seasonPattern);

  if (!match) {
    throw new Error(`Season "${input}" is invalid. Expected format YYYY-YY such as 2026-27.`);
  }

  const startYear = Number(match[1]);
  const endYear = Number(match[2]);
  const expectedEnd = (startYear + 1) % 100;

  if (endYear !== expectedEnd) {
    throw new Error(`Season "${input}" is invalid. Expected the second part to match ${startYear + 1}.`);
  }

  return `${startYear}-${String(startYear + 1).slice(-2).padStart(2, "0")}`;
}

export const MIN_PLAUSIBLE_SEASON_START_YEAR = 2020;

export function isPlausibleSeason(season: string): boolean {
  return seasonStartYear(season) >= MIN_PLAUSIBLE_SEASON_START_YEAR;
}

export function inferSeasonFromDate(date = new Date()): string {
  const currentDate = new Date(date);
  const year = currentDate.getUTCFullYear();
  const month = currentDate.getUTCMonth() + 1;
  const startYear = month >= 10 ? year : year - 1;
  const season = `${startYear}-${String(startYear + 1).slice(-2).padStart(2, "0")}`;

  if (!isPlausibleSeason(season)) {
    // In Cloudflare Workers `new Date()` in global scope is the epoch
    // (1970-01-01). Deriving a season from it silently produced "1969-70"
    // and poisoned every module-load constant derived from it.
    console.warn(
      `[season] Implausible season "${season}" inferred from date ${currentDate.toISOString()}; ` +
        "this usually means the date was read in Workers global scope (epoch). " +
        "Read the current season inside a request/scheduled handler instead."
    );
  }

  return season;
}

export function resolveSeason(date = new Date(), override?: string): string {
  if (override && override.trim()) {
    return validateSeason(override);
  }

  return inferSeasonFromDate(date);
}

export function getSeasonPhase(date = new Date(), season = resolveSeason(date)): SeasonPhase {
  const currentDate = new Date(date);
  const startYear = seasonStartYear(season);
  const preseasonStart = new Date(Date.UTC(startYear, 8, 1));
  const regularSeasonStart = new Date(Date.UTC(startYear, 9, 1));
  const nbaCupStart = new Date(Date.UTC(startYear, 10, 1));
  const nbaCupEnd = new Date(Date.UTC(startYear, 11, 20));
  const playInStart = new Date(Date.UTC(startYear + 1, 3, 10));
  const playoffsStart = new Date(Date.UTC(startYear + 1, 3, 15));
  const offseasonStart = new Date(Date.UTC(startYear + 1, 6, 1));

  if (currentDate >= preseasonStart && currentDate < regularSeasonStart) {
    return "preseason";
  }

  if (currentDate >= regularSeasonStart && currentDate < nbaCupStart) {
    return "regular-season";
  }

  if (currentDate >= nbaCupStart && currentDate < nbaCupEnd) {
    return "nba-cup";
  }
  if (currentDate >= nbaCupEnd && currentDate < playInStart) {
    return "regular-season";
  }

  if (currentDate >= playInStart && currentDate < playoffsStart) {
    return "play-in";
  }

  if (currentDate >= playoffsStart && currentDate < offseasonStart) {
    return "playoffs";
  }

  return "offseason";
}

export function getCurrentSeason(): string {
  const season = resolveSeason(new Date());
  if (!isPlausibleSeason(season)) {
    throw new Error(
      `Implausible current season "${season}": the system date looks like the epoch. ` +
        "In Cloudflare Workers the current season must be read inside a request or scheduled handler, never in global scope."
    );
  }
  return season;
}

// Pure helpers: the season is always an explicit input, never derived from
// `new Date()` at module load (Workers global scope date is the epoch).
export function seasonStartYear(season: string): number {
  return Number(validateSeason(season).slice(0, 4));
}

export function seasonEndYear(season: string): number {
  return seasonStartYear(season) + 1;
}

export function playoffPictureSeasonId(season: string): string {
  return `2${seasonStartYear(season)}`;
}

export const REGULAR_SEASON_LABEL = "Regular Season";

export function seasonStartDate(season: string): string {
  return `${seasonStartYear(season)}-10-01`;
}

export function seasonEndDate(season: string): string {
  return `${seasonEndYear(season)}-07-31`;
}

export const TTL = {
  live: 30_000,
  standings: 60 * 60_000,
  stats: 60 * 60_000,
  profile: 30 * 60_000,
  calendar: 30 * 60_000
} as const;

export function getSeasonBounds(season: string) {
  return {
    start: new Date(Date.UTC(seasonStartYear(season), 9, 1)),
    end: new Date(Date.UTC(seasonEndYear(season), 6, 31))
  };
}

export function isDateInsideSeason(date: Date, season: string) {
  const { start, end } = getSeasonBounds(season);
  return date >= start && date <= end;
}

export function getHomeSpotlightMode(date = new Date()) {
  const playInStart = new Date(Date.UTC(seasonEndYear(inferSeasonFromDate(date)), 3, 14));
  return date >= playInStart ? "playoffs" : "standings";
}
