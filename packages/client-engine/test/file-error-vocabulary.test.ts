import { describe, it, expect } from "vitest";
import { attachmentFaultClass } from "../src/attachment-fault.js";

/**
 * An unknown code must not reach into the object prototype: reading BY_CODE with "constructor"
 * or "toString" used to return a function, so the reader got no sentence key at all. Only own
 * entries may name a class.
 */
describe("attachmentFaultClass — unknown codes fall through to the status", () => {
  it.each(["constructor", "toString"] as const)("%s at 502 → ohmail", (code) => {
    expect(attachmentFaultClass(code, 502)).toBe("ohmail");
  });

  it("a named code still wins over the status", () => {
    expect(attachmentFaultClass("mail_server_busy", 502)).toBe("server_busy");
  });
});