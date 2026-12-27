// Run from the repository root after building the backend.
// Providers are live. KV is an in-process JSON store, shared across requests.
import { createApp } from "../backend/dist/app.js";
import { createServices } from "../backend/dist/modules/services.js";
import { createRuntimeEnv } from "../backend/dist/config/env.js";

const store = new Map();
const env = {
  NBA_CACHE: {
    async get(key) { return JSON.parse(store.get(key) ?? "null"); },
    async put(key, value) { store.set(key, value); }
  }
};
const paths = ["records", "standings", "teams/1610612738", "players/1628369",
  "calendar?from=2026-12-25&to=2026-12-25", "insights"];

for (const path of paths) {
  for (const pass of ["cold", "warm", "expired"]) {
    if (pass === "expired") {
      if (path === "records") break;
      for (const [key, value] of store) {
        store.set(key, JSON.stringify({ ...JSON.parse(value), freshUntil: 1 }));
      }
    }
    const services = createServices(createRuntimeEnv(env));
    const app = createApp(env, services);
    const start = performance.now();
    const response = await app.request("/api/" + path);
    const { data, meta, error } = await response.json();
    const ms = Math.round(performance.now() - start);
    console.log(path, pass, ms, response.status, meta?.stale, JSON.stringify(data ?? error)?.slice(0, 100));
    await services.cache.waitForRefreshes();
  }
}
