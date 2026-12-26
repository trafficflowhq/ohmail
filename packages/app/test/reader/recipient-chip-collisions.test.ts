import { describe, expect, it } from "vitest";

import { firstNames } from "../../src/reader/head-names.js";

describe("firstNames keeps distinguishable recipients apart in a narrow head", () => {
  it("keeps whole the names of two people a folded key cannot tell apart", () => {
    const names = ["René Blanc", "RENE\u0301 Sommer", "René Blanc"];
    expect(names.map(firstNames(names))).toEqual(names);
  });

  it("keeps a quoted mailbox whole and counts case-folded spellings together", () => {
    const names = ['"Blue Team"@example.org', "Mara West", "MARA West", null];
    expect(names.map(firstNames(names))).toEqual(['"Blue Team"@example.org', "Mara", "MARA", null]);
  });
});
