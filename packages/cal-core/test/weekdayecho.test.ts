/**
 * A weekly series exported with one of a rule's fields written again in lower case still reads
 * as the same series; the same field written again with a different weekday stays unreadable.
 */
import { describe, expect, it } from "vitest";
import { parseRRule } from "../src/recur/rrule.js";

describe("a rule field written again in lower case", () => {
  const base = "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4";

  it("reads the Monday and Wednesday series with its count", () => {
    const rule = parseRRule(base);
    expect(rule).not.toBeNull();
    expect(rule?.count).toBe(4);
  });

  it("reads the same series when the weekday list is written again in lower case", () => {
    const rule = parseRRule(base);
    expect(rule).not.toBeNull();
    expect(parseRRule(`${base};byday=mo,we`)).toEqual(rule);
  });

  it("reads the same series when the frequency is written again in lower case", () => {
    const rule = parseRRule(base);
    expect(rule).not.toBeNull();
    expect(parseRRule(`${base};freq=weekly`)).toEqual(rule);
  });

  it("refuses the weekday list written again with a different weekday", () => {
    expect(parseRRule(`${base};BYDAY=TU`)).toBeNull();
  });
});
