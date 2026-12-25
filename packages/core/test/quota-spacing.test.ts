import { describe, expect, it } from "vitest";

import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal", () => {
  it("pauses fifteen minutes for connection-limit alerts with extra spaces", () => {
    expect(providerRefusal({ serverResponseCode: "ALERT", responseText: "Too many  simultaneous connections" })).toEqual({
      wait: 900_000,
      alert: true,
    });
    expect(
      providerRefusal({ serverResponseCode: "ALERT", responseText: "Exceeded\tbandwidth" }),
    ).toEqual({ wait: 900_000, alert: true });
    expect(providerRefusal({ cause: { code: "NoConnection", reason: "Bandwidth   limits" } })).toEqual({
      wait: 900_000,
      alert: true,
    });
  });

  it("leaves other alerts and statuses alone", () => {
    expect(providerRefusal({ serverResponseCode: "ALERT", responseText: "Server will restart for maintenance" })).toBeUndefined();
    expect(providerRefusal({ responseText: "Too many  simultaneous connections" })).toBeUndefined();
    expect(providerRefusal({ serverResponseCode: "LIMIT" })).toEqual({ wait: 5_000 });
  });
});