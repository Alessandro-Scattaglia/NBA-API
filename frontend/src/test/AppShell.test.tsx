import { fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import logoSource from "../components/layout/AppShell/nba.svg?raw";
import { AppShell } from "../components/layout/AppShell/AppShell";

it("bundles the NBA logo locally and shows text if decoding fails", () => {
  const { container } = render(<MemoryRouter><AppShell /></MemoryRouter>);
  const logo = container.querySelector(".brand-logo img")!;
  expect(logo.getAttribute("src")).toMatch(/^(?:\/(?!\/).*nba.*\.svg|data:image\/svg)/);
  const links = Array.from(container.querySelectorAll("a")).map(a=>a.getAttribute("href"));
  expect(links.slice(links.indexOf("/leaders"),links.indexOf("/leaders")+3)).toEqual(["/leaders","/records","/insights"]);
  fireEvent.error(logo);
  expect(container.querySelector(".brand-logo")?.textContent).toBe("NBA");
});

it("crops the local asset to the vertical logoman", () => {
  expect(logoSource).toContain('viewBox="0 0 13.5 30"');
});
