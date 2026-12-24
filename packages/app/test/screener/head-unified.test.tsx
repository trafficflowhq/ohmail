/** @vitest-environment jsdom */
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BESIDE, modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * THE SCREENER IS HEADED AS EVERY LIST IS: its name, its three sections, then its field. No status line stands under
 * the name, in any state of Waiting, in either language, on a window or a phone; what such a line said is said where
 * it belongs: the empty section says nobody waits or why nothing is screened, and a count this device worked out alone
 * says so on its own section.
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

const head = (title: string) => screen.getByRole("heading", { name: title }).closest("header")!;
/** What the head says between its name and its field: the name's line, the sections, the field, and nothing else. */
const lines = (header: HTMLElement) =>
  [...header.querySelectorAll(".oh-listhead-meta")].map((p) => p.textContent);

const NOT_YET = {
  ...BESIDE,
  facts: {
    ...BESIDE.facts,
    notOrganizingYet: { every: true, mailboxes: [{ id: "mb-1", address: "family@example.test" }] },
  },
} as typeof BESIDE;
const HANDED_BACK = {
  ...BESIDE,
  facts: {
    ...BESIDE.facts,
    notOrganizingYet: {
      every: true,
      mailboxes: [{ id: "mb-1", address: "family@example.test", why: "handed_back" }],
    },
  },
} as typeof BESIDE;

describe("the Screener's head", () => {
  for (const lang of ["en", "de"] as const) {
    for (const room of ["desktop", "phone"] as const) {
      it(`${lang}, ${room}: nobody waiting, the head is the name, the sections and the field, with no "all clear"`, () => {
        mountPlace(modelOf(asked), { lang, room });
        const header = head("Screener");
        expect(lines(header)).toEqual([]);
        expect(header.textContent).not.toMatch(/all clear|alles klar/i);
        expect(within(header).getByRole("group")).toBeTruthy();
        expect(within(header).getByRole("textbox")).toBeTruthy();
        const said = lang === "en" ? "No one’s waiting" : "Es wartet niemand";
        expect(document.body.textContent).toContain(said);
      });
    }
  }

  it("a mailbox nothing organizes yet is said by the empty section, never under the name", () => {
    mountPlace(modelOf(asked), { beside: NOT_YET });
    const header = head("Screener");
    expect(lines(header)).toEqual([]);
    expect(header.textContent).not.toMatch(/not organizing/i);
    expect(document.body.textContent).toContain("Not organizing yet");
  });

  it("a handed-back mailbox is said by the empty section, never under the name", () => {
    mountPlace(modelOf(asked), { beside: HANDED_BACK });
    const header = head("Screener");
    expect(lines(header)).toEqual([]);
    expect(header.textContent).not.toMatch(/handed back/i);
    expect(document.body.textContent).toContain("family@example.test is handed back");
  });

  it("a count this device worked out alone says so on Waiting, and nothing stands under the name", () => {
    mountPlace(
      modelOf(asked, {
        waiting: [sender("lena", "Lena Hart"), sender("ben", "Ben Kiln")],
        waitingCount: 2,
        waitingSource: "device",
      }),
    );
    const header = head("Screener");
    expect(lines(header)).toEqual([]);
    const waiting = within(header).getByRole("button", { name: "Waiting 2" });
    expect(waiting.getAttribute("data-tip")).toBe("2 first-time senders waiting, counted on this device");
  });

  it("CONTROL: a count from the store says only how many wait", () => {
    mountPlace(modelOf(asked, { waiting: [sender("lena", "Lena Hart")], waitingCount: 1 }));
    const waiting = within(head("Screener")).getByRole("button", { name: "Waiting 1" });
    expect(waiting.getAttribute("data-tip")).toBe("1 first-time sender waiting");
  });
});
