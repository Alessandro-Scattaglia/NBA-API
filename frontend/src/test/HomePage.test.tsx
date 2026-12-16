import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { HomePage } from "../pages/HomePage";
import type { ApiEnvelope, GameSummary, HomeResponse, StandingsResponse } from "../lib/types";
import { apiGet } from "../lib/api";

vi.mock("../lib/api", () => ({ apiGet: vi.fn() }));

function game(gameId: string, status: GameSummary["status"], score: number): GameSummary {
  return {
    gameId,
    gameCode: null,
    dateTimeUtc: "2026-11-30T20:00:00Z",
    dateLabel: "",
    status,
    statusText: status,
    phase: "regular-season",
    arena: null,
    nationalTv: [],
    clock: null,
    period: null,
    homeTeam: { teamId: 1, name: "Home", code: "H", logo: "", score, record: null },
    awayTeam: { teamId: 2, name: "Away", code: "A", logo: "", score, record: null }
  };
}

describe("HomePage", () => {
  it("keeps the overview and standings without a manual refresh action", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } }
    });
    const meta = { updatedAt: "2026-11-30T09:00:00Z", stale: false, source: [] };
    queryClient.setQueryData<ApiEnvelope<HomeResponse>>(["home"], {
      data: {
        season: "2026-27",
        homeSpotlightMode: "standings",
        todayGames: [],
        upcomingGames: [],
        featuredGame: null,
        conferenceLeaders: { east: null, west: null },
        playerLeaders: []
      },
      meta
    });
    queryClient.setQueryData<ApiEnvelope<StandingsResponse>>(["standings"], {
      data: { season: "2026-27", east: [], west: [], playInNotes: [] },
      meta
    });

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole("heading", { name: "Home", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Classifica aggiornata" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Conference Est" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: /^Conference (Ovest|Est)$/ }).map((heading) => heading.textContent))
      .toEqual(["Conference Ovest", "Conference Est"]);
    expect(screen.getByRole("heading", { name: "Prossime partite" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Partite di oggi" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Partite di ieri" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /aggiorna dati/i })).not.toBeInTheDocument();

    unmount();
    queryClient.clear();
  });

  it("hides scheduled score placeholders without hiding real zero scores", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } }
    });
    const scheduledGame = game("scheduled-game", "scheduled", 0);
    queryClient.setQueryData<ApiEnvelope<HomeResponse>>(["home"], {
      data: {
        season: "2026-27",
        homeSpotlightMode: "standings",
        todayGames: [game("final-game", "final", 0)],
        upcomingGames: [scheduledGame],
        featuredGame: scheduledGame,
        conferenceLeaders: { east: null, west: null },
        playerLeaders: []
      },
      meta: { updatedAt: "2026-11-30T09:00:00Z", stale: false, source: [] }
    });
    queryClient.setQueryData<ApiEnvelope<StandingsResponse>>(["standings"], {
      data: { season: "2026-27", east: [], west: [], playInNotes: [] },
      meta: { updatedAt: "2026-11-30T09:00:00Z", stale: false, source: [] }
    });

    const { container, unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><HomePage /></MemoryRouter>
      </QueryClientProvider>
    );

    expect(container.querySelector(".home-featured-game")).toBeInTheDocument();
    expect(screen.getAllByLabelText("-- - --")).toHaveLength(2);
    expect(screen.getByLabelText("0 - 0")).toBeInTheDocument();
    unmount();
    queryClient.clear();
  });

  it("shows standings while the home API is still pending and after it fails", async () => {
    let failHome!: (error: Error) => void;
    vi.mocked(apiGet).mockImplementation(() => new Promise((_resolve, reject) => { failHome = reject; }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } }
    });
    queryClient.setQueryData<ApiEnvelope<StandingsResponse>>(["standings"], {
      data: { season: "2026-27", east: [], west: [], playInNotes: [] },
      meta: { updatedAt: "2026-11-30T09:00:00Z", stale: false, source: [] }
    });
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><HomePage /></MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByRole("heading", { name: "Home", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Conference Est" })).toBeInTheDocument();
    expect(screen.getByText("Sto caricando la panoramica NBA...")).toBeInTheDocument();

    failHome(new Error("Home temporarily unavailable"));
    expect(await screen.findByText("Home temporarily unavailable")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Conference Est" })).toBeInTheDocument();
    unmount();
    queryClient.clear();
  });
});
