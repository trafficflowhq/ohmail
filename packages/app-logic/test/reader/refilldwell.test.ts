import type { EngineMessage, MessageBody } from "@ohmail/wire";
import { createThreadRead } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { letterReady } from "../../src/reader/body-words.js";

/** A junk husk's letter is not ready while its text is still coming back from Junk. */

const message: EngineMessage = { id: "a", folder: "INBOX", unread: true } as EngineMessage;
const husk = { state: "withheld", withheld: "junk_filed" } as const;
const full = { state: "full" } as const;

const view = { top: 0, bottom: 400 };
const unreadNow = new Set(["a"]);

function panel(ready: boolean) {
  return {
    id: "a",
    height: 120,
    first: { top: 10, bottom: 30 },
    lead: { top: 30, bottom: 90 },
    end: { top: 90, bottom: 90 },
    ready,
  };
}

describe("a letter whose text refills from Junk", () => {
  it("stays unread while the husk loads, reads once the text is full", () => {
    const record = createThreadRead();
    record.enter(0);
    const loading = panel(letterReady(message, husk as MessageBody));
    expect(record.observe([loading], view, unreadNow, 0)).toEqual([]);
    expect(record.observe([loading], view, unreadNow, 700)).toEqual([]);
    const drawn = panel(letterReady(message, full as MessageBody));
    expect(record.observe([drawn], view, unreadNow, 800)).toEqual([]);
    expect(record.observe([drawn], view, unreadNow, 1500)).toEqual(["a"]);
  });

  it("stays ready when the husk stands in the spam pile itself", () => {
    const quarantined = { ...message, folder: "ohmail/Quarantine" };
    expect(letterReady(quarantined, husk as MessageBody)).toBe(true);
  });
});
