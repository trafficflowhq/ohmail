import { describe, expect, it } from "vitest";
import { IMPORT_OPEN_MAX_MS } from "../packages/services/src/search-coverage.js";
import { IMPORT_FLOOR_MAX_MS } from "@ohmail/app-logic/mail-state/mail-state";

/**
 * Search and the client fallback give a fresh connection the same window. The roster's worker
 * progress deadline uses Search's window on the server.
 */
describe("the sync line and search read an unwritten import stamp by one window", () => {
  it("the search coverage window is the sync line's import floor", () => {
    expect(IMPORT_OPEN_MAX_MS).toBe(IMPORT_FLOOR_MAX_MS);
    expect(IMPORT_OPEN_MAX_MS, "a day, the floor's own bound").toBe(86_400_000);
  });
});
