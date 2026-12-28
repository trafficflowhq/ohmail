/**
 * A switch link on an app that already runs must leave the page where it stands: warm (initial false) it is answered
 * with the empty string, so the router is never handed another navigation; only a cold launch lands at the root.
 */
import { describe, expect, it } from "vitest";
import { redirectSystemPath } from "../app/+native-intent";

describe("a switch link while the app is already open", () => {
  for (const path of ["https://ohcal.app/switch#v=1&k=open&p=last", "ohmail://switch-preview", "/switch"]) {
    it(`stays put when warm and goes to the root when cold: ${path}`, () => {
      expect(redirectSystemPath({ path, initial: false }), path).toBe("");
      expect(redirectSystemPath({ path, initial: true }), path).toBe("/");
    });
  }

  it("keeps an ordinary link untouched on a warm navigation", () => {
    expect(redirectSystemPath({ path: "/message/42", initial: false })).toBe("/message/42");
  });
});