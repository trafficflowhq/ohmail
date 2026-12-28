import { describe, expect, it } from "vitest";
import { SearchService } from "../src/search-service.js";

/**
 * An archive file name whose extension mixes digits and letters (`photos.7z`, `part.3mf`) must be
 * read as a file name, so the attachments lookup runs even when the search document predates the file.
 */
describe("archive extensions still look like a file name", () => {
  it("an extension of digits then letters is a file name", () => {
    for (const q of ["photos.7z", "part.3mf"]) {
      expect(SearchService.fileNameShaped(q), q).toBe(true);
    }
  });

  it("a version number after the dot stays not a file name", () => {
    expect(SearchService.fileNameShaped("v1.2")).toBe(false);
  });
});