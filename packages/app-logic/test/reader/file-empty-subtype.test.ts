import { describe, expect, it } from "vitest";
import { fileLookOf } from "../../src/reader/files-model.js";

/** A type with no subtype after text/ is not text: it saves, it is not offered as a preview. */

describe("a file's tile with a missing subtype", () => {
  it("an empty subtype after text/ is other, whatever the case or the trailing name", () => {
    expect(fileLookOf("text/")).toBe("other");
    expect(fileLookOf("TEXT/")).toBe("other");
    expect(fileLookOf("text/;name=x")).toBe("other");
  });

  it("the valid text range stays text, and the raster and pdf allowlists stay as they are", () => {
    expect(fileLookOf("Text/Plain; charset=utf-8")).toBe("text");
    expect(fileLookOf("text/calendar")).toBe("text");
    expect(fileLookOf("text/x-log")).toBe("text");
    expect(fileLookOf("image/png")).toBe("image");
    expect(fileLookOf("image/svg+xml")).toBe("other");
    expect(fileLookOf("application/pdf")).toBe("pdf");
  });
});
