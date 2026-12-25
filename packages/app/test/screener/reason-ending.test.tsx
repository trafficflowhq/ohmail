/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/** A long unbroken reference must not leave half a character before the ellipsis in the brief. */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const folded = (rationale: string) => {
  const row = sender("lumi", "Lumi Vale", { ai: { dest: "ohbox", confidence: 0.91, rationale } });
  mountPlace(modelOf(asked, { waiting: [row], waitingCount: 1 }), { lang: "en" });
  const region = screen.getByRole("region", { name: "Reading" });
  const details = region.querySelector("details.sc-suggestion");
  expect(details).toBeInstanceOf(HTMLDetailsElement);
  return {
    brief: details!.querySelector(".sc-brief")!.textContent,
    paragraph: details!.querySelector("p")!.textContent,
  };
};

it("keeps a whole character at the end of the folded brief", () => {
  const rationale = "A".repeat(85) + "📦" + "b".repeat(12);
  const { brief, paragraph } = folded(rationale);
  expect(brief).toBe("A".repeat(85) + "…");
  expect(paragraph).toBe(rationale);
});

it("leaves a character that still fits whole", () => {
  const rationale = "A".repeat(84) + "📦" + "b".repeat(12);
  const { brief, paragraph } = folded(rationale);
  expect(brief).toBe("A".repeat(84) + "📦" + "…");
  expect(paragraph).toBe(rationale);
});
