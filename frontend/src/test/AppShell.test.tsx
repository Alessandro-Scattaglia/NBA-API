import { fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import { AppShell } from "../components/layout/AppShell/AppShell";

it("bundles the NBA logo locally and shows text if decoding fails", () => {
  const { container } = render(<MemoryRouter><AppShell /></MemoryRouter>);
  const logo = container.querySelector(".brand-logo img")!;
  expect(logo.getAttribute("src")).toMatch(/^(?:\/(?!\/).*nba.*\.svg|data:image\/svg)/);
  fireEvent.error(logo);
  expect(container.querySelector(".brand-logo")?.textContent).toBe("NBA");
});
