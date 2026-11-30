import { describe, expect, it } from "vitest";
import { getResultFromWinnerFlag } from "./service.js";

describe("player detail recent game result mapping", () => {
  it("maps winner flags without forcing a loss when winner is unknown", () => {
    expect(getResultFromWinnerFlag(true)).toBe("W");
    expect(getResultFromWinnerFlag(false)).toBe("L");
    expect(getResultFromWinnerFlag(undefined)).toBe("");
  });
});
