import { describe, it, expect } from "vitest";
import { folderNameError } from "../src/types.js";

/**
 * A folder name command must not close on a path that is the mailbox's Sent folder — the server
 * later refuses it (the inventory's Sent exclusion), so the name validator must refuse it too,
 * with the same `reserved` code both catalogues already carry.
 */
describe("folderNameError and the Sent folder", () => {
  it("refuses the complete Sent-shaped paths as reserved", () => {
    for (const path of ["Sent", "INBOX/Gesendete Elemente"]) {
      expect(folderNameError(path), path).toBe("reserved");
    }
  });

  it("admits a Sent-named folder nested under another folder", () => {
    expect(folderNameError("Projects/Sent")).toBeNull();
  });
});