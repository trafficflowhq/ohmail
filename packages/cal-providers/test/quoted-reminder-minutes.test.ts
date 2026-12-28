/**
 * Outlook and Google sometimes quote the reminder minutes ("15", "0") instead of writing a number;
 * the shared reader must take a quoted integer whole as the reminder the number gives.
 */
import { describe, expect, it } from "vitest";
import { reminderOf } from "../src/json-answers.js";

const trigger = (alarm: ReturnType<typeof reminderOf>): string => {
  if (alarm === null) throw new Error("no alarm was made");
  const line = alarm.properties.find((p) => p.name === "TRIGGER");
  if (line === undefined) throw new Error("no trigger line");
  return line.value;
};

describe("quoted reminder minutes", () => {
  it("reads a quoted whole number as the same alarm as the number", () => {
    const fromNumber = reminderOf(15);
    const quoted = reminderOf("15");
    expect(quoted).toEqual(fromNumber);
    expect(trigger(quoted)).toBe(`-PT${15}M`);
  });

  it("reads a quoted zero as a trigger at the start", () => {
    expect(trigger(reminderOf("0"))).toBe(`PT${0}S`);
  });

  it("still refuses a fraction written as a quote", () => {
    expect(reminderOf("15.5")).toBeNull();
  });
});
