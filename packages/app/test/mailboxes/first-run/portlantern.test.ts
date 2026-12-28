/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import {
  filingElsewhereKey,
  holderSentence,
  phoneHolder,
  readerHolder,
} from "@ohmail/app-logic/reading/reader-holder";
import { holderName } from "@ohmail/app-logic/mailboxes/first-run/rules";
import { connectionName } from "../../../src/calendar/connection-notice.js";

const marks = "\u200b\u2060";
const who = { kind: "local", name: marks, since: "2026-12-01" } as const;
const factsOf = (name: string | null) =>
  ({ mailbox: { organizedBy: { ...who, name } } }) as Parameters<typeof holderName>[0];
const connection = (label: string) =>
  ({ provider: "ics", label, serverHost: "club.example" }) as Parameters<typeof connectionName>[0];

describe("a name of invisible marks", () => {
  it("names no holder on any surface", () => {
    expect(readerHolder(who)).toBe("unnamed");
    expect(phoneHolder({ ...who, kind: "mobile" }, false)?.named).toBe(false);
    expect(filingElsewhereKey(who, "none")).toBe("filingElsewhereUnknown");
    const said = holderSentence({ who, verb: "none" });
    expect(said.key).toBe("readerSinceUnknown");
    expect(said.params.name).toBeUndefined();
    expect(holderName(factsOf(marks))).toBeNull();
    expect(connectionName(connection(marks), (key) => key)).toBe("club.example");
  });

  it("still names a real word between marks", () => {
    const named = " Club\u200bWest ";
    const holder = { ...who, name: named };
    expect(readerHolder(holder)).toBe("named");
    expect(phoneHolder({ ...holder, kind: "mobile" }, false)?.named).toBe(true);
    expect(filingElsewhereKey(holder, "none")).toBe("filingElsewhereLocal");
    expect(holderSentence({ who: holder, verb: "none" }).key).toBe("readerSinceLocal");
    expect(holderName(factsOf(named))).toBe(named);
    expect(connectionName(connection(named), (key) => key)).toBe("Club\u200bWest");
  });
});
