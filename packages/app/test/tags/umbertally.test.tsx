/** @vitest-environment jsdom */
/**
 * TAG TOTALS WAIT FOR CATCH-UP: while mail is still arriving, the tag group heading and the rail's tag entry state
 * no total; once the ground has settled, both say it.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineContext } from "@ohmail/app-logic/engine";
import { SYNC_BOOTSTRAPPING } from "@ohmail/app-logic/session/sync-scheduler";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import { letter } from "../reader/support/mail.js";
import { LIST_WORDS, listFrame, listSeat } from "../places/list-seat.js";

const MORE = {
  "tag:t1": { id: "t1", accountId: "acct-1", name: "Invoices", hue: "moss", createdAt: "2026-01-01" },
};
const LETTERS = [letter("a", { labels: ["t1"] })];

/** The frame during catch-up: the sync's bootstrap binding, as the seat's own sync cases use it. */
function catchingUpSeat() {
  const { host } = listFrame({ letters: LETTERS, more: MORE, first: "#/tag", room: "desktop" });
  const binding = { engine: host.engine, demo: false, serverDemo: false, sync: SYNC_BOOTSTRAPPING };
  render(
    <EngineContext.Provider value={binding}>
      <TextProvider locale="en" messages={LIST_WORDS} timeZone="Europe/Zurich">
        <Frame host={host} />
      </TextProvider>
    </EngineContext.Provider>,
  );
}

const places = () => within(screen.getByRole("navigation", { name: "Places" }));

function openTagsGroup(rail: ReturnType<typeof places>) {
  const fold = rail.getByRole("button", { name: "Tags" });
  if (fold.getAttribute("aria-expanded") === "false") fireEvent.click(fold);
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("tag totals during catch-up", () => {
  it("while mail is arriving neither the group heading nor the rail entry states a total", async () => {
    catchingUpSeat();
    const heading = await screen.findByRole("heading", { name: /Invoices/ });
    expect(
      heading.querySelector(".oh-groupheading-count"),
      "no count while the mail has not caught up",
    ).toBeNull();
    const rail = places();
    openTagsGroup(rail);
    const entry = rail.getByRole("button", { name: "Invoices" });
    expect(entry.getAttribute("data-tip"), "the entry says the name alone").toBe("Invoices");
  });

  it("once settled the heading and the rail entry state the total", () => {
    listSeat({ letters: LETTERS, more: MORE, first: "#/tag" });
    const heading = screen.getByRole("heading", { name: /Invoices/ });
    expect(heading.querySelector(".oh-groupheading-count")?.textContent).toBe("1");
    const rail = places();
    openTagsGroup(rail);
    const entry = rail.getByRole("button", { name: "Invoices 1" });
    expect(entry.getAttribute("data-tip")).toBe("Invoices: 1 message");
  });
});
