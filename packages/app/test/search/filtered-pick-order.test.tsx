/** @vitest-environment jsdom */
/**
 * A pick button names the result by its spoken place among the matches, not by the slot's number in the archive.
 */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchResults } from "../../src/search/SearchResults.js";

const openSpy = vi.hoisted(() => vi.fn());

vi.mock("../../src/search/SearchSort.js", () => ({ SearchSort: () => null }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/app-logic/text/row-copy", () => ({ useSentLabel: () => () => null }));
vi.mock("../../src/place-list/MailRowMenu.js", async () => {
  const { Row } = await import("@ohmail/ui/mail");
  return { MailRow: Row };
});

afterEach(cleanup);

const letter = (id: string) => ({
  id,
  from: { name: "Sender", address: "sender@example.org" },
  subject: "Subject",
  snippet: "",
  hasAttachments: false,
  unread: false,
  folder: "INBOX",
  threadId: null,
});

const hit = (id: string) => ({ message: letter(id), score: 1, matches: [] });

/** Four archive slots: the second and the fourth still match; the other two are gone. */
const fixture = (ranked: boolean) =>
  ({
    model: {
      scrollerRef: { current: null },
      listing: "store",
      similar: false,
      similarFrom: null,
      cursor: 1,
      length: 4,
      setSize: ranked ? 2 : 4,
      window: { start: 0, end: 4 },
      open: openSpy,
      slotAt: (i: number) =>
        i === 1 || i === 3
          ? {
              kind: "hit",
              hit: hit(i === 1 ? "b" : "d"),
              similar: false,
              ...(ranked ? { spokenRank: i === 1 ? 1 : 2 } : {}),
            }
          : { kind: "gone" },
    },
    openId: null,
    selection: {
      rowProps: () => ({
        picked: false,
        selection: { active: false, label: "Select the message", onPress: vi.fn() },
      }),
    },
    beside: {
      words: { name: () => "Sender", address: () => "addr", stamp: () => "time", place: () => "Inbox" },
    },
  }) as unknown as Parameters<typeof SearchResults>[0];

const view = (ranked: boolean) => render(<SearchResults {...fixture(ranked)} />);

it("names each pick by its spoken place among the matches", () => {
  const first = view(true);
  const items = within(first.container).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0]!.getAttribute("aria-posinset")).toBe("1");
  expect(items[1]!.getAttribute("aria-posinset")).toBe("2");
  expect(within(items[0]!).getByRole("button", { name: "Select the message · 1" })).toBeTruthy();
  expect(within(items[1]!).getByRole("button", { name: "Select the message · 2" })).toBeTruthy();
  first.rerender(<SearchResults {...fixture(false)} />);
  const kept = within(first.container).getAllByRole("listitem");
  expect(within(kept[0]!).getByRole("button", { name: "Select the message · 2" })).toBeTruthy();
  expect(within(kept[1]!).getByRole("button", { name: "Select the message · 4" })).toBeTruthy();
});
