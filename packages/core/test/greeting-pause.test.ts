import { describe, expect, it } from "vitest";

import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal on connection-closed codes", () => {
  it("pauses for a BYE reason that names too many connections", () => {
    for (const code of ["ClosedAfterConnectTLS", "ClosedAfterConnectText"]) {
      expect(providerRefusal({ code, reason: "Too many connections" })).toEqual({ wait: 900_000, alert: true });
    }
  });

  it("leaves a plain closure without a provider reason alone", () => {
    expect(providerRefusal({ code: "ClosedAfterConnectTLS", reason: "Server closed connection" })).toBeUndefined();
  });
});