/** @vitest-environment jsdom */
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ISO, act, installShellEnv, liveAccountResponse, teardownShellEnv, tick } from "./fixtures/live-walk-shell.js";
import { LENA, ME, click, mountThread, msg, patches, readSlot, settle } from "./fixtures/thread-read-shell.js";
import { stubThreadLayout } from "./fixtures/thread-layout.js";
import { letterShown, openLetter } from "./ohbox/_finders.js";

/**
 * OFF THE OHBOX THE READ SLOT IS THE OPENED MESSAGE'S OWN, and its press flips in the direction its
 * face shows. The thread a1 (opened, READ) + x2 (unread), opened in the Tag view and the sender's
 * view: the slot says "Mark unread" and the press writes a1 unread — never a write over x2.
 * Mutation: the pane deriving the conversation's face itself when no `readSet` is handed in — the
 * slot then says "Mark read" and the same press marks the opened message UNREAD (red here).
 */

const tag = { type: "tag", op: "create", id: "tg1", seq: 900, updatedAt: ISO, entity: { id: "tg1", name: "Plans", hue: "blue", createdAt: ISO, updatedAt: ISO } };
const views = [
  ["the Tag view", "#/tag/tg1/m/a1"],
  ["the sender's view", `#/address/${encodeURIComponent(LENA.address)}/m/a1`],
] as const;

beforeAll(async () => {
  await import("./_mail-shell.js");
  await import("@ohmail/ui");
}, 120_000);
beforeEach(() => { installShellEnv(); });
afterEach(async () => { await teardownShellEnv(); });

describe("the read slot off the Ohbox", () => {
  for (const [label, hash] of views) {
    it(`in ${label}, a read message beside an unread sibling says Mark unread and flips itself`, async () => {
      window.location.hash = hash;
      await mountThread([tag, msg("a1", 0, { unread: false, labels: ["tg1"] }), msg("x2", 60, { labels: ["tg1"] })]);
      const pane = openLetter(document);
      const opened = pane?.querySelector('[data-conv-id="a1"]');
      expect(opened, `the premise: ${label} opens a1 in its conversation`).toBeTruthy();
      expect(pane?.querySelector('[data-conv-id][aria-current="true"]')?.getAttribute("data-conv-id")).toBe("x2");
      expect(letterShown(document, "x2")?.hasAttribute("data-unseen"), "x2 is an unread panel").toBe(true);
      expect(readSlot(document)?.getAttribute("aria-label")).toBe("Mark unread");
      await click(readSlot(document), "the read slot");
      expect(patches, "the flip of the opened message, in the face's direction").toEqual([{ ids: ["a1"], unread: true }]);
    }, 30_000);
  }
});

describe("the active letter outside Ohbox", () => {
  let layout: ReturnType<typeof stubThreadLayout>;
  beforeEach(() => { layout = stubThreadLayout({ defaultHeight: 760 }); });
  afterEach(() => { layout.restore(); });

  const active = (name: RegExp) => screen.getByRole("button", { name, current: true });

  it("opens each connected copy of a reply on its own square from Search", async () => {
    window.location.hash = "#/search";
    const sender = { name: "Robin", address: ME };
    const sent = msg("sent", 10, { folder: "Sent", from: sender, unread: false });
    const delivered = msg("delivered", 11, { mailboxId: "mb_2", from: sender, unread: false });
    const answer = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input), window.location.href).pathname.endsWith("/search")) {
        return liveAccountResponse(Response.json({ items: [delivered.entity, sent.entity], total: 2, totalExact: true }));
      }
      return answer(input, init);
    });
    await mountThread([sent, delivered]);
    await act(async () => {
      fireEvent.change(screen.getByRole("textbox", { name: "Search" }), { target: { value: "Q3 plan" } });
    });
    await tick(1500);

    const results = () => within(screen.getByRole("list", { name: "Search" }));
    expect(results().getAllByRole("listitem")).toHaveLength(1);
    await click(results().getByRole("button", { name: /Ohbox.*plan/ }), "the grouped result");
    expect(active(/Message 2 of 2 from Robin/)).toBeTruthy();
    await click(screen.getByRole("button", { name: /Message 1 of 2, sent by you/ }), "the Sent copy");
    expect(active(/Message 1 of 2, sent by you/)).toBeTruthy();

    await click(screen.getByRole("button", { name: /Message 2 of 2 from Robin/ }), "the delivered copy");
    expect(active(/Message 2 of 2 from Robin/)).toBeTruthy();
  }, 30_000);

  it("opens the parked letter when a newer reply belongs to the same conversation", async () => {
    window.location.hash = "#/triage/aside";
    const parked = msg("parked", 0, { triage: {
      messageId: "parked", state: "set_aside", bubbleUpAt: null,
      setAt: ISO, updatedAt: ISO,
    } });
    await mountThread([parked, msg("latest", 10)]);

    await click(screen.getByRole("button", { name: /Q[3] plan/ }).parentElement!, "the Parked row");
    expect(active(/Message 1 of 2 from Lena/)).toBeTruthy();
  }, 30_000);

  it("moves the older letter selected in a History conversation", async () => {
    window.location.hash = "#/history";
    const middle = { name: "Maple", address: ["maple", "example.invalid"].join("@") };
    const moved: string[] = [];
    const answer = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.href).pathname;
      const match = /\/messages\/([^/]+)\/move$/.exec(path);
      if (match && init?.method === "POST") {
        moved.push(match[1]!);
        return liveAccountResponse(Response.json({}));
      }
      return answer(input, init);
    });
    await mountThread([
      { type: "rule", op: "create", id: "allow-maple", seq: 1, updatedAt: ISO, entity: {
        id: "allow-maple", kind: "sender", match: middle.address, destination: "INBOX", enabled: true, createdAt: ISO, updatedAt: ISO,
      } },
      msg("first", 0, { unread: false }),
      msg("middle", 10, { from: middle, unread: false }),
      msg("latest", 20, { subject: "Re: Q3 plan", unread: false }),
    ]);
    await click(within(screen.getByRole("list", { name: "History" })).getByRole("button", { name: /Re: Q[3] plan/ }).parentElement!, "the History row");
    await click(screen.getByRole("button", { name: /Message 2 of 3 from Maple/ }), "the middle letter's square");
    expect(active(/Message 2 of 3 from Maple/)).toBeTruthy();
    const actions = within(screen.getByRole("toolbar", { name: "Actions" }));
    await click(actions.getByRole("button", { name: "More" }), "More");
    const more = within(screen.getByRole("menu", { name: "More" }));
    await click(more.getByRole("menuitem", { name: "Move" }), "Move");
    await click(screen.getByRole("menuitem", { name: "Screened out" }), "Screened out");
    await settle();
    expect(moved).toEqual(["middle"]);
  }, 30_000);
});
