/** @vitest-environment jsdom */
/**
 * The tag picker's home for the keys at the seated Ohbox: t pressed from a row of the list gives the keys back
 * to that row; a row gone by the close leaves them on the bar's control; a pointer press keeps them on the bar.
 */
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mailSettings, NO_PANE_PARTS } from "@ohmail/app/mail";
import en from "../../messages/en.json";
import { act, message, mountShell, storeWith, stubDom, unmountAll, waitFor } from "../_draft-shell.js";

/** The window at a width, as today's own narrow rule and the frame's plan both read it. */
function sized(w: number, hgt: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: w });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: hgt });
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: (query: string) => {
      const max = /max-width:\s*([\d.]+)px/.exec(query);
      const min = /min-width:\s*([\d.]+)px/.exec(query);
      const matches = (max === null || w <= Number(max[1])) && (min === null || w >= Number(min[1])) && (max !== null || min !== null);
      return {
        matches, media: query, onchange: null, addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
      };
    },
  });
}

const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role=list] .oh-row-open')];
const letter = (): Element | null => document.querySelector('[role="region"][aria-label="Open message"] article');

beforeEach(() => {
  try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* storage blocked */ }
  stubDom();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  sized(1440, 900);
});
afterEach(async () => {
  await unmountAll();
});

async function key(k: string): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });
}

async function mountSeated(...ids: string[]) {
  const { WEB_PANE_PARTS } = await import("../../app/(product)/mailbox/pane-parts");
  const settings = mailSettings({ ...NO_PANE_PARTS, general: WEB_PANE_PARTS.general });
  await mountShell("#/ohbox", ids.map((id) => message(id)), [], { places: { settings } });
}

describe("the tag picker's keys at the seated Ohbox", () => {
  it("t pressed on a row, a tag chosen, Escape: the keys stand on the row, and j then walks the list", async () => {
    const { WEB_PANE_PARTS } = await import("../../app/(product)/mailbox/pane-parts");
    const settings = mailSettings({ ...NO_PANE_PARTS, general: WEB_PANE_PARTS.general });
    const letters = [message("m1"), message("m2")];
    const store = await storeWith(letters, []);
    await store.applyChanges([{
      type: "tag", op: "create", id: "tg-invoices", seq: 500, updatedAt: "2026-09-27T08:00:00.000Z",
      entity: {
        id: "tg-invoices", name: "Invoices", hue: "moss",
        createdAt: "2026-09-27T08:00:00.000Z", updatedAt: "2026-09-27T08:00:00.000Z",
      },
    }]);
    await mountShell("#/ohbox", letters, [], { places: { settings }, store });
    await waitFor(() => rows().length === 2, "the seated list");
    await act(async () => { rows()[0]!.click(); });
    await waitFor(() => letter() !== null, "the open letter");
    await act(async () => { rows()[0]!.focus(); });
    await key("t");
    expect(screen.getByRole("menu", { name: en.tag.pickerAria })).toBeTruthy();
    await act(async () => { screen.getByRole("menuitemcheckbox", { name: "Invoices" }).click(); });
    await key("Escape");
    expect(document.activeElement).toBe(rows()[0]!);
    const opened = window.location.hash;
    await key("j");
    await waitFor(() => window.location.hash !== opened, "j walks the list to the next letter");
    expect(letter()).not.toBeNull();
  }, 60_000);

  it("the row goes while the picker stands: Escape leaves the keys on the bar's control, not on the page", async () => {
    await mountSeated("m1", "m2");
    await waitFor(() => rows().length === 2, "the seated list");
    await act(async () => { rows()[0]!.click(); });
    await waitFor(() => letter() !== null, "the open letter");
    const bar = within(screen.getByRole("toolbar", { name: "Actions" })).getByRole("button", { name: "More" });
    await act(async () => { rows()[0]!.focus(); });
    await key("t");
    expect(screen.getByRole("menu", { name: en.tag.pickerAria })).toBeTruthy();
    /* The row leaves the page under the open picker; the store way would close the reader too. */
    await act(async () => { rows()[0]!.closest<HTMLElement>("[data-listing]")!.remove(); });
    await key("Escape");
    expect(document.activeElement).toBe(bar);
  }, 60_000);

  it("a pointer press on Tag: the picker opens at the bar, and Escape gives the keys back to the bar's control", async () => {
    await mountSeated("m1", "m2");
    await waitFor(() => rows().length === 2, "the seated list");
    await act(async () => { rows()[0]!.click(); });
    await waitFor(() => letter() !== null, "the open letter");
    const bar = within(screen.getByRole("toolbar", { name: "Actions" })).getByRole("button", { name: "More" });
    await act(async () => { bar.click(); });
    const menu = screen.getByRole("menu", { name: "More" });
    const tagItem = within(menu).getAllByRole("menuitem").find((item) => item.textContent?.trim().startsWith("Tag"));
    expect(tagItem).toBeTruthy();
    await act(async () => { tagItem!.click(); });
    expect(screen.getByRole("menu", { name: en.tag.pickerAria })).toBeTruthy();
    await key("Escape");
    expect(document.activeElement).toBe(bar);
  }, 60_000);
});