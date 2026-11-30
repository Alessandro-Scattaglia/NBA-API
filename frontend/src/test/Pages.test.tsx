import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlayersPage } from "../pages/PlayersPage/PlayersPage";
import { StandingsPage } from "../pages/StandingsPage/StandingsPage";
import { TeamsPage } from "../pages/TeamsPage/TeamsPage";
import { LeadersPage } from "../pages/LeadersPage/LeadersPage";
import { apiGet } from "../lib/api";
import type { PlayerSummary } from "../lib/types";

vi.mock("../lib/api", () => ({ apiGet: vi.fn() }));
const meta = { updatedAt: "2026-11-30T12:00:00Z", stale: false, source: [] };

describe("pages with cached data", () => {
  afterEach(() => { cleanup(); vi.resetAllMocks(); });

  it.each([
    { key: ["standings"], Page: StandingsPage, data: { east: [], west: [], playInNotes: [] }, heading: "Classifica" },
    { key: ["teams"], Page: TeamsPage, data: { east: [], west: [] }, heading: "Squadre" },
    { key: ["leaders"], Page: LeadersPage, data: { categories: [] }, heading: "Leader statistici" }
  ])("keeps $heading visible after a failed refetch", async ({ key, Page, data, heading }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(key, { data, meta });
    vi.mocked(apiGet).mockRejectedValue(new Error("Dati temporaneamente non disponibili"));
    render(<QueryClientProvider client={client}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("Dati temporaneamente non disponibili")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    client.clear();
  });

  it("shows a clear error without cached data", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(apiGet).mockRejectedValue(new Error("Player data is temporarily unavailable."));
    render(<QueryClientProvider client={client}><MemoryRouter><PlayersPage /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("Player data is temporarily unavailable.")).toBeInTheDocument();
    expect(screen.queryByText(/Giocatori trovati/)).not.toBeInTheDocument();
    client.clear();
  });

  it("allows all player pages to be reached, including players without statistics", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const player: PlayerSummary = {
      playerId: 1, fullName: "Roster player", firstName: "Roster", lastName: "player",
      team: null, headshot: "", jersey: null, position: null, height: null, weight: null, averages: null
    };
    vi.mocked(apiGet).mockImplementation(async (path) => ({
      data: { total: 31, page: path.includes("page=2") ? 2 : 1, pageSize: 30,
        items: [{ ...player, fullName: path.includes("page=2") ? "Last roster player" : player.fullName }] },
      meta
    }));
    render(<QueryClientProvider client={client}><MemoryRouter><PlayersPage /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("Roster player")).toBeInTheDocument();
    expect(screen.getByText("-- punti")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Successiva" }));
    expect(await screen.findByText("Last roster player")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Successiva" })).toBeDisabled();
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith("/api/players?page=2"));
    client.clear();
  });
});
