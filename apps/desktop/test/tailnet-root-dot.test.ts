import { describe, expect, it } from "vitest";

import { hostLabelOf } from "../src/host-label.js";

/**
 * THE SAME MACHINE UNDER TWO SPELLINGS. A complete DNS name may carry its root dot
 * (`desk.team.ts.net.`); without it, the rail shows `desk` and with it the whole suffix, so the
 * same configured desktop reads as two machines. The dot must not reach the display label.
 */
describe("a tailnet name with its root dot names the same desktop", () => {
  it("both spellings of the full tailnet name give the machine's own label", () => {
    expect(hostLabelOf("https://Desk.Team.TS.NET.:8443/")).toBe("desk");
    expect(hostLabelOf("https://desk.team.ts.net")).toBe("desk");
  });

  it("a non-tailnet name keeps its trailing dot, and an address stays an address", () => {
    expect(hostLabelOf("https://Desk.Example.org.:8443/")).toBe("desk.example.org.");
    expect(hostLabelOf("https://192.0.2.1:8443/")).toBe("192.0.2.1");
  });

  it("an empty first label is null, never the empty string", () => {
    expect(hostLabelOf("https://.ts.net.")).toBeNull();
    expect(hostLabelOf("https://.ts.net")).toBeNull();
  });
});