import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const found = (text: string) => contactRuns(text).map(({ at, kind, text, href }) => [at, kind, text, href]);

it("takes a number that puts a hyphen or a dot before its area group", () => {
  for (const written of ["+1-(202)-555-0199", "+1.(202).555.0199"])
    expect(found(written), written).toEqual([[0, "phone", written, "tel:+12025550199"]]);
});

it("takes two signs before the area group as no number at all", () => {
  expect(found("+1--(202)-555-0199")).toEqual([]);
});