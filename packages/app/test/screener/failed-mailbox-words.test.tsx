/** @vitest-environment jsdom */
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BESIDE, modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * Two copies of the same weekly update in two mailboxes, both failed the sender check: the row's description names
 * which mailbox each copy sits in, while the visible labels and the button name stay as they are.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(() => {
  forgetQuick();
  cleanup();
});

const waiting = [sender("first", "First sender")];
const letter = { from: waiting[0]!.from, subject: "Weekly update", time: "08:00", own: false } as const;
const wordOf = (id: string) => (id === "work" ? "Work" : id === "home" ? "Home" : null);
const failedRows = (...mailboxIds: string[]) =>
  mailboxIds.map((mailboxId, at) => ({ id: `f${at}`, ...letter, mailboxId }));

function buttons() {
  return within(screen.getByRole("list", { name: "Messages that failed the sender check" })).getAllByRole(
    "button",
    {
      name: /Weekly update$/,
    },
  );
}

describe("the failed copies of one letter", () => {
  it("each copy says which mailbox holds it", () => {
    mountPlace(
      modelOf(asked, {
        waiting,
        waitingCount: 1,
        failedAtGate: failedRows("work", "home") as never,
      }),
      { beside: { ...BESIDE, mailboxWord: (id: string) => wordOf(id) } },
    );
    const rows = buttons();
    expect(rows.map((b) => b.getAttribute("aria-description"))).toEqual([
      "Check failed · Delivered to Work",
      "Check failed · Delivered to Home",
    ]);
  });

  it("a copy whose mailbox has no word says only that the check failed", () => {
    mountPlace(
      modelOf(asked, {
        waiting,
        waitingCount: 1,
        failedAtGate: failedRows("work", "home", "elsewhere") as never,
      }),
      { beside: { ...BESIDE, mailboxWord: (id: string) => wordOf(id) } },
    );
    const rows = buttons();
    expect(rows.map((b) => b.getAttribute("aria-description"))).toEqual([
      "Check failed · Delivered to Work",
      "Check failed · Delivered to Home",
      "Check failed",
    ]);
    const names = rows.map((b) => b.getAttribute("aria-label"));
    expect(names.every((name) => name === names[0])).toBe(true);
  });
});
