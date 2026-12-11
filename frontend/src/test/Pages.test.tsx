import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameDetailPage } from "../pages/GameDetailPage/GameDetailPage";
import { PlayersPage } from "../pages/PlayersPage/PlayersPage";
import { StandingsPage } from "../pages/StandingsPage/StandingsPage";
import { TeamsPage } from "../pages/TeamsPage/TeamsPage";
import { LeadersPage } from "../pages/LeadersPage/LeadersPage";
import { apiGet } from "../lib/api";
import type { GameDetail, PlayerSummary } from "../lib/types";

vi.mock("../lib/api", () => ({ apiGet: vi.fn() }));
const meta = { updatedAt: "2026-11-30T12:00:00Z", stale: false, source: [] };

describe("pages with cached data", () => {
  afterEach(() => { cleanup(); vi.resetAllMocks(); });

  it("shows the western conference before the eastern conference in the standings", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["standings"], {
      data: { east: [], west: [], playInNotes: [] },
      meta
    });
    render(<QueryClientProvider client={client}><MemoryRouter><StandingsPage /></MemoryRouter></QueryClientProvider>);
    expect(screen.getAllByRole("heading", { name: /^Conference (Ovest|Est)$/ }).map((heading) => heading.textContent))
      .toEqual(["Conference Ovest", "Conference Est"]);
    client.clear();
  });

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

  it("shows three key leader stats and orders the box score by points", () => {
    const detail: GameDetail = {
      game: {
        gameId: "123",
        gameCode: null,
        dateTimeUtc: "2026-12-10T00:00:00Z",
        dateLabel: "10 dicembre 2026",
        status: "final",
        statusText: "Final",
        phase: "regular-season",
        arena: null,
        nationalTv: [],
        clock: null,
        period: 4,
        homeTeam: { teamId: 1, name: "Home Team", code: "HOM", logo: "", score: 101, record: null },
        awayTeam: { teamId: 2, name: "Away Team", code: "AWY", logo: "", score: 100, record: null }
      },
      dataAvailability: { status: "available", message: null },
      homeLeaders: [{ playerId: 10, fullName: "Leading Player", headshot: null, teamId: 1, points: 30, rebounds: 10, assists: 5 }],
      awayLeaders: [],
      homePlayers: [
        {
          playerId: 10,
          fullName: "Leading Player",
          headshot: null,
          position: null,
          starter: true,
          minutes: "36:00",
          points: 30,
          rebounds: 10,
          assists: 5,
          steals: 2,
          blocks: 1,
          turnovers: 3,
          plusMinus: 5
        },
        {
          playerId: 11,
          fullName: "Second Player",
          headshot: null,
          position: null,
          starter: false,
          minutes: "20:00",
          points: 14,
          rebounds: 4,
          assists: 2,
          steals: 1,
          blocks: 0,
          turnovers: 1,
          plusMinus: -2
        }
      ],
      awayPlayers: []
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["game", "123"], { data: detail, meta });

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/games/123"]}>
          <Routes>
            <Route path="/games/:gameId" element={<GameDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByLabelText("PT: 30")).toBeInTheDocument();
    expect(screen.getByLabelText("REB: 10")).toBeInTheDocument();
    expect(screen.getByLabelText("AST: 5")).toBeInTheDocument();
    expect(screen.queryByLabelText("STL: 2")).not.toBeInTheDocument();
    expect(screen.getByText("30+ punti")).toBeInTheDocument();
    expect(screen.getByText("Doppia doppia")).toBeInTheDocument();
    expect(screen.getByText("Clutch moment")).toBeInTheDocument();

    const boxScore = screen.getByRole("table", { name: "Tabellino HOM" });
    const playerNames = within(boxScore).getAllByRole("row").slice(1).map((row) =>
      within(row).getByRole("link").textContent?.trim()
    );
    expect(playerNames).toEqual(["Leading Player", "Second Player"]);
    client.clear();
  });
});
