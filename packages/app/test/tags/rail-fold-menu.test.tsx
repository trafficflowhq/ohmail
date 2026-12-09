/** @vitest-environment jsdom */
/**
 * THE TAGS GROUP'S MENU NAMES THE FOLD THE WAY THE FOLD STANDS.
 * Reported: the Tags line's menu says "Open" in both states, and pressing it while the tags are already visible
 * hides them. The line's own press toggles it, so the menu must say what pressing does now: "Open" while shut,
 * "Close" while open. The group is drawn by the shared Tags place (`../../src/tags/TagsRail.tsx`), so the phone's
 * rail answers the same way.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

const at = (id: string, day: number, labels: readonly string[]): EngineMessage =>
  letter(id, {
    subject: `Letter ${id}`,
    date: new Date(Date.UTC(2026, 10, day, 9)).toISOString(),
    arrivedAt: new Date(Date.UTC(2026, 10, day, 9)).toISOString(),
    labels,
    folder: "INBOX" as EngineMessage["folder"],
  });
const TAG = (id: string, name: string) => ({
  id,
  accountId: "acct-1",
  name,
  hue: "moss",
  createdAt: "2026-01-01",
});
const LETTERS = [at("a", 10, ["t1"]), at("b", 11, ["t1"]), at("c", 12, ["t2"])];
const MORE = { "tag:t1": TAG("t1", "Invoices"), "tag:t2": TAG("t2", "Family") };

const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
/** The rail's Tags line, shut or open. */
const tagsLine = (): HTMLElement =>
  within(screen.getByRole("navigation", { name: "Places" })).getByRole("button", { name: "Tags" });
/** Open the Tags line's menu where it stands. */
const tagsMenu = async (line: HTMLElement): Promise<HTMLElement> => {
  await act(async () => {
    fireEvent.contextMenu(line, { clientX: 40, clientY: 40 });
  });
  return screen.getByRole("menu", { name: "Tags" });
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => cleanup());

describe("the Tags group's menu", () => {
  it("says Open while shut, and Close once the tags are visible", async () => {
    listSeat({ letters: LETTERS, more: MORE, first: "#/tag" });
    await settle();
    const line = tagsLine();
    expect(line.getAttribute("aria-expanded")).toBe("false");

    const shutMenu = await tagsMenu(line);
    fireEvent.click(within(shutMenu).getByRole("menuitem", { name: "Open" }));
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(screen.getByRole("navigation", { name: "Places" })).getByRole("button", { name: /Invoices/ }),
    ).toBeTruthy();

    const openMenu = await tagsMenu(line);
    expect(
      within(openMenu).queryByRole("menuitem", { name: "Open" }),
      "the menu still offers Open while open",
    ).toBeNull();
    fireEvent.click(within(openMenu).getByRole("menuitem", { name: "Close" }));
    expect(line.getAttribute("aria-expanded")).toBe("false");
  });
});
