import { describe, expect, it } from "vitest";
import { NO_DETAILS } from "../../../src/mailboxes/connect/refusal.js";
import type { Refusal } from "../../../src/mailboxes/connect/types.js";
import { lineOf } from "../../../src/mailboxes/pane/lines.js";

/**
 * A refusal whose server sentence is only spaces has no words to say, so the pane's own sentence must stand.
 */
const refusalOf = (message: string): Refusal => ({ status: 503, code: null, message, details: NO_DETAILS });

describe("lineOf", () => {
  it.each<[string, string]>([
    ["empty", ""],
    ["three spaces", "   "],
    ["a tab and a no-break space", "\t\u00A0"],
  ])("says the pane's own when the server sentence is %s only", (_what, message) => {
    expect(lineOf(refusalOf(message))).toEqual({ said: { key: "probe_unknown" } });
  });

  it("keeps a padded sentence exactly", () => {
    expect(lineOf(refusalOf("  the server said no  "))).toEqual({ server: "  the server said no  " });
  });

  it("keeps a two-line sentence exactly", () => {
    expect(lineOf(refusalOf("first line\nsecond line"))).toEqual({ server: "first line\nsecond line" });
  });
});
