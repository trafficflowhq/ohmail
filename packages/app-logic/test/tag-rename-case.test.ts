/**
 * A tag name is unique against the server's lower-cased name, so the judge must find a duplicate the same way
 * on every device. A device whose default locale lower-cases differently — Turkish has a dotless lower-case I —
 * makes a locale-aware compare miss "invoices" next to a tag already holding "Invoices".
 */
import { describe, expect, it, vi } from "vitest";
import type { TagEntity } from "@ohmail/wire";
import { judgeTagName } from "../src/tags/model.js";

const tags: readonly TagEntity[] = [
  { id: "one", name: "Invoices", hue: "moss" },
  { id: "two", name: "Bills", hue: "moss" },
];

// Saved before the spy, so the spy's stand-in can still lower-case.
const originalLower = String.prototype.toLocaleLowerCase;

// What a Turkish-default device does: every toLocaleLowerCase() call follows the Turkish rules.
function turkishLower(this: string): string {
  return originalLower.call(this, "tr");
}

// Judge under the simulated device; the spy is restored before the answer is asserted.
function judgeUnderTurkishDefault(tagId: string, draft: string) {
  const spy = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(turkishLower);
  try {
    return judgeTagName(tags, tagId, draft);
  } finally {
    spy.mockRestore();
  }
}

describe("the tag name judge under a Turkish-default device", () => {
  it("refuses a name another tag holds even where the locale lower-cases it differently", () => {
    expect(judgeUnderTurkishDefault("two", "invoices")).toEqual({ kind: "taken", name: "Invoices" });
  });

  it("still saves a rename that only changes the case of the tag's own name", () => {
    expect(judgeUnderTurkishDefault("one", "invoices")).toEqual({ kind: "save", name: "invoices" });
  });
});
