import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NbaImage } from "../components/common/NbaImage";

describe("NbaImage", () => {
  it("repairs cached NBA CDN URLs for logos and player photos", () => {
    render(<>
      <NbaImage src="https://cdn.nba.com/logos/nba/1610612755/global/L/logo.svg" alt="Philadelphia" />
      <NbaImage src="https://cdn.nba.com/headshots/nba/latest/1040x760/203932.png" alt="Player" />
    </>);
    expect(screen.getByAltText("Philadelphia")).toHaveAttribute("src",
      "https://ak-static.cms.nba.com/wp-content/uploads/logos/nba/1610612755/primary/L/logo.svg");
    expect(screen.getByAltText("Player")).toHaveAttribute("src",
      "https://ak-static.cms.nba.com/wp-content/uploads/headshots/nba/latest/260x190/203932.png");
  });

  it("reports unavailable images and retries when the source changes", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { rerender } = render(<NbaImage src="https://example.test/missing.png" alt="Player" />);
    fireEvent.error(screen.getByAltText("Player"));
    expect(warning).toHaveBeenCalledTimes(1);
    expect(screen.getByAltText("Player")).toHaveAttribute("title", "Immagine non disponibile");
    expect(screen.getByAltText("Player").getAttribute("src")).toMatch(/^data:image\/svg\+xml,/);

    rerender(<NbaImage src="https://example.test/available.png" alt="Player" />);
    expect(screen.getByAltText("Player")).toHaveAttribute("src", "https://example.test/available.png");
    warning.mockRestore();
  });
});
