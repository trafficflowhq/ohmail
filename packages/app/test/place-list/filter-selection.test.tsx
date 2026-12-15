// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import type { EngineMessage } from "@ohmail/wire";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import action from "../../messages/action.en.json" with { type: "json" };
import { LIST_WORDS, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";
import { issue, mountStreamFrame, receipt } from "../streams/registered-world.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  forgetQuick();
});

const field = () => screen.getByRole("textbox", { name: /^Search / });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const key = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
const options = () => screen.queryAllByRole("button").filter((button) => button.matches(".oh-row-open"));
const reading = () => screen.getByRole("region", { name: "Reading" }).textContent;

function visit(path: string, state?: "reply_later" | "set_aside" | "bubbled_up") {
  const letters = ["Glaze plans", "Market date", "Glaze order"].map((subject, index) => {
    const id = ["plans", "date", "order"][index]!;
    const date = new Date(Date.UTC(2026, 10, 10 - index)).toISOString();
    return letter(id, {
      subject,
      date,
      arrivedAt: date,
      unread: false,
      labels: ["art"],
      ...(path === "action"
        ? { folder: "ohmail/Receipts", needsAction: { reason: "Confirm", deadline: null } }
        : {}),
      triage: state
        ? {
            messageId: id,
            state,
            setAt: date,
            updatedAt: date,
            bubbleUpAt: state === "bubbled_up" ? new Date(Date.now() + 86400000).toISOString() : null,
          }
        : null,
    } as Partial<EngineMessage>);
  });
  const first = letters[0]!;
  const world = listFrame({
    first: `#/${path}/m/date`,
    letters,
    more: {
      "tag:art": { id: "art", accountId: first.accountId, name: "Art", hue: "moss", createdAt: first.date },
      "rule:studio": {
        id: "studio",
        kind: "sender",
        match: first.from.address,
        destination: "INBOX",
        priority: 0,
        provenance: "manual",
        enabled: true,
        stats: { hits: 0, lastHitAt: null, demotions: 0 },
        createdAt: first.date,
        updatedAt: first.date,
      },
    },
  });
  render(
    <TextProvider locale="en" timeZone="Europe/Zurich" messages={{ ...LIST_WORDS, ...action }}>
      <Frame host={world.host} />
    </TextProvider>,
  );
  return world;
}

it.each([
  ["ohbox", undefined],
  ["triage", "reply_later"],
  ["triage/aside", "set_aside"],
  ["triage/resurface", "bubbled_up"],
  ["tag/art", undefined],
  ["tag", undefined],
  ["history", undefined],
  ["action", undefined],
] as const)(
  "filters both columns in %s without entering a letter and restores the selection",
  (path, state) => {
    const { mail, address } = visit(path, state);
    expect(options()).toHaveLength(3);
    expect(reading()).toContain("Market date");
    type("market");
    expect(options()).toHaveLength(1);
    expect(options()[0]?.getAttribute("aria-current")).toBe("true");
    expect(reading()).toContain("Market date");
    type("glaze");
    expect(options()).toHaveLength(2);
    expect(reading()).not.toContain("Market date");
    expect(reading()).not.toContain("Glaze");
    expect(options().some((row) => row.getAttribute("aria-current") === "true")).toBe(false);
    type("absent");
    expect(options()).toHaveLength(0);
    expect(reading()).not.toContain("Market date");
    type("");
    expect(options()).toHaveLength(3);
    expect(reading()).toContain("Market date");
    expect(address.read()).toBe(`#/${path}/m/date`);
    expect(mail.mutations.filter((m) => m.kind === "mark_seen")).toEqual([]);
  },
);

it.each(["Escape", "Clear", "empty"])("walks only matches and restores both scroll offsets on %s", (how) => {
  visit("ohbox");
  const list = () => document.querySelector<HTMLElement>(".ob-scroll")!;
  const reader = () => document.querySelector<HTMLElement>(".fr-reading .oh-sheet-scroll")!;
  list().scrollTop = 95;
  reader().scrollTop = 185;
  field().focus();
  type("glaze");
  list().scrollTop = 0;
  key("ArrowDown");
  expect(document.activeElement).toBe(options()[0]);
  key("j");
  expect(reading()).toContain("Glaze plans");
  key("ArrowDown");
  expect(reading()).toContain("Glaze order");
  key("k");
  expect(reading()).toContain("Glaze plans");
  field().focus();
  if (how === "Escape") key(how);
  else if (how === "Clear") fireEvent.click(screen.getByRole("button", { name: how }));
  else type("");
  expect(reading()).toContain("Market date");
  expect(list().scrollTop).toBe(95);
  expect(reader().scrollTop).toBe(185);
});

it.each([
  ["reads", issue],
  ["receipts", receipt],
] as const)("narrows both the %s list and its stream", (path, make) => {
  mountStreamFrame({
    at: `#/${path}/m/date`,
    letters: [make("date", 10, { subject: "Market date" }), make("order", 9, { subject: "Glaze order" })],
  });
  const column = within(screen.getByRole("region", { name: "Reading" }));
  expect(column.getByText("Market date")).toBeTruthy();
  type("market");
  expect(options()).toHaveLength(1);
  expect(column.getByText("Market date")).toBeTruthy();
  type("glaze");
  expect(options()).toHaveLength(1);
  expect(column.queryByText("Market date")).toBeNull();
  type("");
  expect(column.getByText("Market date")).toBeTruthy();
  expect(options()).toHaveLength(2);
});

it("starts another account with no typed or widened query", () => {
  const mount = (scope: string) => {
    const { host } = listFrame({
      scope,
      first: "#/history",
      engine: () => ({
        searchIndexRevision: () => 0,
        search: () => ({ items: [] }),
        serverSearchAvailable: () => false,
        resetStorePages: () => undefined,
      }),
      letters: [letter("second", { subject: "New plans", accountId: scope })],
    });
    return (
      <TextProvider locale="en" timeZone="Europe/Zurich" messages={LIST_WORDS}>
        <Frame host={host} />
      </TextProvider>
    );
  };
  const page = render(mount("acct-1"));
  type("absent");
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(options()).toHaveLength(0);
  page.rerender(mount("acct-2"));
  expect((field() as HTMLInputElement).value).toBe("");
  expect(options()).toHaveLength(1);
});

it("announces how many matches were found in History", async () => {
  visit("history");
  type("glaze");
  await screen.findByText("We found 2 matches in History.");
});
