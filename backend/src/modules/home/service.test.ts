import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryCache } from "../../cache/memoryCache.js";
import { createHomeService } from "./service.js";
import * as datasets from "../shared/datasets.js";
import { createNbaApiClient } from "../../nba-client/client.js";

describe("home response deadline", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("preserves the week during an outage and renews an identical week after recovery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    const entries = new Map<string, string>();
    const kv = {
      async get<T>(key: string) { return JSON.parse(entries.get(key) ?? "null") as T; },
      async put(key: string, value: string) { entries.set(key, value); }
    };
    const client = createNbaApiClient();
    const game = { id: "123", date: "2026-12-22T19:00:00Z", competitions: [{
      status: { type: { state: "pre" } },
      competitors: [{ homeAway: "home", team: { abbreviation: "LAC" } },
        { homeAway: "away", team: { abbreviation: "DEN" } }]
    }] };
    const provider = vi.spyOn(client, "getGamesSchedule").mockResolvedValue({ data: [game] });
    const fresh = () => Promise.resolve({ value: [], stale: false, updatedAt: new Date().toISOString() });
    vi.spyOn(datasets, "loadStandings").mockImplementation(fresh);
    vi.spyOn(datasets, "loadPlayerCatalog").mockImplementation(async () => ({
      ...await fresh(), stale: true, leaders: { stale: false, updatedAt: new Date().toISOString() }
    }));
    const read = () => createHomeService({ client, cache: new MemoryCache(kv, true) }).getHome();
    const first = await read();
    expect(first.data.todayGames).toHaveLength(1);
    vi.advanceTimersByTime(1_801_000);
    provider.mockRejectedValueOnce(new Error("timeout"));
    const fallback = await read();
    expect(fallback.data.todayGames).toEqual(first.data.todayGames);
    expect(fallback.meta.sections?.games).toEqual({ stale: true, updatedAt: first.meta.updatedAt });
    const recovered = await read();
    expect(recovered.meta).toMatchObject({ stale: false, dataStatus: "updated", updatedAt: new Date().toISOString() });
    expect((await read()).meta).toEqual(recovered.meta);
    expect(provider).toHaveBeenCalledTimes(3);
  });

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
