import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderChangeGate, parseStatusNotice, type FolderWatchEvent } from "../../src/adapters/imap-notify.js";
import { decodeMailboxName, reportFolderWrites } from "../../src/adapters/imap.js";

const atom = (value: string) => ({ type: "ATOM", value });
const status = (name: string, ...pairs: Array<[string, string]>) =>
  [atom(name), pairs.flatMap(([k, v]) => [atom(k), atom(v)])];

describe("an unsolicited STATUS, read", () => {
  it("keeps the four state items and decodes a modified UTF-7 name", () => {
    expect(parseStatusNotice(status("Entw&APw-rfe", ["MESSAGES", "3"], ["UIDNEXT", "9"], ["UNSEEN", "1"],
      ["UIDVALIDITY", "1797799592"], ["HIGHESTMODSEQ", "18446744073709551615"]), false)).toEqual({
      path: "Entwürfe", messages: 3, uidNext: 9, uidValidity: "1797799592", highestModseq: "18446744073709551615",
    });
    expect(parseStatusNotice(status("Archive", ["HIGHESTMODSEQ", "5"]), false)).toEqual({ path: "Archive", highestModseq: "5" });
  });

  it("leaves a UTF-8 session's names alone and refuses what is not a STATUS", () => {
    expect(parseStatusNotice(status("R&D"), true)).toEqual({ path: "R&D" });
    expect(decodeMailboxName("R&-D", false)).toBe("R&D");
    expect(decodeMailboxName("&ZeVnLIqe-", false)).toBe("日本語");
    expect(parseStatusNotice([atom("Work")], false)).toBeUndefined();
    expect(parseStatusNotice("Work", false)).toBeUndefined();
    expect(parseStatusNotice(status("Work", ["MESSAGES", "-1"], ["UIDNEXT", "x"]), false)).toEqual({ path: "Work" });
  });
});

describe("which notices ask for a visit", () => {
  let events: FolderWatchEvent[];
  let changes: number;
  let writes: Map<string, number>;
  const gate = (o: Partial<ConstructorParameters<typeof FolderChangeGate>[0]> = {}) => new FolderChangeGate({
    ignore: (path) => path === "ohmail/_meta",
    ownWrite: (path, at) => at - (writes.get(path) ?? -Infinity) <= 5_000,
    onChange: () => { changes++; },
    onEvent: (event) => { events.push(event); },
    ...o,
  });
  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    changes = 0;
    writes = new Map();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("asks for a flag, a delivery and a move elsewhere, once per burst", () => {
    const g = gate();
    g.seed({ path: "Work", messages: 2, uidNext: 3, uidValidity: "7", highestModseq: "4" });
    g.notice({ path: "Work", highestModseq: "5" });
    g.notice({ path: "Archive", messages: 1, uidNext: 2, highestModseq: "2" });
    g.notice({ path: "Work", messages: 1, uidNext: 3, highestModseq: "6" });
    expect(changes).toBe(0);
    vi.advanceTimersByTime(150);
    expect(changes).toBe(1);
    expect(events.filter((e) => e === "change")).toHaveLength(3);
  });

  it("leaves an INBOX arrival to IDLE but asks for an INBOX flag or expunge", () => {
    const g = gate();
    g.seed({ path: "INBOX", messages: 4, uidNext: 10, uidValidity: "1", highestModseq: "30" });
    g.notice({ path: "INBOX", messages: 5, uidNext: 11, highestModseq: "31" });
    vi.advanceTimersByTime(1_000);
    expect(events).toEqual(["notice", "arrival"]);
    expect(changes).toBe(0);
    g.notice({ path: "INBOX", highestModseq: "32" });
    g.notice({ path: "inbox", messages: 4, uidNext: 11, highestModseq: "33" });
    vi.advanceTimersByTime(150);
    expect(events.slice(2)).toEqual(["notice", "change", "notice", "change"]);
    expect(changes).toBe(1);
  });

  it("asks for a visit when INBOX is recreated even if its next uid grew", () => {
    const g = gate();
    g.seed({ path: "INBOX", uidNext: 10, uidValidity: "7" });
    g.notice({ path: "INBOX", uidNext: 20, uidValidity: "8" });
    vi.advanceTimersByTime(150);
    expect(changes).toBe(1);
    g.notice({ path: "INBOX", uidNext: 21, uidValidity: "8" });
    expect(events).toEqual(["notice", "change", "notice", "arrival"]);
  });

  it("hears its own writes, the record folder and restated folders as nothing", () => {
    const g = gate();
    g.seed({ path: "Sent", messages: 1, uidNext: 2, uidValidity: "3", highestModseq: "2" });
    writes.set("ohmail/Screener", Date.now());
    g.notice({ path: "ohmail/Screener", messages: 1, uidNext: 2, highestModseq: "9" });
    g.notice({ path: "ohmail/_meta", messages: 2, uidNext: 40, highestModseq: "80" });
    g.notice({ path: "Sent", messages: 1, uidNext: 2, uidValidity: "3", highestModseq: "2" });
    vi.advanceTimersByTime(10_000);
    expect(events).toEqual(["notice", "echo", "notice", "ignored", "notice", "same"]);
    expect(changes).toBe(0);
    // Once the echo window has passed, the same folder is another device's again.
    g.notice({ path: "ohmail/Screener", highestModseq: "10" });
    vi.advanceTimersByTime(150);
    expect(changes).toBe(1);
  });

  it("paces a folder that never stops changing to one visit per refill, and never drops the last change", () => {
    const g = gate({ burst: 2, refillMs: 3_000 });
    let modseq = 1;
    const tick = () => g.notice({ path: "Lists", highestModseq: String(++modseq) });
    for (let second = 0; second < 30; second++) {
      tick();
      vi.advanceTimersByTime(1_000);
    }
    // Two at once, then one per three seconds: 2 + floor(29.85 / 3).
    expect(changes).toBe(11);
    expect(events).toContain("capped");
    vi.advanceTimersByTime(3_000);
    expect(changes).toBe(12);
    vi.advanceTimersByTime(60_000);
    expect(changes).toBe(12);
  });

  it("forgets a closed gate's pending change", () => {
    const g = gate();
    g.notice({ path: "Work", highestModseq: "2" });
    g.close();
    vi.advanceTimersByTime(1_000);
    g.notice({ path: "Work", highestModseq: "3" });
    vi.advanceTimersByTime(1_000);
    expect(changes).toBe(0);
  });
});

describe("the write report of the mailbox connection", () => {
  it("names the APPEND target, the MOVE source and destination, and the STORE folder, once per command", () => {
    const sent: string[] = [];
    const client = {
      enabled: new Set<string>(),
      mailbox: { path: "INBOX" },
      currentRequest: false as false | { tag: string; command: string; attributes: unknown[] },
      write(data: unknown) { sent.push(String(data)); },
    };
    const paths: string[] = [];
    reportFolderWrites(client, (path) => paths.push(path));
    const send = (tag: string, command: string, attributes: unknown[], chunks = 1) => {
      client.currentRequest = { tag, command, attributes };
      for (let i = 0; i < chunks; i++) client.write(`${tag} chunk ${i}`);
    };
    send("1", "APPEND", [atom("Entw&APw-rfe"), { type: "LITERAL", value: "x" }], 2);
    send("2", "UID MOVE", [{ type: "SEQUENCE", value: "4" }, atom("ohmail/Screener")]);
    send("3", "UID STORE", [{ type: "SEQUENCE", value: "4" }, atom("+FLAGS")]);
    send("4", "UID FETCH", [{ type: "SEQUENCE", value: "4" }]);
    send("5", "COPY", [{ type: "SEQUENCE", value: "1" }, atom("Archive")]);
    client.mailbox = { path: "Work" };
    send("6", "EXPUNGE", []);
    expect(paths).toEqual(["Entwürfe", "ohmail/Screener", "INBOX", "INBOX", "Archive", "Work"]);
    expect(sent).toHaveLength(7);
  });
});
