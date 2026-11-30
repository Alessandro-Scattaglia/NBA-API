import { afterEach, describe, expect, it, vi } from "vitest";
import { apiGet, apiPost } from "../lib/api";

describe("API network errors", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([apiGet, apiPost])("reports unreachable services without a misleading local backend address", async (request) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(request("/api/home"))
      .rejects.toThrow("Servizio NBA non raggiungibile. Controlla la connessione e riprova.");
  });
});
