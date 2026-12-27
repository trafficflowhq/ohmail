/** @vitest-environment jsdom */
/** An opened calendar picker must not reopen by itself when a found event returns to the phone list. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { FromMailList } from "../../src/frommail/FromMailList.js";

const { go, event, add, box } = vi.hoisted(() => ({
  go: vi.fn(),
  event: vi.fn(),
  add: vi.fn(),
  box: {
    rows: [
      {
        id: "r",
        messageId: "m-one",
        mailboxId: "mb",
        title: "Train",
        day: "2026-12-26",
        when: { kind: "zoned", value: "20261226T100000", zone: "Europe/Zurich" },
        place: null,
        sourceWords: "Basel",
        fields: {},
        alreadyOn: null as string | null,
      },
    ],
    today: "2026-12-26",
    target: { id: "c", name: "Home" } as { id: string; name: string } | null,
    choices: [] as { id: string; name: string }[],
    toneOf: () => "neutral",
    onCalendar: () => null,
  },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go, event } }),
}));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => box,
  useAdd: () => ({ busy: false, add }),
}));
vi.mock("../../src/calendar/use-new-event.js", () => ({ useNewEvent: () => undefined }));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "10:00" }));
vi.mock("../../src/calendar/row-stop.js", () => ({ useCalendarHold: () => undefined }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => (word === "add" ? "Add" : word),
}));
vi.mock("../../src/calendar/DraftCalendarMenu.js", async () => {
  const { createElement } = await import("react");
  return {
    DraftCalendarMenu: ({ anchor }: { anchor: HTMLElement }) =>
      createElement("div", { role: "menu" }, String(anchor.isConnected)),
  };
});

const phone = {
  route: { place: "frommail" },
  plan: { device: "phone", rail: "side" },
} as unknown as ComponentProps<typeof FromMailList>;

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  event.mockClear();
  add.mockClear();
  box.target = { id: "c", name: "Home" };
  box.rows[0].alreadyOn = null;
});

describe("the phone calendar picker after a found event returns to the list", () => {
  it("stays closed while its row was marked already on, and needs a new press to open again", () => {
    const view = render(<FromMailList {...phone} />);
    fireEvent.click(screen.getByRole("button", { name: "goesToCalendar" }));
    expect(screen.getByRole("menu").textContent).toBe("true");

    box.rows[0].alreadyOn = "e";
    view.rerender(<FromMailList {...phone} />);
    expect(screen.queryByRole("menu")).toBeNull();

    box.rows[0].alreadyOn = null;
    view.rerender(<FromMailList {...phone} />);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: "goesToCalendar" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: "goesToCalendar" }));
    expect(screen.getByRole("menu").textContent).toBe("true");
  });
});
