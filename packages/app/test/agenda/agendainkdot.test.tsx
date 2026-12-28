/** @vitest-environment jsdom */
/**
 * The Later group's row and a search hit carry their read state as one hidden word inside the row's own button
 * name, instead of a dot only: "row.unread" or "row.read", once, following the letter.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnswerLaterGroup } from "../../src/agenda/AnswerLaterGroup.js";
import { SearchHitRow } from "../../src/search/SearchResults.js";

const go = vi.hoisted(() => vi.fn());
const fixture = vi.hoisted(() => ({ unread: true, marks: null as readonly string[] | null }));
const letter = (unread: boolean) => ({
  id: "a",
  from: { name: "Ada", address: "ada@example.org" },
  subject: "Oak",
  snippet: "",
  hasAttachments: false,
  unread,
});

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/frame/commands.js", () => ({ useFrame: () => ({ commands: { go } }) }));
vi.mock("../../src/place-list/MailRowMenu.js", async () => {
  const { Row } = await import("@ohmail/ui/mail");
  return { MailRow: Row };
});
vi.mock("@ohmail/app-logic/piles", () => ({
  useGroundPiles: () => ({ replyLater: [{ messageId: "a" }] }),
  usePileCount: () => 1,
}));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({}),
  usePresented: () => ({
    get: (kind: string, id: string) =>
      kind === "message" && id === "a" ? letter(fixture.unread) : undefined,
  }),
}));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({
  useDayClock: () => new Date("2026-01-03T12:00:00Z"),
}));
vi.mock("@ohmail/app-logic/text/format", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  displayTime: () => "10:00",
}));
vi.mock("@ohmail/app-logic/text/row-copy", () => ({ useSentLabel: () => () => null }));

beforeEach(() => {
  go.mockClear();
  fixture.unread = true;
  fixture.marks = null;
});

afterEach(cleanup);

const sayings = (text: string, word: string) => text.split(word).length - 1;
const named = (container: HTMLElement) => container.querySelector('[role="button"]')?.textContent ?? "";

it("names a Later row's read state once in its name, and follows the letter", () => {
  const view = render(<AnswerLaterGroup zone="UTC" />);
  expect(named(view.container)).toContain("Ada");
  expect(named(view.container)).toContain("10:00");
  expect(named(view.container)).toContain("Oak");
  expect(sayings(named(view.container), "row.unread")).toBe(1);
  fixture.unread = false;
  view.rerender(<AnswerLaterGroup zone="UTC" />);
  expect(sayings(named(view.container), "row.read")).toBe(1);
  expect(sayings(named(view.container), "row.unread")).toBe(0);
});

it("names a search hit's read state once where its row draws no conversation squares", () => {
  const props = {
    hit: { message: letter(true), score: 1, matches: [] },
    position: 1,
    cursor: true,
    open: false,
    onOpen: go,
    beside: {
      words: { name: () => "Ada", address: () => "Office", stamp: () => "10:00", place: () => "Inbox" },
      marks: () => fixture.marks ?? undefined,
    },
  };
  const hitRow = () => <SearchHitRow {...(props as unknown as Parameters<typeof SearchHitRow>[0])} />;
  const view = render(hitRow());
  expect(sayings(named(view.container), "row.unread")).toBe(1);
  fixture.marks = ["read", "unread"];
  view.rerender(hitRow());
  expect(sayings(named(view.container), "row.unread")).toBe(0);
});

it("presses a read Later row into the Later place", () => {
  fixture.unread = false;
  const view = render(<AnswerLaterGroup zone="UTC" />);
  (view.container.querySelector('[role="button"]') as HTMLElement).click();
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith({ place: "later", open: "a" }, { entered: true });
  expect(view.container.querySelectorAll('[role="listitem"]')).toHaveLength(1);
});
