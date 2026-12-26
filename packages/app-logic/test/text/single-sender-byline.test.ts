import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { rowAddress, senderName } from "../../src/text/format.js";

/** A row whose sender name is exactly what the task gives; only from is read here. */
const message = (name: string): EngineMessage =>
  ({ from: { name, address: "sam@example.org" } }) as unknown as EngineMessage;

describe("single sender byline", () => {
  it("says the sender address once when the display name is that address", () => {
    const m = message("sam@example.org");
    expect(senderName(m)).toBe("sam@example.org");
    expect(rowAddress(m)).toBeUndefined();
  });

  it("says the sender address once when the display name is that address quoted", () => {
    const m = message('"sam@example.org"');
    expect(senderName(m)).toBe("sam@example.org");
    expect(rowAddress(m)).toBeUndefined();
  });

  it("keeps a different name's address alongside the sender's own", () => {
    const m = message("other@example.org");
    expect(senderName(m)).toBe("other@example.org");
    expect(rowAddress(m)).toBe("sam@example.org");
  });
});
