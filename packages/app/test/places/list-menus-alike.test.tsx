/** @vitest-environment jsdom */
/**
 * EVERY LIST'S "…" HOLDS THE SAME ITEMS IN THE SAME ORDER: Pull new mail where the frame holds one, Mark all read where
 * the list shows unread mail, the list's own verbs, then Keyboard shortcuts on a window (a phone has no keys to show).
 * Mark all read turns the list's unread letters read in one step, with one Undo.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { Frame } from "../../src/frame/Frame.js";
import { keySheetOver } from "../../src/keys/sheet/index.js";
import { TextProvider } from "../../src/text/index.js";
import { letter } from "../reader/support/mail.js";
import { FOLDERS_ON, LIST_WORDS, listFrame, sent } from "./list-seat.js";

/* Every English catalogue, so each menu says its own words. */
const ALL_WORDS = Object.assign(
  {},
  LIST_WORDS,
  ...Object.values(
    import.meta.glob<Record<string, unknown>>("../../messages/*.en.json", { eager: true, import: "default" }),
  ),
) as typeof LIST_WORDS;

const dateAt = (day: number) => new Date(Date.UTC(2026, 10, day, 9)).toISOString();
const at = (id: string, day: number, over: Partial<EngineMessage> = {}): EngineMessage =>
  letter(id, { subject: `Letter ${id}`, date: dateAt(day), arrivedAt: dateAt(day), unread: true, ...over });
const filed = (id: string, day: number, state: "reply_later" | "set_aside" | "bubbled_up") =>
  at(id, day, {
    triage: {
      messageId: id,
      state,
      bubbleUpAt: state === "bubbled_up" ? dateAt(28) : null,
      setAt: dateAt(day),
      updatedAt: dateAt(day),
    },
  } as Partial<EngineMessage>);

const LETTERS = [
  at("h1", 10),
  at("h2", 11),
  filed("l1", 12, "reply_later"),
  filed("l2", 13, "reply_later"),
  filed("p1", 14, "set_aside"),
  filed("p2", 15, "set_aside"),
  at("t1", 16, { labels: ["tg"] }),
  at("t2", 17, { labels: ["tg"] }),
  at("f1", 18, { folder: "Projects" as EngineMessage["folder"] }),
  at("f2", 19, { folder: "Projects" as EngineMessage["folder"] }),
];
const MORE = {
  "tag:tg": { id: "tg", accountId: "acct-1", name: "Exhibition", hue: "moss", createdAt: "2026-01-01" },
  "folder:pr": { id: "pr", name: "Projects", mailboxId: "mb-1", mailbox: "mb-1" },
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => cleanup());

function mount(first: string, room: "desktop" | "phone" = "desktop") {
  const { host, mail } = listFrame({
    letters: LETTERS,
    more: MORE,
    first,
    room,
    consent: FOLDERS_ON,
    engine: () => ({ listTrash: async () => ({ state: "ready", items: [], nextCursor: null }) }),
  });
  render(
    <TextProvider locale="en" messages={ALL_WORDS} timeZone="Europe/Zurich">
      <Frame
        host={{
          ...host,
          features: { ...host.features, overs: { ...host.features.overs, keys: keySheetOver } },
        }}
      />
    </TextProvider>,
  );
  return mail;
}

/** The list's "…", opened: its items' names, as a person reads them down the menu. */
async function menuOf(name: string): Promise<string[]> {
  const head = (await screen.findByRole("heading", { level: 1, name })).closest(
    ".oh-listhead",
  ) as HTMLElement;
  fireEvent.click(within(head).getByRole("button", { name: "List" }));
  return screen.getAllByRole("menuitem").map((item) => item.textContent?.trim() ?? "");
}
const SHARED = /^(Pull new mail|Mark all read|Keyboard shortcuts)/;
const shared = (items: readonly string[]) =>
  items.map((item) => SHARED.exec(item)?.[1]).filter((item): item is string => item !== undefined);

for (const [list, first, name] of [
  ["History", "#/history", "History"],
  ["Later", "#/later", "Later"],
  ["Parked", "#/parked", "Parked"],
  ["a tag", "#/tag/tg", "Exhibition"],
  ["a folder", "#/folder/pr", "Projects"],
] as const)
  it(`${list}: Mark all read, then the list's own verbs, then Keyboard shortcuts`, async () => {
    mount(first);
    const items = await menuOf(name);
    expect(shared(items).filter((item) => item !== "Pull new mail")).toEqual([
      "Mark all read",
      "Keyboard shortcuts",
    ]);
    expect(items.at(-1)).toMatch(/^Keyboard shortcuts/);
    const pull = items.findIndex((item) => item.startsWith("Pull new mail"));
    if (pull !== -1) expect(pull).toBe(0);
  });

for (const [list, first, name] of [
  ["Drafts", "#/drafts", "Drafts"],
  ["Trash", "#/trash", "Trash"],
] as const)
  it(`${list}: no unread mail to mark, and Keyboard shortcuts last`, async () => {
    mount(first);
    const items = await menuOf(name);
    expect(items.some((item) => item.startsWith("Mark all read"))).toBe(false);
    expect(items.at(-1)).toMatch(/^Keyboard shortcuts/);
  });

it("on a phone the menu keeps Mark all read and has no Keyboard shortcuts", async () => {
  mount("#/history", "phone");
  const items = await menuOf("History");
  expect(items.some((item) => item.startsWith("Mark all read"))).toBe(true);
  expect(items.some((item) => item.startsWith("Keyboard shortcuts"))).toBe(false);
});

it("Mark all read turns the list's unread letters read in one step, and Undo turns them back", async () => {
  const mail = mount("#/tag/tg");
  await menuOf("Exhibition");
  const before = sent(mail).length;
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: /^Mark all read/ }));
  });
  const marked = sent(mail).slice(before);
  for (const line of marked.filter((entry) => entry.startsWith("mark_seen"))) {
    for (const other of LETTERS.filter((entry) => !entry.labels?.includes("tg")))
      expect(line).not.toContain(other.id);
  }
  expect(
    marked.some((line) => line.startsWith("mark_seen") && line.includes("t1") && line.includes("t2")),
  ).toBe(true);
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  });
  expect(
    sent(mail)
      .slice(before + marked.length)
      .some((line) => line.includes("unread")),
  ).toBe(true);
});

it("the Tags overview shows the hot dot beside its unread count", async () => {
  mount("#/tag");
  const items = await menuOf("Tags");
  expect(items.some((item) => item.startsWith("Mark all read"))).toBe(true);
  expect(
    screen.getByRole("heading", { name: "Tags" }).querySelector(".oh-dot")?.getAttribute("data-kind"),
  ).toBe("hot");
});
