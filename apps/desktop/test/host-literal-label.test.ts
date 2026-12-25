import { describe, expect, it } from "vitest";

import { hostLabelOf } from "../src/host-label.js";

describe("a bracketed computer name keeps its whole address", () => {
  /* The ordinary shape stops at the first colon, which cuts an IPv6 address short —
     a truncated address is a wrong address. */
  it("a bracketed IPv6 address is the whole address, brackets kept", () => {
    expect(hostLabelOf("https://[2001:db8::4]:8443/")).toBe("[2001:db8::4]");
    expect(hostLabelOf("HTTP://[::1]/x")).toBe("[::1]");
  });

  it("a missing closing bracket is null, never a guess", () => {
    expect(hostLabelOf("https://[2001:db8::4/")).toBeNull();
  });

  it("ordinary host, IPv4 and absent input stay as they were", () => {
    expect(hostLabelOf("https://Example.org:9443/x")).toBe("example.org");
    expect(hostLabelOf("http://192.0.2.1:8080")).toBe("192.0.2.1");
    expect(hostLabelOf(null)).toBeNull();
    expect(hostLabelOf(undefined)).toBeNull();
  });
});