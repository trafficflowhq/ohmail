/** @vitest-environment jsdom */
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { modelOf, mountPlace, type Asked } from "./screener-world.js";

/**
 * AN EMPTY WAITING COUNT THIS DEVICE WORKED OUT ALONE still says where the count comes from: an offline re-open with an
 * empty local queue answers zero on this device, and a screen reader hears "none counted on this device" on the
 * Waiting section. An unsettled queue says nothing: zero there is not an answer yet.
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

describe("an empty waiting count from this device", () => {
  for (const lang of ["en", "de"] as const) {
    it(`${lang}: a settled empty device count says no one is counted on this device`, () => {
      mountPlace(modelOf(asked, { waitingCount: 0, waitingSource: "device" }), { lang });
      const waiting = within(head("Screener")).getByRole("button", {
        name: lang === "en" ? "Waiting" : "Wartend",
      });
      expect(waiting.getAttribute("aria-description")).toContain(
        lang === "en" ? "none counted on this device" : "keiner auf diesem Gerät gezählt",
      );
    });
  }

  it("an unsettled queue claims no device count", () => {
    mountPlace(modelOf(asked, { waitingCount: 0, waitingSource: "device", queueSettled: false }));
    const waiting = within(head("Screener")).getByRole("button", { name: "Waiting" });
    expect(waiting.getAttribute("aria-description")).toBeNull();
  });
});
