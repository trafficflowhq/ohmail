/**
 * ═══ A ROW WITH NO SUBJECT DRAWS NO BLANK LINE ═════════════════════════════════════════════
 *
 * A message with no subject drew an empty line between the sender and the preview, on every
 * posture. The subject line stands only when it carries the subject or an amount, and the row's
 * spoken name skips the empty subject too (it said "Lukas Meier. . 02:24.").
 */
import { describe, expect, it } from "vitest";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";

describe("the row's spoken name", () => {
  it("skips an empty subject instead of speaking an empty sentence, in both languages", () => {
    expect(EN.mailRowAria("Lukas Meier", "", "02:24", true)).toBe("Lukas Meier. 02:24. Unread.");
    expect(EN.mailRowAria("Lukas Meier", "Dinner", "02:24", false)).toBe("Lukas Meier. Dinner. 02:24.");
    expect(DE.mailRowAria("Lukas Meier", "  ", "02:24", true)).toBe("Lukas Meier. 02:24. Ungelesen.");
  });
});
