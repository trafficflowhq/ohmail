/**
 * A hidden name from dots: a sender's file name that starts with dots and spaces could hide the saved file.
 * The picker must receive the plain name with the whole leading run of dots and spaces removed, and a name that is
 * only dots and spaces falls back to the usual attachment name.
 */
import { describe, expect, it } from "vitest";
import { cleanFileName } from "../src/shell/file-save";

describe("the picker's name for a dotted letter", () => {
  it("strips the whole leading run of dots and spaces, keeping the rest", () => {
    expect(cleanFileName(".. .Report.pdf")).toBe("Report.pdf");
    expect(cleanFileName(". . . .")).toBe("attachment");
  });

  it("leaves dots and spaces inside the name as they are", () => {
    expect(cleanFileName("April . 2.pdf")).toBe("April . 2.pdf");
  });
});