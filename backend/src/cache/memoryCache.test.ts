import { describe, expect, it, vi } from "vitest";
import { MemoryCache } from "./memoryCache.js";

describe("MemoryCache with KV", () => {
  it("deduplicates cold loads and propagates their failure to every caller", async () => {
    const cache = new MemoryCache();
    let rejectLoad!: (error: Error) => void;
    const loader = vi.fn(() => new Promise<string[]>((_resolve, reject) => { rejectLoad = reject; }));
    const first = cache.getOrLoad("cold", 60_000, loader);
    const second = cache.getOrLoad("cold", 60_000, loader);
    const results = Promise.allSettled([first, second]);
    await Promise.resolve();
    await Promise.resolve();

    expect(loader).toHaveBeenCalledTimes(1);
    rejectLoad(new Error("Provider failed"));
    expect((await results).every((result) => result.status === "rejected")).toBe(true);
    expect((await cache.getOrLoad("cold", 60_000, async () => ["recovered"])).value).toEqual(["recovered"]);
  });

  it("keeps background work awaitable while returning stale data immediately", async () => {
    const cache = new MemoryCache();
    await cache.set("stale", ["previous"], 0);
    let completeRefresh!: (value: string[]) => void;
    const state = await cache.getOrLoad("stale", 60_000, () => new Promise<string[]>((resolve) => { completeRefresh = resolve; }));
    expect(state.value).toEqual(["previous"]);
    expect(state.stale).toBe(true);

    const done = vi.fn();
    const background = cache.waitForRefreshes().then(done);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    completeRefresh(["updated"]);
    await background;
    expect((await cache.getCached("stale"))?.value).toEqual(["updated"]);
  });

  it("does not write from HTTP cache instances", async () => {
    let writes = 0;
    const kv = { async get() { return null; }, async put() { writes += 1; } };
    await new MemoryCache(kv).getOrLoad("read-only", 60_000, async () => ["fresh"]);
    expect(writes).toBe(0);
  });

  it("writes only when KV persistence is explicitly enabled", async () => {
    let writes = 0;
    const kv = { async get() { return null; }, async put() { writes += 1; } };
    await new MemoryCache(kv, true).getOrLoad("persisted", 60_000, async () => ["fresh"]);
    expect(writes).toBe(1);
  });

  it("continues returning provider data when KV GET and PUT fail", async () => {
    const kv = { async get() { throw new Error("429"); }, async put() { throw new Error("429"); } };
    const state = await new MemoryCache(kv, true).getOrLoad("provider", 60_000, async () => ["fresh"]);
    expect(state.value).toEqual(["fresh"]);
    expect(state.stale).toBe(false);
  });

  it("writes L2 and serves the L2 snapshot in a new instance", async () => {
    const values = new Map<string, string>();
    let retentionTtl = 0;
    const kv = {
      async get<T>(key: string) {
        return values.has(key) ? JSON.parse(values.get(key) as string) as T : null;
      },
      async put(key: string, value: string) {
        values.set(key, value);
        retentionTtl = 123;
      }
    };

    await new MemoryCache(kv, true).getOrLoad("calendar", 60_000, async () => ["game"]);
    const state = await new MemoryCache(kv).getOrLoad("calendar", 60_000, async () => {
      throw new Error("network must not be used");
    });

    expect(state.value).toEqual(["game"]);
    expect(state.stale).toBe(false);
    expect(retentionTtl).toBe(123);
  });

  it("preserves Map values across KV cache instances", async () => {
    const values = new Map<string, string>();
    const kv = {
      async get<T>(key: string) {
        return values.has(key) ? JSON.parse(values.get(key) as string) as T : null;
      },
      async put(key: string, value: string) {
        values.set(key, value);
      }
    };
    const expected = new Map([[1610612755, { pointsPerGame: 118.4 }]]);

    await new MemoryCache(kv, true).getOrLoad("team-stats", 60_000, async () => expected);
    const state = await new MemoryCache(kv).getOrLoad<Map<number, { pointsPerGame: number }>>(
      "team-stats",
      60_000,
      async () => {
        throw new Error("network must not be used");
      }
    );

    expect(state.value).toBeInstanceOf(Map);
    expect(state.value.get(1610612755)?.pointsPerGame).toBe(118.4);
  });

  it("reloads a legacy invalid object instead of returning it as a Map", async () => {
    const kv = {
      async get<T>() {
        return {
          value: {},
          updatedAt: new Date().toISOString(),
          freshUntil: Date.now() + 60_000
        } as T;
      },
      async put() {}
    };
    const loader = vi.fn(async () => new Map([[1610612755, { pointsPerGame: 118.4 }]]));

    const state = await new MemoryCache(kv).getOrLoad(
      "team-stats",
      60_000,
      loader,
      true,
      (stats) => stats instanceof Map && stats.size > 0
    );

    expect(loader).toHaveBeenCalledOnce();
    expect(state.value).toBeInstanceOf(Map);
  });

  it("uses a retention TTL independent from the freshness TTL", async () => {
    let options: { expirationTtl?: number } | undefined;
    const kv = {
      async get() {
        return null;
      },
      async put(_key: string, _value: string, putOptions?: { expirationTtl?: number }) {
        options = putOptions;
      }
    };

    await new MemoryCache(kv, true).getOrLoad("live", 1_000, async () => ["game"], true, undefined, 86_400_000);

    expect(options?.expirationTtl).toBe(86_400);
  });

  it("keeps a valid snapshot when a refresh returns an empty value", async () => {
    const cache = new MemoryCache();
    await cache.getOrLoad("games", 0, async () => ["valid"], true, (value) => value.length > 0);
    const state = await cache.getOrLoad("games", 0, async () => [], true, (value) => value.length > 0);

    expect(state.value).toEqual(["valid"]);
    expect(state.stale).toBe(true);
  });
  it("writes only keys matching the KV put filter (HTTP profiles)", async () => {
    const written: string[] = [];
    const kv = {
      async get() { return null; },
      async put(key: string) { written.push(key); }
    };
    const cache = new MemoryCache(kv, {
      allowKvPut: true,
      kvPutKeyFilter: (key) => key.startsWith("team-detail:")
    });
    await cache.getOrLoad("team-detail:v5:2026-27:1", 60_000, async () => ({ ok: true }));
    await cache.getOrLoad("standings-dataset:v6", 60_000, async () => ["row"]);
    expect(written).toEqual(["team-detail:v5:2026-27:1"]);
  });

  it("serves a persisted profile from KV in a new instance without the loader", async () => {
    const values = new Map<string, string>();
    const kv = {
      async get<T>(key: string) { return values.has(key) ? JSON.parse(values.get(key) as string) as T : null; },
      async put(key: string, value: string) { values.set(key, value); }
    };
    await new MemoryCache(kv, { allowKvPut: true }).getOrLoad(
      "player-detail:v4:2026-27:1", 60_000, async () => ({ name: "Cached" })
    );
    const loader = vi.fn(async () => ({ name: "Provider" }));
    const state = await new MemoryCache(kv).getOrLoad("player-detail:v4:2026-27:1", 60_000, loader);
    expect(state.value).toEqual({ name: "Cached" });
    expect(loader).not.toHaveBeenCalled();
  });

  it("evicts least recently used entries beyond the cap", async () => {
    const cache = new MemoryCache(undefined, { maxEntries: 2 });
    await cache.set("a", [1], 60_000);
    await cache.set("b", [2], 60_000);
    await cache.getCached("a");
    await cache.set("c", [3], 60_000);
    expect(await cache.getCached("b")).toBeNull();
    expect((await cache.getCached("a"))?.value).toEqual([1]);
    expect((await cache.getCached("c"))?.value).toEqual([3]);
  });

  it("does not serve entries past their retention expiry", async () => {
    const cache = new MemoryCache();
    await cache.set("old", ["stale"], 0, new Date(Date.now() - 10_000).toISOString(), false, -1_000);
    const state = await cache.getOrLoad("old", 60_000, async () => ["fresh"], true, undefined, 1_000);
    expect(state.value).toEqual(["fresh"]);
  });

});

describe("getOrLoadFresh", () => {
  it("waits for refresh instead of serving stale first", async () => {
    const cache = new MemoryCache();
    await cache.set("k", ["old"], 0);
    const state = await cache.getOrLoadFresh("k", 60_000, async () => ["new"], () => true, 1_000);
    expect(state.value).toEqual(["new"]);
    expect(state.stale).toBe(false);
  });
  it("falls back to stale on refresh failure", async () => {
    const cache = new MemoryCache();
    await cache.set("k", ["old"], 0);
    const state = await cache.getOrLoadFresh("k", 60_000, async () => { throw new Error("down"); }, () => true, 1_000);
    expect(state.value).toEqual(["old"]);
    expect(state.stale).toBe(true);
  });
});
