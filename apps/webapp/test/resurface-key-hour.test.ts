/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type EnglishCatalogue from "../messages/en.json";
import { act, click, consentTransport, engineOver, msg, setup, shell, storeWith, teardown } from "./_view-shell";

const messages = JSON.parse(readFileSync(resolve(__dirname, "../messages/en.json"), "utf8")) as typeof EnglishCatalogue;
const hour = "14:30";
const state = consentTransport.state;

beforeEach(() => {
  setup();
  vi.stubGlobal("innerWidth", 1440);
  const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...resolvedOptions.call(this), timeZone: "UTC" };
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 8, 16, 10)));
  vi.spyOn(consentTransport, "state").mockImplementation(async () => ({
    ...(await state()),
    resurfaceTime: hour,
  }));
});

afterEach(async () => {
  await teardown();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("TRI-F11 — `b` matches the picker and is reversible", () => {
  it.each(["chooser", "Ohbox shortcut", "standalone reader shortcut", "selection shortcut", "palette"])(
    "the keyboard default IS a picker option — tomorrow, at the hour the strip shows",
    async (control) => {
      const standalone = control === "standalone reader shortcut";
      const first = msg("first", { subject: "First letter", ...(standalone ? { folder: "ohmail/News" } : {}) });
      const second = msg("second", { subject: "Second letter", threadId: "separate" });
      const store = await storeWith([first, second]);
      // An addressed Search reader has no list visit to handle its shortcut.
      const host = await shell(store, engineOver(store), standalone ? "#/search/m/first" : "#/ohbox");
      const selected = control === "selection shortcut" || control === "palette";
      if (selected) {
        for (const name of [/First letter/, /Second letter/]) {
          const row = (await within(host).findByRole("button", { name })).parentElement!;
          const slot = row.closest<HTMLElement>(".oh-row-slot")!;
          await click(within(slot).getByRole("button", { name: new RegExp(`^${messages.ohbox.keyPick}`) }), "select the letter");
        }
        const picked = within(host).getAllByRole("button", { pressed: true }).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!);
        expect(picked.map((row) => row.dataset.id).sort()).toEqual([first.id, second.id]);
      } else if (!standalone) {
        await click((await within(host).findByRole("button", { name: /First letter/ })).parentElement!, "open the first letter");
        await within(host).findByRole("region", { name: "Open message" });
      }

      if (control === "chooser") {
        await click(within(host).getByRole("button", { name: "Later, Park, Resurface" }), "open the filing menu");
        await click(screen.getByRole("menuitemradio", { name: "Resurface" }), "open the chooser");
        expect(screen.getByLabelText<HTMLInputElement>("Time").value).toBe(hour);
        await click(screen.getByRole("menuitem", { name: /^Tomorrow/ }), "choose Tomorrow");
      } else if (control === "palette") {
        await act(async () => { fireEvent.keyDown(document, { key: "k", ctrlKey: true }); });
        const palette = await screen.findByRole("dialog", { name: messages.palette.ariaLabel });
        const offer = within(palette).getByRole("option", {
          name: (name) => name.startsWith(`${messages.palette.resurfaceSel} on `) && name.includes(hour),
        });
        await click(offer, "resurface the selection");
      } else {
        const target = standalone ? await within(host).findByRole("region", { name: "Open message" }) : document;
        await act(async () => { fireEvent.keyDown(target, { key: "b" }); });
      }

      const booked = (id: string) => store.get<EngineMessage>("message", id)?.triage;
      const ids = selected ? [first.id, second.id] : [first.id];
      const tomorrow = new Date(Date.UTC(2026, 8, 17, 14, 30)).toISOString();
      await waitFor(() => expect(ids.map((id) => booked(id)?.state)).toEqual(ids.map(() => "bubbled_up")));
      for (const id of ids) expect(booked(id)?.bubbleUpAt).toBe(tomorrow);
      if (!selected) expect(booked(second.id)?.state).not.toBe("bubbled_up");
    },
  );
});
