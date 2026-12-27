import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { RecordRow, recordDate } from "../pages/RecordsPage";

const row = { player: "Scottie Barnes", team: "TOR", opponent: "CHA", date: "2026-12-07", value: 54 };

it("formats calendar days, US dates and season-only years", () => {
  expect(recordDate(row.date)).toBe("7 dic 2026");
  expect(recordDate("11/24/1960")).toBe("24 nov 1960");
  expect(recordDate("1962")).toBe("Stagione 1962");
});

it("uses ESPN photos and replaces failed photos and logos with text", () => {
  const teams = { TOR: { name: "Toronto Raptors", code: "TOR", logo: "/tor.svg" } };
  render(<RecordRow row={{ ...row, espnAthleteId: "4433134" }} teams={teams} />);
  const photo = screen.getByAltText(row.player);
  expect(photo).toHaveAttribute("src", "https://a.espncdn.com/i/headshots/nba/players/full/4433134.png");
  fireEvent.error(photo);
  fireEvent.error(screen.getByAltText("TOR"));
  expect(screen.getByText("SB")).toBeInTheDocument();
  expect(screen.getByText("TOR")).toBeInTheDocument();
  expect(screen.getByText("CHA")).toBeInTheDocument();
});

it("uses NBA IDs for historical portraits and initials when absent", () => {
  const { rerender } = render(
    <RecordRow row={{ ...row, player: "Kobe Bryant", nbaPlayerId: 977 }} teams={{}} />,
  );
  expect(screen.getByAltText("Kobe Bryant").getAttribute("src")).toContain("/260x190/977.png");
  rerender(<RecordRow row={{ ...row, player: "David Thompson" }} teams={{}} />);
  expect(screen.getByText("DT")).toBeInTheDocument();
});

it("shows the full team name and both ends of a streak", () => {
  const teams = { TOR: { name: "Toronto Raptors", code: "TOR", logo: "/tor.svg" } };
  render(<RecordRow row={{ ...row, player: undefined, startDate: "2026-11-30" }} teams={teams} />);
  expect(screen.getByText("Toronto Raptors")).toBeInTheDocument();
  expect(screen.getByText("30 nov 2026 – 7 dic 2026")).toBeInTheDocument();
});
