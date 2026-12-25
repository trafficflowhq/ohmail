import { describe, expect, it } from "vitest";

import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal keeps inner waits", () => {
  it("reports the inner throttle wait instead of the outer floor", () => {
    expect(
      providerRefusal({
        serverResponseCode: "UNAVAILABLE",
        cause: { code: "ETHROTTLE", throttleReset: 92_415 },
      }),
    ).toEqual({ wait: 92_415 });
  });

  it("keeps the quota alert ceiling and flag after an earlier wait hint", () => {
    expect(
      providerRefusal({
        serverResponseCode: "UNAVAILABLE",
        cause: { serverResponseCode: "ALERT", responseText: "Too many simultaneous connections" },
      }),
    ).toEqual({ wait: 900_000, alert: true });
  });

  it("keeps the outer throttle wait when only an inner status matches", () => {
    expect(
      providerRefusal({
        throttleReset: 92_415,
        cause: { serverResponseCode: "LIMIT" },
      }),
    ).toEqual({ wait: 92_415 });
  });
});