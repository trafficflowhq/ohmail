import { describe, expect, it } from "vitest";
import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal quota alerts", () => {
  it("treats a bandwidth limit exceeded alert as the long provider wait", () => {
    expect(providerRefusal({ serverResponseCode: "ALERT", responseText: "Bandwidth limit exceeded" })).toEqual({
      wait: 900000,
      alert: true,
    });
  });

  it("treats too many open connections as the long provider wait", () => {
    expect(providerRefusal({ code: "NoConnection", reason: "Too many open connections" })).toEqual({
      wait: 900000,
      alert: true,
    });
  });

  it("keeps the qualifier tolerance for connections and refuses unrelated alerts", () => {
    expect(
      providerRefusal({ serverResponseCode: "ALERT", responseText: "Too many\tConcurrent  connections" }),
    ).toEqual({ wait: 900000, alert: true });
    expect(providerRefusal({ serverResponseCode: "ALERT", responseText: "Bandwidth limit increased" })).toBeUndefined();
  });

  it("still knows the plain sentence", () => {
    expect(providerRefusal({ code: "NoConnection", reason: "Too many connections" })).toEqual({ wait: 900000, alert: true });
  });
});