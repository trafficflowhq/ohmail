/** @vitest-environment jsdom */
/**
 * The Later group's row stamp: the full message formatter, so a missing or future header date shows the
 * arrival (`sortAt`) time instead of nothing or a wrong day.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setFormatWords } from "@ohmail/app-logic/text";
import { AnswerLaterGroup } from "../../src/agenda/AnswerLaterGroup.js";

const fixture = vi.hoisted(() => ({ date: null as string | null }));

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/frame/commands.js", () => ({ useFrame: () => ({ commands: { go: vi.fn() } }) }));
vi.mock("@ohmail/app-logic/piles", () => ({
  useGroundPiles: () => ({ replyLater: [{ messageId: "one" }] }),
  usePileCount: () => 1,
}));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({}),
  usePresented: () => ({
    get: (kind: string, id: string) =>
      kind === "message" && id === "one"
        ? {
            id: "one",
            from: { name: "Cedar Keeper", address: "cedar@example.org" },
            subject: "Kiln notes",
            unread: false,
            date: fixture.date,
            sortAt: "2026-01-03T10:00:00Z",
          }
        : undefined,
  }),
}));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({
  useDayClock: () => new Date("2026-01-03T12:00:00Z"),
}));

beforeEach(() => {
  setFormatWords({ locale: () => "en", zone: () => "UTC", translatorOf: () => null });
});

afterEach(() => {
  cleanup();
  setFormatWords(null);
  fixture.date = null;
});

const stamp = (container: HTMLElement) => container.querySelector("time")?.textContent;

it("shows the arrival time when the header date is missing or ahead of it", () => {
  fixture.date = null;
  const first = render(<AnswerLaterGroup zone="UTC" />);
  expect(stamp(first.container)).toBe("10:00");
  cleanup();

  fixture.date = "2026-01-04T11:00:00Z";
  const second = render(<AnswerLaterGroup zone="UTC" />);
  expect(stamp(second.container)).toBe("10:00");
});

it("keeps the header time when it stands at or before the arrival", () => {
  fixture.date = "2026-01-03T09:00:00Z";
  const { container } = render(<AnswerLaterGroup zone="UTC" />);
  expect(stamp(container)).toBe("09:00");
});
