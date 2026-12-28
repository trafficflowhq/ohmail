/** @vitest-environment jsdom */
/**
 * The heading counts the letters this section actually lists, not the pile's shared count: a pile entry
 * with a title alone is not a letter with a mirror message and gets no row.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { vi } from "vitest";
import { AnswerLaterGroup } from "../../src/agenda/AnswerLaterGroup.js";

const pileCount = vi.hoisted(() => ({ value: 3 as number | null }));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string, values?: { count?: number }) =>
    key === "count" ? String(values?.count) : key,
}));
vi.mock("../../src/frame/commands.js", () => ({ useFrame: () => ({ commands: { go: vi.fn() } }) }));
vi.mock("@ohmail/app-logic/piles", () => ({
  useGroundPiles: () => ({
    replyLater: [{ messageId: "a" }, { title: "Note" }, { messageId: "b" }],
  }),
  usePileCount: () => pileCount.value,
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

afterEach(() => {
  cleanup();
  pileCount.value = 3;
});

const list = (container: HTMLElement) => container.querySelector('[role="list"]') as HTMLElement;
const items = (container: HTMLElement) => Array.from(list(container).querySelectorAll('[role="listitem"]'));

it("counts only the listed letters, not the pile count", () => {
  pileCount.value = 3;
  const { container } = render(<AnswerLaterGroup zone="UTC" />);
  expect(items(container)).toHaveLength(2);
  const heading = container.querySelector(".oh-groupheading-count");
  expect(heading?.textContent).toBe("2");
});

it("keeps the pile count as the truthiness gate", () => {
  pileCount.value = null;
  const { container } = render(<AnswerLaterGroup zone="UTC" />);
  expect(items(container)).toHaveLength(2);
  expect(container.querySelector(".oh-groupheading-count")).toBeNull();
});
