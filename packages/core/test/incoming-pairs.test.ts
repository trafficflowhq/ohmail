import { describe, expect, it } from "vitest";
import {
  ingestSubject,
  ingestDisplayName,
  INGEST_SUBJECT_MAX_CHARS,
  INGEST_DISPLAY_NAME_MAX_CHARS,
} from "../src/adapters/imap.js";

// One emoji is two UTF-16 units, so a clamp that slices at the limit can leave
// a lone high surrogate behind.
const emoji = "\u{1f600}";

function fill(k: number): string {
  return "a".repeat(k);
}

function clampCases(label: string, limit: number, apply: (v: string) => string) {
  describe(label, () => {
    it("drops the whole pair when the emoji straddles the limit", () => {
      expect(apply(fill(limit - 1) + emoji + "z")).toBe(fill(limit - 1));
    });
    it("keeps the whole pair when it ends exactly at the limit", () => {
      expect(apply(fill(limit - 2) + emoji + "z")).toBe(fill(limit - 2) + emoji);
    });
    it("clamps a plain value that is one unit too long", () => {
      expect(apply(fill(limit + 1))).toBe(fill(limit));
    });
  });
}

clampCases("ingestSubject", INGEST_SUBJECT_MAX_CHARS, ingestSubject);
clampCases("ingestDisplayName", INGEST_DISPLAY_NAME_MAX_CHARS, ingestDisplayName);

describe("quoted display name", () => {
  it("gives the same cleaned answer as the bare name across the limit", () => {
    const bare = fill(INGEST_DISPLAY_NAME_MAX_CHARS - 1) + emoji + "z";
    expect(ingestDisplayName(`"${bare}"`)).toBe(ingestDisplayName(bare));
  });
});

describe("absent values", () => {
  it("gives an empty subject for null and undefined", () => {
    expect(ingestSubject(null)).toBe("");
    expect(ingestSubject(undefined)).toBe("");
  });
  it("keeps the name absent as null", () => {
    expect(ingestDisplayName(null)).toBeNull();
    expect(ingestDisplayName(undefined)).toBeNull();
  });
});