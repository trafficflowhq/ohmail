import { describe, expect, it } from "vitest";
import { mailWidgetFragment } from "../web/src/mail-widget";

describe("the phone widget opens the exact letter chosen", () => {
  it("carries a colon letter ID into the fragment as it stands", () => {
    expect(mailWidgetFragment("r1", "box:42")).toBe("#/ohbox/m/box:42");
    expect(mailWidgetFragment("a1", "box:42")).toBe("#/later/m/box:42");
    expect(mailWidgetFragment("r1", "A_3.z-9")).toBe("#/ohbox/m/A_3.z-9");
  });

  it("keeps list actions free of a letter", () => {
    expect(mailWidgetFragment("reads", "box:42")).toBe("#/reads");
    expect(mailWidgetFragment("ohbox")).toBe("#/ohbox");
    expect(mailWidgetFragment("screener")).toBe("#/screener");
    expect(mailWidgetFragment("receipts")).toBe("#/receipts");
    expect(mailWidgetFragment("later")).toBe("#/later");
  });

  it("refuses letters outside the plain alphabet and length cap", () => {
    expect(mailWidgetFragment("r1")).toBeNull();
    expect(mailWidgetFragment("r1", "")).toBeNull();
    expect(mailWidgetFragment("r1", "box/42")).toBeNull();
    expect(mailWidgetFragment("r1", "box%42")).toBeNull();
    expect(mailWidgetFragment("r1", "box?42")).toBeNull();
    expect(mailWidgetFragment("r1", "a".repeat(129))).toBeNull();
    expect(mailWidgetFragment("r1", "b".repeat(128))).toBe(`#/ohbox/m/${"b".repeat(128)}`);
  });
});