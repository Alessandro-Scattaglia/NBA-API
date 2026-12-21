import { afterEach, describe, expect, it, vi } from "vitest";
import { createHomeService } from "./service.js";
import * as datasets from "../shared/datasets.js";
import { createNbaApiClient } from "../../nba-client/client.js";

describe("home response deadline", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("rejects a cold outage without manufacturing an update timestamp", async () => {
    vi.spyOn(datasets, "loadStandings").mockRejectedValue(new Error("down"));
    vi.spyOn(datasets, "loadCalendarRange").mockRejectedValue(new Error("down"));
    vi.spyOn(datasets, "loadPlayerCatalog").mockRejectedValue(new Error("down"));
    await expect(createHomeService({ client: createNbaApiClient() }).getHome()).rejects.toThrow("No home dataset");
  });

  it("returns available data within two seconds when player and standings providers stall", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    vi.spyOn(datasets, "loadCalendarRange").mockResolvedValue({
      value: [], partial: false, updatedAt: "2026-11-30T12:00:00Z", stale: false
    });
    let failStandings!: (error: Error) => void;
    let failPlayers!: (error: Error) => void;
    vi.spyOn(datasets, "loadStandings").mockImplementation(() => new Promise((_resolve, reject) => { failStandings = reject; }));
    vi.spyOn(datasets, "loadPlayerCatalog").mockImplementation(() => new Promise((_resolve, reject) => { failPlayers = reject; }));
    const request = createHomeService({ client: createNbaApiClient() }).getHome();
    const finished = vi.fn();
    void request.then(finished);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const response = await request;

    expect(response.meta.stale).toBe(true);
    expect(response.data.todayGames).toEqual([]);
    expect(datasets.loadCalendarRange).toHaveBeenCalledTimes(1);
    expect(datasets.loadCalendarRange).toHaveBeenCalledWith(expect.anything(), "2026-11-30", "2026-12-07");
    failStandings(new Error("Provider unavailable"));
    failPlayers(new Error("Provider unavailable"));
  });
});
