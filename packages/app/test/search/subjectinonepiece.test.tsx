/** @vitest-environment jsdom */
/**
 * A search row marks the matched word for the eye but says the whole subject once: the cut fragments stay
 * hidden from the row's name, and the intact subject is spoken once beside them.
 */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchHitRow } from "../../src/search/SearchResults.js";

const go = vi.hoisted(() => vi.fn());
const fixture = vi.hoisted(() => ({
  matches: [] as { term: string; token: string; fuzzy: boolean }[],
}));

const letter = {
  id: "a",
  from: { name: "Mia", address: "mia@example.org" },
  subject: "Confirmation",
  snippet: "",
  hasAttachments: false,
  unread: true,
};

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/app-logic/text/row-copy", () => ({ useSentLabel: () => () => null }));
vi.mock("../../src/place-list/MailRowMenu.js", async () => {
  const { Row } = await import("@ohmail/ui/mail");
  return { MailRow: Row };
});

afterEach(cleanup);

/** The one row's accessible name, taken while we ask for it by name. */
let said = "";
const button = (container: HTMLElement) =>
  within(container).getByRole("button", {
    name: (name) => {
      said = name;
      return name.includes("Mia");
    },
  });

const firmHit = () => [{ term: "firm", token: "firm", fuzzy: false }];

function hitRow() {
  const props = {
    hit: { message: letter, score: 1, matches: fixture.matches },
    position: 1,
    cursor: true,
    open: false,
    onOpen: go,
    beside: {
      words: { name: () => "Mia", address: () => "Office", stamp: () => "10:00", place: () => "Inbox" },
    },
  };
  return <SearchHitRow {...(props as unknown as Parameters<typeof SearchHitRow>[0])} />;
}

it("says the marked subject once, whole, in the row's name", () => {
  fixture.matches = firmHit();
  const view = render(hitRow());
  expect(button(view.container)).toBeTruthy();
  expect(said).toContain("Confirmation");
  expect(said.match(/Confirmation/g)).toHaveLength(1);
  expect(said).not.toContain("Con firm");
  expect(said).toContain("row.unread");
  expect(view.container.querySelector("mark.sr-match")?.textContent).toBe("firm");
});

it("says an unmarked subject the same, with no mark", () => {
  fixture.matches = firmHit();
  const marked = render(hitRow());
  expect(button(marked.container)).toBeTruthy();
  const whole = said;
  marked.unmount();
  fixture.matches = [];
  const view = render(hitRow());
  expect(button(view.container)).toBeTruthy();
  expect(said).toBe(whole);
  expect(view.container.querySelector("mark.sr-match")).toBeNull();
});
