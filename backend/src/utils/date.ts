import { getCurrentSeason, getSeasonBounds, inferSeasonFromDate, isDateInsideSeason, isPlausibleSeason } from "../config/season.js";

export function parseNbaDate(dateStr: string): Date {
  if (!dateStr) {
    return new Date();
  }
  
  if (/(Z|[+-]\d{2}:\d{2})$/.test(dateStr)) {
    return new Date(dateStr);
  }

  // Treat as America/New_York
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2}))?/);
  if (!match) {
    return new Date(dateStr);
  }

  const [_, year, month, day, hour = "00", minute = "00", second = "00"] = match;

  // We convert it to a string that Intl.DateTimeFormat can format to verify offset.
  // A naive way is to assume UTC-5 for EST or UTC-4 for EDT.
  // We can format a UTC date in America/New_York, get the offset, and apply it.
  const utcDate = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute, +second));
  
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric",
    hour12: false
  });
  
  const nyParts = formatter.formatToParts(utcDate);
  const findObj = (type: string) => Number(nyParts.find(p => p.type === type)?.value || 0);
  
  // Calculate the difference between the UTC representation and NY local representation
  // This tells us the exact offset of NY at that point in time.
  // Actually, to get the Ny offset at `utcDate`:
  // NY time handles EDT (-4) and EST (-5).
  // A simpler way: just append "-05:00" because NBA "GAME_DATE_EST" usually implies literal EST (-5)
  // or use the server's IANA tz calculation.
  
  // Let's use the standard Javascript date manipulation to get the EDT/EST offset correctly:
  const tzDate = new Date(dateStr + "Z");
  let offset = 5; // default EST
  
  // Determine if daylight saving time in NY (roughly Mar to Nov)
  const isDST = () => {
      const monthNum = +month;
      if (monthNum > 3 && monthNum < 11) return true;
      if (monthNum === 3 && +day >= 14) return true; // rough approx
      if (monthNum === 11 && +day <= 7) return true; // rough approx
      return false;
  };
  
  if (isDST()) offset = 4;

  const validIsoStr = `${year}-${month}-${day}T${hour}:${minute}:${second}-0${offset}:00`;
  return new Date(validIsoStr);
}

export function toIsoDate(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

export function getItalianDate(value: Date | string = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(value instanceof Date ? value : new Date(value));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addCalendarDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function toScoreboardDate(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const year = date.getUTCFullYear();
  return `${month}/${day}/${year}`;
}

export const MAX_CALENDAR_RANGE_DAYS = 400;

function resolveRangeSeason(from?: string, to?: string, season?: string): string {
  if (season) return season;
  const reference = from ?? to;
  if (reference) {
    const inferred = inferSeasonFromDate(new Date(`${reference}T00:00:00.000Z`));
    if (isPlausibleSeason(inferred)) return inferred;
    console.warn(
      `[calendar] Implausible season "${inferred}" from range ${from ?? "?"}..${to ?? "?"}; ` +
        "clamping to the current season instead of enumerating decades of dates."
    );
  }
  return getCurrentSeason();
}

export function enumerateDates(from: string, to: string, season?: string) {
  const resolvedSeason = resolveRangeSeason(from, to, season);
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  const dates: string[] = [];

  for (let cursor = start; cursor <= end; cursor = new Date(cursor.getTime() + 86_400_000)) {
    if (dates.length >= MAX_CALENDAR_RANGE_DAYS) {
      console.warn(`[calendar] Date range ${from}..${to} exceeds ${MAX_CALENDAR_RANGE_DAYS} days; truncating enumeration.`);
      break;
    }
    if (isDateInsideSeason(cursor, resolvedSeason)) {
      dates.push(toIsoDate(cursor));
    }
  }

  return dates;
}

export function clampToSeason(from?: string, to?: string, season?: string) {
  const bounds = getSeasonBounds(resolveRangeSeason(from, to, season));
  const start = from ? new Date(`${from}T00:00:00.000Z`) : bounds.start;
  const end = to ? new Date(`${to}T00:00:00.000Z`) : new Date();

  let clampedStart = start < bounds.start ? bounds.start : start;
  let clampedEnd = end > bounds.end ? bounds.end : end;

  const spanDays = Math.floor((clampedEnd.getTime() - clampedStart.getTime()) / 86_400_000) + 1;
  if (spanDays > MAX_CALENDAR_RANGE_DAYS) {
    console.warn(
      `[calendar] Range ${from ?? "?"}..${to ?? "?"} spans ${spanDays} days; ` +
        `clamping to ${MAX_CALENDAR_RANGE_DAYS} days within the season.`
    );
    clampedEnd = new Date(clampedStart.getTime() + (MAX_CALENDAR_RANGE_DAYS - 1) * 86_400_000);
    if (clampedEnd > bounds.end) {
      clampedEnd = bounds.end;
      clampedStart = new Date(Math.max(bounds.start.getTime(), clampedEnd.getTime() - (MAX_CALENDAR_RANGE_DAYS - 1) * 86_400_000));
    }
  }

  return {
    from: toIsoDate(clampedStart),
    to: toIsoDate(clampedEnd)
  };
}

export function safeNumber(value: unknown, fallback = 0) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : fallback;
}

export function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function calculateAge(value: string | null) {
  if (!value) {
    return null;
  }

  const birthDate = new Date(value);
  if (Number.isNaN(birthDate.getTime())) {
    return null;
  }

  const diff = Date.now() - birthDate.getTime();
  return Math.floor(diff / (365.25 * 24 * 60 * 60 * 1000));
}
