import { describe, expect, it } from "vitest";
import { NO_DETAILS } from "../../src/mailboxes/connect/refusal.js";
import type { Refusal } from "../../src/mailboxes/connect/types.js";
import { saidOfThrown } from "../../src/mailboxes/first-run/thrown.js";
import { lineOf } from "../../src/mailboxes/pane/lines.js";

const refusalOf = (message: string): Refusal => ({ status: 503, code: null, message, details: NO_DETAILS });

describe("a refusal whose message draws nothing", () => {
  it.each<[string, string]>([
    ["only spaces", "   "],
    ["a zero-width space and a combining mark", "\u200b\u034f"],
  ])("%s is no sentence: setup says the unknown probe", (_what, message) => {
    expect(saidOfThrown(refusalOf(message), false)).toEqual({ ns: "mailboxes", key: "probe_unknown" });
  });

  it.each<[string, string]>([
    ["only spaces", "   "],
    ["a zero-width space and a combining mark", "\u200b\u034f"],
  ])("%s is no sentence: the pane says its own", (_what, message) => {
    expect(lineOf(refusalOf(message))).toEqual({ said: { key: "probe_unknown" } });
  });
});

describe("a refusal with a padded visible message", () => {
  it("keeps the setup sentence exactly", () => {
    expect(saidOfThrown(refusalOf("  Offline  "), false)).toEqual({ server: "  Offline  " });
  });

  it("keeps the pane sentence exactly", () => {
    expect(lineOf(refusalOf("  Offline  "))).toEqual({ server: "  Offline  " });
  });
});
