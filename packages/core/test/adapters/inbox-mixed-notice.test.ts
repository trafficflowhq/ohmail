import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderChangeGate, type FolderWatchEvent } from "../../src/adapters/imap-notify.js";

describe("an INBOX delivery that leaves the count unchanged", () => {
  let events: FolderWatchEvent[];
  let changes: number;
  const gate = () => new FolderChangeGate({
    ignore: () => false,
    ownWrite: () => false,
    onChange: () => { changes++; },
    onEvent: (event) => { events.push(event); },
  });
  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    changes = 0;
  });
  afterEach(() => { vi.useRealTimers(); });

  it("asks for a visit when UIDNEXT grows but the count holds", () => {
    const g = gate();
    g.seed({ path: "INBOX", messages: 4, uidNext: 10, uidValidity: "1" });
    g.notice({ path: "INBOX", messages: 4, uidNext: 11 });
    expect(events).toEqual(["notice", "change"]);
    vi.advanceTimersByTime(150);
    expect(changes).toBe(1);
  });

  it("asks for a visit when UIDNEXT grows while the count shrinks", () => {
    const g = gate();
    g.seed({ path: "INBOX", messages: 4, uidNext: 10, uidValidity: "1" });
    g.notice({ path: "INBOX", messages: 3, uidNext: 11 });
    expect(events).toEqual(["notice", "change"]);
    vi.advanceTimersByTime(150);
    expect(changes).toBe(1);
  });

  it("still leaves a growing count's arrival to IDLE", () => {
    const g = gate();
    g.seed({ path: "INBOX", messages: 4, uidNext: 10, uidValidity: "1" });
    g.notice({ path: "INBOX", messages: 5, uidNext: 11 });
    expect(events).toEqual(["notice", "arrival"]);
    vi.advanceTimersByTime(150);
    expect(changes).toBe(0);
  });
});