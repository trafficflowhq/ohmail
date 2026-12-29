/** @vitest-environment jsdom */
/**
 * Two senders who both display "Accounts" must stay distinguishable to a screen reader: each later
 * row names its own address, so no two rows are announced alike.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnswerLaterGroup } from "../../src/agenda/AnswerLaterGroup.js";

const go = vi.hoisted(() => vi.fn());

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/frame/commands.js", () => ({ useFrame: () => ({ commands: { go } }) }));
vi.mock("@ohmail/app-logic/piles", () => ({
  useGroundPiles: () => ({
    replyLater: [{ messageId: "north" }, { messageId: "south" }, { messageId: "desk" }],
  }),
  usePileCount: () => 3,
}));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({}),
  usePresented: () => ({
    get: (kind: string, id: string) =>
      kind === "message"
        ? {
            id,
            from: {
              name: id === "desk" ? "" : "Accounts",
              address: `${id}@example.org`,
            },
            subject: "Invoice",
            unread: false,
          }
        : undefined,
  }),
}));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({
  useDayClock: () => new Date("2026-01-05T12:00:00Z"),
}));
vi.mock("@ohmail/app-logic/text/format", () => ({ displayTime: () => "Mon" }));

beforeEach(() => {
  go.mockClear();
});

afterEach(() => {
  cleanup();
});

it("names each later row by its own address when both senders are called Accounts", () => {
  render(<AnswerLaterGroup zone="UTC" />);
  expect(
    screen.getByRole("button", { name: /north@example\.org Accounts row\.read Mon Invoice/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /south@example\.org Accounts row\.read Mon Invoice/ }),
  ).toBeTruthy();
});

it("opens the row of the second sender", () => {
  render(<AnswerLaterGroup zone="UTC" />);
  (screen.getByRole("button", { name: /south@example\.org/ }) as HTMLElement).click();
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith({ place: "later", open: "south" }, { entered: true });
});

it("falls back to the readable address alone when the sender has no name", () => {
  render(<AnswerLaterGroup zone="UTC" />);
  const found = screen.getAllByRole("button", {
    name: (accessibleName) => accessibleName.split(" ").includes("desk@example.org"),
  });
  expect(found).toHaveLength(1);
});
