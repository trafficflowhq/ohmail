/** @vitest-environment jsdom */
/**
 * Every letter in the Later group stands as a list item of its own, so the list announces one item per letter
 * and the screen reader names the row as a button.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnswerLaterGroup } from "../../src/agenda/AnswerLaterGroup.js";

const go = vi.hoisted(() => vi.fn());

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/frame/commands.js", () => ({ useFrame: () => ({ commands: { go } }) }));
vi.mock("@ohmail/app-logic/piles", () => ({
  useGroundPiles: () => ({ replyLater: [{ messageId: "a" }, { messageId: "missing" }, { messageId: "b" }] }),
  usePileCount: () => 2,
}));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({}),
  usePresented: () => ({
    get: (kind: string, id: string) =>
      kind === "message" && id !== "missing"
        ? {
            id,
            from: { name: "", address: `${id}@example.org` },
            subject: id === "a" ? "Oak" : "Pine",
            unread: false,
          }
        : undefined,
  }),
}));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({
  useDayClock: () => new Date("2026-01-03T12:00:00Z"),
}));
vi.mock("@ohmail/app-logic/text/format", () => ({ displayTime: () => "10:00" }));

beforeEach(() => {
  go.mockClear();
});

afterEach(() => {
  cleanup();
});

const list = (container: HTMLElement) => container.querySelector('[role="list"]') as HTMLElement;
const items = (container: HTMLElement) => Array.from(list(container).querySelectorAll('[role="listitem"]'));

it("puts each letter in the list as its own item with one button", () => {
  const { container } = render(<AnswerLaterGroup zone="UTC" />);
  const found = items(container);
  expect(found).toHaveLength(2);
  const first = found[0];
  const second = found[1];
  const firstButtons = first ? Array.from(first.querySelectorAll('[role="button"]')) : [];
  const secondButtons = second ? Array.from(second.querySelectorAll('[role="button"]')) : [];
  expect(firstButtons).toHaveLength(1);
  expect(secondButtons).toHaveLength(1);
  expect(firstButtons[0]?.textContent).toContain("Oak");
  expect(secondButtons[0]?.textContent).toContain("Pine");
});

it("opens the letter of the second row", () => {
  const { container } = render(<AnswerLaterGroup zone="UTC" />);
  const buttons = Array.from(list(container).querySelectorAll('[role="button"]'));
  (buttons[1] as HTMLElement).click();
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith({ place: "later", open: "b" }, { entered: true });
});
