/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { modelOf, mountPlace, sender } from "./screener-world.js";

afterEach(cleanup);
const alex = ["alex", "studio.example"].join("@");
function open(lang: "en" | "de", pair: boolean) {
  const decide = vi.fn();
  const row = sender("share", "Alex", {
    from: {
      name: "Alex",
      address: (pair ? ["no-reply", "dropbox.com"] : ["message", "adobe.com"]).join("@"),
    },
    share: pair ? { service: "Dropbox", address: alex, written: true } : { service: "Adobe Acrobat" },
  });
  mountPlace(modelOf({ flushes: 0 }, { waiting: [row], waitingCount: 1, decide }), { lang });
  fireEvent.keyDown(document.body, { key: "s" });
  const card = within(screen.getByRole("dialog"));
  expect(card.queryByRole("radio")).toBeNull();
  expect(card.queryByRole("switch")).toBeNull();
  return { card, decide };
}
it.each(["en", "de"] as const)("offers one explicit pair decision in %s", (lang) => {
  const { card, decide } = open(lang, true);
  expect(card.getByText(lang === "en" ? /written to/i : /geschrieben/i)).toBeTruthy();
  const always = (lang === "en" ? "Always from " : "Immer von ") + alex + " (Dropbox)";
  fireEvent.click(card.getByRole("button", { name: always }));
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({ id: "share" }),
    "ohbox",
    expect.objectContaining({ alwaysFrom: alex, scope: "sender" }),
  );
});
it.each(["en", "de"] as const)("offers only letter decisions on an unverified share in %s", (lang) => {
  const { card, decide } = open(lang, false);
  expect(
    card.getByText(lang === "en" ? /Sent through Adobe Acrobat/ : /Über Adobe Acrobat gesendet/),
  ).toBeTruthy();
  expect(card.queryByText(/Always|Immer/)).toBeNull();
  fireEvent.click(
    card.getByRole("button", { name: lang === "en" ? "Let in this letter" : "Diese Mail hereinlassen" }),
  );
  expect(decide.mock.calls[0]?.[2].alwaysFrom).toBeUndefined();
  expect(decide).toHaveBeenCalledTimes(1);
});

it("offers the choice beside the waiting letter without requiring a menu", () => {
  const decide = vi.fn();
  const row = sender("share", "Alex", {
    from: { name: "Alex", address: ["no-reply", "dropbox.com"].join("@") },
    share: { service: "Dropbox", address: alex, written: false },
  });
  mountPlace(modelOf({ flushes: 0 }, { waiting: [row], waitingCount: 1, decide }));
  expect(screen.getByText(/Dropbox says this file is from/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Always from " + alex + " (Dropbox)" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Let in this letter" }));
  expect(decide.mock.calls[0]?.[2].alwaysFrom).toBeUndefined();
  expect(decide).toHaveBeenCalledTimes(1);
});

it("names the service and the address together in Settings and offers only revocation", async () => {
  const { ruleSentence, changePlaces } = await import("@ohmail/app-logic/press/rule-list");
  const rule = { kind: "share", match: "wetransfer:" + alex, destination: "INBOX" } as Parameters<
    typeof ruleSentence
  >[0];
  expect(ruleSentence(rule, (_, values) => String(values?.match))).toBe(alex + " (WeTransfer)");
  expect(changePlaces(rule)).toEqual([]);
});

it.each([
  ["en", "Screen out this letter", "screened"],
  ["en", "Spam this letter", "spam"],
  ["de", "Diese Mail aussortieren", "screened"],
  ["de", "Diese Mail als Spam markieren", "spam"],
] as const)("offers %s %s in one press on the card and the panel", (lang, name, dest) => {
  for (const pair of [false, true]) {
    const { card, decide } = open(lang, pair);
    fireEvent.click(card.getByRole("button", { name }));
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ id: "share" }),
      dest,
      expect.objectContaining({ scope: "sender", applyRetro: false }),
    );
    expect(decide.mock.calls[0]?.[2].alwaysFrom).toBeUndefined();
    cleanup();
    const row = sender("share", "Alex", {
      from: { name: "Alex via Adobe Acrobat", address: ["message", "adobe.com"].join("@") },
      share: { service: "Adobe Acrobat" },
    });
    const panel = vi.fn();
    mountPlace(modelOf({ flushes: 0 }, { waiting: [row], waitingCount: 1, decide: panel }), { lang });
    fireEvent.click(screen.getByRole("button", { name }));
    expect(panel).toHaveBeenCalledTimes(1);
    expect(panel.mock.calls[0]?.[1]).toBe(dest);
    cleanup();
  }
});
