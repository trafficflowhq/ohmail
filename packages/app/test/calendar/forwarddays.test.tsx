/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Words } from "../support/range-world.js";
import { HeldNotice } from "../../src/calendar/HeldNotice.js";
import type { HeldEdge } from "@ohmail/app-logic/calendar";

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/patterns.js")>()),
  useMailPatterns: () => true,
}));

afterEach(cleanup);

const failingEdge = (earlier: string | null, later: string | null): HeldEdge => ({
  earlier,
  later,
  load: async () => false,
});

async function press(label: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: label }));
  });
}

describe("a failed later load names the later days", () => {
  it("says the later days in English and keeps the retry", async () => {
    render(
      <Words lang="en">
        <HeldNotice
          edge={failingEdge(null, "2026-12-27")}
          first="2026-12-28"
          today="2026-12-28"
          className="test"
        />
      </Words>,
    );
    await press("Load later");
    expect(screen.getByText("Later days could not be read.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load later" })).toBeTruthy();
  });

  it("says the later days in German and keeps the retry", async () => {
    render(
      <Words lang="de">
        <HeldNotice
          edge={failingEdge(null, "2026-12-27")}
          first="2026-12-28"
          today="2026-12-28"
          className="test"
        />
      </Words>,
    );
    await press("Später laden");
    expect(screen.getByText("Spätere Tage konnten nicht gelesen werden.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Später laden" })).toBeTruthy();
  });

  it("still names the earlier days when the earlier edge fails", async () => {
    render(
      <Words lang="en">
        <HeldNotice
          edge={failingEdge("2026-12-29", null)}
          first="2026-12-28"
          today="2026-12-28"
          className="test"
        />
      </Words>,
    );
    await press("Load earlier");
    expect(screen.getByText("Earlier days could not be read.")).toBeTruthy();
  });
});
