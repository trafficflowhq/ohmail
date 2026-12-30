/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storeMessage } from "./_store-fixture.js";
import {
  ISO, act, answerSyncWith, goTo, installShellEnv, mailbox, mountShell, teardownShellEnv, tick,
  liveAccountFetch,
} from "./fixtures/live-walk-shell.js";

const named = "named@example.invalid";
const unnamed = "unnamed@example.invalid";
const rows = [
  storeMessage(0, ISO, {
    id: "named-sender", accountId: "acct_live_1", subject: "Invoice number one",
    from: { name: "Anna Berg", address: named },
  }),
  storeMessage(1, ISO, {
    id: "unnamed-sender", accountId: "acct_live_1", subject: "Invoice number two",
    from: { name: null, address: unnamed },
  }),
];

beforeEach(installShellEnv);
afterEach(teardownShellEnv);

async function results() {
  const creates = rows.map((entity, i) => ({
    type: "message", op: "create", id: entity.id, seq: i + 1, updatedAt: ISO, entity,
  }));
  answerSyncWith(() => Response.json({
    changes: { creates, updates: [], moves: [], deletes: [] },
    cursor: "c2", hasMore: false, serverTime: ISO,
  }));
  const original = globalThis.fetch;
  globalThis.fetch = liveAccountFetch((input, init) => {
    const url = new URL(String(input), "https://harness.invalid");
    if (url.pathname.endsWith("/search")) {
      if (url.search || init?.method !== "POST") throw new Error("Expected a search in the request body");
      const params = new URLSearchParams(JSON.parse(String(init.body)).query);
      const items = params.get("q") === "invoice" ? rows : [];
      return Promise.resolve(Response.json({ items, total: items.length, totalExact: true, ms: 4 }, { headers: { "X-Ohmail-Account": "acct_live_1" } }));
    }
    return original(input, init);
  });
  const host = await mountShell([mailbox({ lastSyncAt: ISO })]);
  await goTo("search");
  const box = within(host).getByRole<HTMLInputElement>("textbox", { name: "Search" });
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(box, "invoice");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await tick(1_000);
  return (id: string) => within(host).getAllByRole("listitem").find((item) => item.dataset.hit === id)!;
}

const press = (button: HTMLElement) => act(async () => { button.click(); });

describe("the sender on a search result", () => {
  it.each([
    ["named-sender", "Anna Berg"],
    ["named-sender", named],
    ["unnamed-sender", unnamed],
  ] as const)("opens %s from %s without opening a contact", async (id, text) => {
    const hit = await results();
    const result = hit(id);
    const sender = within(result).getByText(text, { exact: true });
    expect(sender.closest("a, button")).toBeNull();
    expect(result.querySelector(".oh-row-who")?.contains(sender)).toBe(text !== named);
    await press(sender);
    await tick(50);
    expect(window.location.hash).toContain(`/m/${id}`);
    expect(within(document.body).queryByRole("dialog", { name: /Options for |Screening for / })).toBeNull();
  });

  it("offers Screening on right click without opening the result", async () => {
    const hit = await results();
    const address = within(hit("named-sender")).getByText(named);
    await act(async () => {
      address.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await press(within(document.body).getByRole("menuitem", { name: "Screening" }));
    const card = within(document.body).getByRole("dialog", { name: /Options for |Screening for / });
    expect(card.textContent).toContain(named);
    expect(window.location.hash, "a result opened").toMatch(/^#\/search(?:\?q=invoice)?$/);
  });
});
