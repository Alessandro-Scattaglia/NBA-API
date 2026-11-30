import { afterEach, describe, expect, it, vi } from "vitest";
import { apiGet, apiPost } from "../lib/api";

describe("API network errors", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("supports backend 503 error bodies and non-JSON upstream failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: "Player data is temporarily unavailable." }), { status: 503 }
    )));
    await expect(apiGet("/api/players")).rejects.toThrow("Player data is temporarily unavailable.");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>Unavailable</html>", { status: 503 })));
    await expect(apiGet("/api/players")).rejects.toThrow("Dati NBA temporaneamente non disponibili.");
  });

  it.each([apiGet, apiPost])("reports unreachable services without a misleading local backend address", async (request) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(request("/api/home"))
      .rejects.toThrow("Servizio NBA non raggiungibile. Controlla la connessione e riprova.");
  });
});
