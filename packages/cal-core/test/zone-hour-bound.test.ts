import { describe, expect, it } from "vitest";
import { parseUtcOffset } from "../src/ical/values.js";

describe("parseUtcOffset hour bounds", () => {
  it("refuses an hour past the two-digit clock range", () => {
    expect(parseUtcOffset("+2400")).toBeNull();
    expect(parseUtcOffset("-240000")).toBeNull();
    expect(parseUtcOffset("+2501")).toBeNull();
    expect(parseUtcOffset("-9900")).toBeNull();
    expect(parseUtcOffset("+995959")).toBeNull();
  });

  it("refuses minute and second fields past fifty-nine", () => {
    expect(parseUtcOffset("+2360")).toBeNull();
    expect(parseUtcOffset("-015960")).toBeNull();
  });

  it("reads offsets inside the range, signed, with optional seconds and padded spaces", () => {
    expect(parseUtcOffset("+235959")).toBe(86399);
    expect(parseUtcOffset("-2359")).toBe(-86340);
    expect(parseUtcOffset("+003408")).toBe(2048);
    expect(parseUtcOffset("+0000")).toBe(0);
    expect(parseUtcOffset(" -0530 ")).toBe(-19800);
  });
});
