import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCurrentSeason,
  getHomeSpotlightMode,
  getSeasonBounds,
  getSeasonPhase,
  inferSeasonFromDate,
  isDateInsideSeason,
  playoffPictureSeasonId,
  resolveSeason,
  seasonEndDate,
  seasonEndYear,
  seasonStartDate,
  seasonStartYear,
  validateSeason
} from "./season.js";
import { clampToSeason, enumerateDates, MAX_CALENDAR_RANGE_DAYS } from "../utils/date.js";
import { buildFinalsDates, buildKeyDates } from "../modules/playoffs/service.js";

describe("season detection", () => {
  it("validates a season in the expected format", () => {
    expect(validateSeason("2026-27")).toBe("2026-27");
    expect(() => validateSeason("2026")).toThrow();
  });

  it("detects a season from a date using the NBA calendar", () => {
    expect(resolveSeason(new Date("2026-09-15T00:00:00Z"))).toBe("2025-26");
    expect(resolveSeason(new Date("2026-10-01T00:00:00Z"))).toBe("2026-27");
    expect(resolveSeason(new Date("2026-11-15T00:00:00Z"))).toBe("2026-27");
    expect(resolveSeason(new Date("2027-06-15T00:00:00Z"))).toBe("2026-27");
    expect(resolveSeason(new Date("2027-07-31T00:00:00Z"))).toBe("2026-27");
    expect(resolveSeason(new Date("2026-09-30T23:59:59Z"))).toBe("2025-26");
  });

  it("reports the season phase from the date", () => {
    expect(getSeasonPhase(new Date("2026-10-02T00:00:00Z"))).toBe("regular-season");
    expect(getSeasonPhase(new Date("2026-12-23T00:00:00Z"))).toBe("regular-season");
    expect(getSeasonPhase(new Date("2026-11-15T00:00:00Z"))).toBe("nba-cup");
    expect(getSeasonPhase(new Date("2026-08-15T00:00:00Z"))).toBe("offseason");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("derives season values from the explicit season, never from module-load date", () => {
    expect(seasonStartYear("2026-27")).toBe(2026);
    expect(seasonEndYear("2026-27")).toBe(2027);
    expect(seasonStartDate("2026-27")).toBe("2026-10-01");
    expect(seasonEndDate("2026-27")).toBe("2027-07-31");
    expect(playoffPictureSeasonId("2026-27")).toBe("22026");
    expect(getSeasonBounds("2026-27").start.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(getSeasonBounds("2026-27").end.toISOString()).toBe("2027-07-31T00:00:00.000Z");
    expect(isDateInsideSeason(new Date("2026-12-16T00:00:00Z"), "2026-27")).toBe(true);
    expect(isDateInsideSeason(new Date("1970-01-01T00:00:00Z"), "2026-27")).toBe(false);
    expect(getHomeSpotlightMode(new Date("2026-12-16T00:00:00Z"))).toBe("standings");
    expect(getHomeSpotlightMode(new Date("2027-04-20T00:00:00Z"))).toBe("playoffs");
  });

  it("builds playoff key dates in the season end year, not 2070", () => {
    const keyDates = buildKeyDates("2026-27");
    expect(keyDates.map((entry) => entry.startDate)).toEqual([
      "2027-04-12",
      "2027-04-14",
      "2027-04-18",
      "2027-06-03"
    ]);
    expect(buildFinalsDates("2026-27")[0]).toMatchObject({
      label: "Finals 2027 - Gara 1",
      startDate: "2027-06-03"
    });
  });

  it("warns and fails loudly on the Workers epoch date instead of producing 1969-70", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(inferSeasonFromDate(new Date(0))).toBe("1969-70");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Implausible season"));

    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    expect(() => getCurrentSeason()).toThrow(/Implausible current season/);
  });

  it("clamps an absurd epoch-to-2070 calendar range to the current season", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(clampToSeason("1969-10-01", "2070-07-31")).toEqual({
      from: "2026-10-01",
      to: "2027-07-31"
    });
    expect(enumerateDates("1969-10-01", "2070-07-31").length).toBeLessThanOrEqual(MAX_CALENDAR_RANGE_DAYS);
    expect(clampToSeason("2026-10-01", "2027-07-31")).toEqual({
      from: "2026-10-01",
      to: "2027-07-31"
    });
  });
});
