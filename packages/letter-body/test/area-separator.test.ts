import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const found = (text: string) => contactRuns(text).map(({ kind, text, href }) => [kind, text, href]);

it("keeps the one sign a slash or a hyphen puts after the area group", () => {
  for (const [written, shown, href] of [
    ["Tel. (030)/5550123", "(030)/5550123", "tel:0305550123"],
    ["Tel. (030)-5550123", "(030)-5550123", "tel:0305550123"],
    ["Tel. (030) 5550123", "(030) 5550123", "tel:0305550123"],
  ] as const)
    expect(found(written), written).toEqual([["phone", shown, href]]);
});

it("dials the same number whether a space or a sign follows the area group", () => {
  expect(found("+1 (202)-555-0199")).toEqual([["phone", "+1 (202)-555-0199", "tel:+12025550199"]]);
  expect(found("+1 (202) 555-0199")).toEqual([["phone", "+1 (202) 555-0199", "tel:+12025550199"]]);
});