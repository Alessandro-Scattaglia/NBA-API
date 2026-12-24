import type { KVNamespace } from "./kv.js";

export interface CacheState<T> {
  value: T;
  updatedAt: string;
  stale: boolean;
}

function isUsableValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Map) return value.size > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

interface CacheEntry<T> {
  value: T;
  freshUntil?: number;
  expiresAt?: number;
  updatedAt: string;
}

const SERIALIZED_MAP_TYPE = "__nba_cache_map__";

function serializeMaps(_key: string, value: unknown) {
  if (value instanceof Map) {
    return {
      [SERIALIZED_MAP_TYPE]: Array.from(value.entries())
    };
  }

  return value;
}

function reviveMaps(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reviveMaps);
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const record = value as Record<string, unknown>;
  const serializedMap = record[SERIALIZED_MAP_TYPE];
  if (Array.isArray(serializedMap)) {
    return new Map(serializedMap.map((entry) => {
      if (!Array.isArray(entry) || entry.length !== 2) {
        throw new Error("Invalid serialized Map cache entry.");
      }
      return [reviveMaps(entry[0]), reviveMaps(entry[1])] as const;
    }));
  }

  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, reviveMaps(entry)])
  );
}

const DEFAULT_RETENTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface MemoryCacheOptions {
  allowKvPut?: boolean;
  reportDatasetWriteFailures?: boolean;
  /** Restrict KV writes to matching keys (e.g. profiles only from HTTP). */
  kvPutKeyFilter?: (key: string) => boolean;
  /** LRU cap for the in-memory store. */
  maxEntries?: number;
}

export class MemoryCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly refreshInFlight = new Map<string, Promise<CacheEntry<unknown>>>();
  private readonly allowKvPut: boolean;
  private readonly reportDatasetWriteFailures: boolean;
  private readonly kvPutKeyFilter?: (key: string) => boolean;
  private readonly maxEntries: number;

  constructor(private readonly kv?: KVNamespace, options: boolean | MemoryCacheOptions = false) {
    const normalized = typeof options === "boolean" ? { allowKvPut: options } : options;
    this.allowKvPut = normalized.allowKvPut ?? false;
    this.reportDatasetWriteFailures = normalized.reportDatasetWriteFailures ?? false;
    this.kvPutKeyFilter = normalized.kvPutKeyFilter;
    this.maxEntries = normalized.maxEntries ?? 500;
  }

  private touch(key: string, entry: CacheEntry<unknown>) {
    this.store.delete(key);
    this.store.set(key, entry);
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value as string;
      this.store.delete(oldest);
      this.signatures.delete(oldest);
    }
  }

  private isExpired(entry: CacheEntry<unknown>) {
    const expiresAt = entry.expiresAt
      ?? (entry.updatedAt ? Date.parse(entry.updatedAt) + DEFAULT_RETENTION_TTL_MS : 0);
    return expiresAt <= Date.now();
  }

  private signatures = new Map<string, string>();

  private signature(value: unknown) {
    const normalize = (item: unknown): unknown => {
      if (item instanceof Map) return Array.from(item.entries()).sort(([a], [b]) => String(a).localeCompare(String(b))).map(([key, entry]) => [key, normalize(entry)]);
      if (Array.isArray(item)) return item.map(normalize);
      if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, normalize(entry)]));
      return item;
    };
    return JSON.stringify(normalize(value));
  }

  private isValidValue<T>(value: T, validate: (value: T) => boolean) {
    try {
      return validate(value);
    } catch {
      return false;
    }
  }

  private async shouldPersist(key: string, value: unknown, freshTtlMs: number) {
    if (!this.kv || !this.allowKvPut) return false;
    if (this.kvPutKeyFilter && !this.kvPutKeyFilter(key)) return false;
    const signature = this.signature(value);
    const memorySignature = this.signatures.get(key);
    // A successful standings revalidation must renew expired KV freshness
    // even when no team has played since the previous check.
    const renew = /^(players-catalog|player-detail|team-stats-dataset):/.test(key) ||
      (key.startsWith("home-games:") && freshTtlMs >= 600_000) ||
      key.startsWith("standings-dataset:") || (key.startsWith("espn-calendar:") && freshTtlMs >= 600_000);
    // KV free tier allows 1,000 writes/day and alerts at 50%. Renewing
    // unchanged datasets at every short TTL expiry across standings,
    // players, team-stats, home-games and calendar chunks burned
    // >500 writes/day. Cap unchanged renewals per key.
    // Renewal cap must not exceed the fresh TTL: a longer cap leaves
    // freshUntil expired in KV, so every read reports stale and
    // re-runs the loader. The longer TTLs are the write saving.
    const renewIntervalMs = freshTtlMs;
    if (!renew && memorySignature === signature) return false;
    try {
      const previous = reviveMaps(await this.kv?.get<CacheEntry<unknown>>(key, "json")) as CacheEntry<unknown> | null;
      if (previous && this.signature(previous.value) === signature &&
          (!renew || (previous.freshUntil ?? 0) > Date.now() ||
           Date.now() - Date.parse(previous.updatedAt) < renewIntervalMs)) {
        this.signatures.set(key, signature);
        return false;
      }
    } catch (error) {
      console.warn(`[cache] KV comparison failed for ${key}`, error instanceof Error ? error.message : error);
    }
    return true;
  }

  getStats() {
    return {
      entries: this.store.size,
      refreshInFlight: this.refreshInFlight.size,
      keys: Array.from(this.store.keys())
    };
  }

  async waitForRefreshes() {
    while (this.refreshInFlight.size > 0) {
      await Promise.allSettled(this.refreshInFlight.values());
    }
  }

  async set<T>(key: string, value: T, freshTtlMs: number, updatedAt = new Date().toISOString(), persist = false, retentionTtlMs = DEFAULT_RETENTION_TTL_MS) {
    const entry: CacheEntry<T> = {
      value,
      updatedAt,
      freshUntil: Date.now() + freshTtlMs,
      expiresAt: Date.now() + retentionTtlMs
    };
    this.touch(key, entry as CacheEntry<unknown>);
    if (persist && await this.shouldPersist(key, value, freshTtlMs)) {
      try {
        await this.kv!.put(key, JSON.stringify(entry, serializeMaps), { expirationTtl: Math.max(1, Math.ceil(retentionTtlMs / 1000)) });
        this.signatures.set(key, this.signature(value));
      } catch (error) {
        console.warn(`[cache] KV write failed for ${key}`);
        if (this.reportDatasetWriteFailures && /^(players-catalog|team-stats-dataset):/.test(key)) throw new Error("KV dataset write failed");
        if (key.startsWith("standings-dataset:")) throw new Error("KV standings write failed");
      }
    }
  }

  private async loadFreshValue<T>(
    key: string,
    freshTtlMs: number,
    loader: () => Promise<T>,
    validate: (value: T) => boolean,
    retentionTtlMs: number,
    persist = true
  ) {
    const value = await loader();
    if (!validate(value)) {
      throw new Error(`Invalid or empty cache value for ${key}`);
    }
    const entry: CacheEntry<T> = {
      value,
      freshUntil: Date.now() + freshTtlMs,
      expiresAt: Date.now() + retentionTtlMs,
      updatedAt: new Date().toISOString()
    };

    this.touch(key, entry as CacheEntry<unknown>);
    if (persist && await this.shouldPersist(key, value, freshTtlMs)) {
      try {
        await this.kv!.put(key, JSON.stringify(entry, serializeMaps), {
          expirationTtl: Math.max(1, Math.ceil(retentionTtlMs / 1000))
        });
        this.signatures.set(key, this.signature(value));
      } catch (error) {
        console.warn(`[cache] KV write failed for ${key}`);
        if (this.reportDatasetWriteFailures && /^(players-catalog|team-stats-dataset):/.test(key)) throw new Error("KV dataset write failed");
        if (key.startsWith("standings-dataset:")) throw new Error("KV standings write failed");
      }
    }
    return entry;
  }

  private async loadFromKv<T>(key: string) {
    if (!this.kv) return null;
    const entry = reviveMaps(await this.kv.get<CacheEntry<T>>(key, "json")) as CacheEntry<T> | null;
    if (!entry || !entry.updatedAt || entry.value === undefined) return null;
    if (this.isExpired(entry as CacheEntry<unknown>)) return null;
    this.touch(key, entry as CacheEntry<unknown>);
    return entry;
  }

  async getCached<T>(key: string, readKv = true): Promise<CacheState<T> | null> {
    let entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry && readKv) {
      try {
        entry = (await this.loadFromKv<T>(key)) ?? undefined;
      } catch (error) {
        console.warn(`[cache] KV read failed for ${key}`, error instanceof Error ? error.message : error);
        return null;
      }
    }
    if (!entry || this.isExpired(entry as CacheEntry<unknown>)) return null;
    this.touch(key, entry as CacheEntry<unknown>);
    return {
      value: entry.value,
      updatedAt: entry.updatedAt,
      stale: (entry.freshUntil ?? entry.expiresAt ?? 0) <= Date.now()
    };
  }

  private startRefresh<T>(
    key: string,
    freshTtlMs: number,
    loader: () => Promise<T>,
    validate: (value: T) => boolean,
    retentionTtlMs: number,
    persist = true
  ) {
    const running = this.refreshInFlight.get(key);

    if (running) {
      return running as Promise<CacheEntry<T>>;
    }

    const refreshPromise = this.loadFreshValue(key, freshTtlMs, loader, validate, retentionTtlMs, persist)
      .finally(() => {
        this.refreshInFlight.delete(key);
      });

    this.refreshInFlight.set(key, refreshPromise);
    return refreshPromise;
  }

  async getOrLoad<T>(
    key: string,
    freshTtlMs: number,
    loader: () => Promise<T>,
    allowStaleOnError = true,
    validate: (value: T) => boolean = isUsableValue,
    retentionTtlMs = DEFAULT_RETENTION_TTL_MS,
    persist = true
  ): Promise<CacheState<T>> {
    const now = Date.now();
    let cached = this.store.get(key) as CacheEntry<T> | undefined;

    if (!cached && persist) {
      try {
        cached = (await this.loadFromKv<T>(key)) ?? undefined;
      } catch (error) {
        console.warn(`[cache] KV read failed for ${key}`, error instanceof Error ? error.message : error);
        cached = undefined;
      }

    }

    if (cached && this.isExpired(cached as CacheEntry<unknown>)) {
      this.store.delete(key);
      cached = undefined;
    }

    if (cached && !this.isValidValue(cached.value, validate)) {
      this.store.delete(key);
      cached = undefined;
    }

    const freshUntil = cached?.freshUntil ?? cached?.expiresAt ?? 0;
    if (cached && freshUntil > now) {
      return {
        value: cached.value,
        updatedAt: cached.updatedAt,
        stale: false
      };
    }

    if (cached && allowStaleOnError) {
      void this.startRefresh(key, freshTtlMs, loader, validate, retentionTtlMs, persist).catch((error) => {
        console.warn(`[cache] Background refresh failed for ${key}`, error instanceof Error ? error.message : error);
      });

      return {
        value: cached.value,
        updatedAt: cached.updatedAt,
        stale: true
      };
    }

    try {
      const entry = await this.startRefresh(key, freshTtlMs, loader, validate, retentionTtlMs, persist);

      return {
        value: entry.value,
        updatedAt: entry.updatedAt,
        stale: false
      };
    } catch (error) {
      if (cached && allowStaleOnError) {
        return {
          value: cached.value,
          updatedAt: cached.updatedAt,
          stale: true
        };
      }

      throw error;
    }
  }

  /**
   * Like getOrLoad, but when the cached value is stale, wait briefly for
   * the refresh instead of serving the old snapshot first. In Workers a
   * fire-and-forget background refresh often dies with the request, which
   * produced the "first response old, second fresh" pattern. Falls back
   * to the stale value on timeout/error.
   */
  async getOrLoadFresh<T>(
    key: string,
    freshTtlMs: number,
    loader: () => Promise<T>,
    validate: (value: T) => boolean = isUsableValue,
    budgetMs = 7_000
  ): Promise<CacheState<T>> {
    const cached = await this.getCached<T>(key);
    if (cached && !cached.stale && this.isValidValue(cached.value, validate)) return cached;
    if (!cached) return this.getOrLoad(key, freshTtlMs, loader, true, validate);
    try {
      const entry = await Promise.race([
        this.startRefresh(key, freshTtlMs, loader, validate, DEFAULT_RETENTION_TTL_MS, true),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("fresh-wait timeout")), budgetMs))
      ]);
      return { value: entry.value, updatedAt: entry.updatedAt, stale: false };
    } catch {
      return cached;
    }
  }

  async refresh<T>(
    key: string,
    freshTtlMs: number,
    loader: () => Promise<T>,
    validate: (value: T) => boolean = isUsableValue,
    retentionTtlMs = DEFAULT_RETENTION_TTL_MS,
    persist = true
  ): Promise<CacheState<T>> {
    const entry = await this.startRefresh(key, freshTtlMs, loader, validate, retentionTtlMs, persist);
    return {
      value: entry.value,
      updatedAt: entry.updatedAt,
      stale: false
    };
  }
}

export const cache = new MemoryCache();
