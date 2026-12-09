import type { EngineMessage, MessageStateDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  FOLDER_OF_VIEW,
  mutationEffects,
  ohboxRows,
  rowOpenTarget,
  type EntityReader,
} from "@ohmail/client-engine";

/**
 * THE MESSAGE A ROW-OPENED CONVERSATION IS ACTED ON IS THE ROW'S OWN. `a1` is from Lena, unread,
 * with a file; `x2` is newer and is each member the Ohbox does not show as a row member, or our own
 * reply. The row opens at `a1` in every case, and the helper answers `a1` for it — a recomputation
 * over the whole thread answered `x2` (HIGH 1). The opened message stays the
 * target while it is a member, after the open reads it; a Resurfaced row answers its focus.
 */

const SENT = "Sent" as EngineMessage["folder"];
const LENA = { name: "Lena", address: "lena@example.invalid" };
const ME = { name: "Me", address: "me@example.invalid" };

function msg(p: Partial<EngineMessage> & { id: string; at: string }): EngineMessage {
  const { at, ...rest } = p;
  return {
    accountId: "a", mailboxId: "mb", threadId: "T", messageIdHeader: null, subject: "Q3 plan",
    from: LENA, to: [], cc: [], date: at, arrivedAt: at, folder: FOLDER_OF_VIEW.ohbox, snippet: "",
    unread: false, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: at,
    ...rest,
  } as EngineMessage;
}

function readerOf(messages: EngineMessage[]): EntityReader {
  return {
    list: <T,>(type: string) => (type === "message" ? messages : []) as T[],
    get: <T,>(type: string, id: string) => (type === "message" ? messages.find((m) => m.id === id) : undefined) as T | undefined,
    entries: <T,>(type: string) => (type === "message" ? messages : []).map((entity, i) => ({ id: entity.id, entity: entity as T, seq: i })),
    version: () => 1,
  } as unknown as EntityReader;
}

/** What a press on the conversation's row opens: the row's own target, from the rows the Ohbox draws. */
function rowTargetOf(reader: EntityReader, key = "T"): string | null {
  const rows = ohboxRows(reader);
  for (const r of [...rows.resurfaced, ...rows.new, ...rows.earlier]) if (r.key === key) return r.openTarget.id;
  return null;
}

const rowA1 = msg({ id: "a1", at: "2026-09-20T08:00:00.000Z", unread: true, hasAttachments: true, attachmentCount: 1 });
const NEWER = "2026-09-20T09:00:00.000Z";
const laterX2: Record<string, EngineMessage> = {
  "our away answer": msg({ id: "x2", at: NEWER, folder: SENT, from: ME, autoReplyByUs: true }),
  "our calendar acknowledgement": msg({ id: "x2", at: NEWER, folder: SENT, from: ME, itipReplyHeader: true }),
  "our own reply, newer than the unread a1": msg({ id: "x2", at: NEWER, folder: SENT, from: ME }),
  "a stranger's reply held in the Screener": msg({ id: "x2", at: NEWER, folder: FOLDER_OF_VIEW.screener, from: { name: "S", address: "s@elsewhere.invalid" } }),
  "a member filed to Junk": msg({ id: "x2", at: NEWER, folder: FOLDER_OF_VIEW.spam, from: { name: "J", address: "j@elsewhere.invalid" } }),
};

describe("a row-opened conversation acts on the row's own target", () => {
  for (const [label, x2] of Object.entries(laterX2)) {
    it(`${label}: the row opens a1, and a1 is what it acts on`, () => {
      const reader = readerOf([rowA1, x2]);
      expect(rowTargetOf(reader), "the row a press opens").toBe("a1");
      expect(rowOpenTarget(reader, rowA1).id).toBe("a1");
    });
  }

  it("a message the row does not hold, opened as the conversation, gives way to the row's target", () => {
    for (const label of ["our away answer", "our calendar acknowledgement"]) {
      const x2 = laterX2[label]!;
      expect(rowOpenTarget(readerOf([rowA1, x2]), x2).id, label).toBe("a1");
    }
  });

  /**
   * A held message stands in no Ohbox row (its PLACE is the gate or Quarantine), so opened, it is
   * what is acted on — never redirected to a conversation another sender's header threaded it into.
   * MUTATION WATCHED: drop the held arm in `rowOpenTarget` and both answer `a1`.
   */
  it("a held message, opened, is acted on itself", () => {
    for (const label of ["a stranger's reply held in the Screener", "a member filed to Junk"]) {
      const x2 = laterX2[label]!;
      expect(rowOpenTarget(readerOf([rowA1, x2]), x2).id, label).toBe("x2");
      const pin: MessageStateDTO = { messageId: "a1", state: "resurfaced", bubbleUpAt: null, setAt: "2026-09-19T07:00:00.000Z", updatedAt: "2026-09-19T07:00:00.000Z" };
      expect(rowOpenTarget(readerOf([{ ...rowA1, triage: pin }, x2]), x2).id, `${label}, resurfaced`).toBe("x2");
    }
  });

  it("our own reply is a row member: a conversation opened at it is acted on at it", () => {
    const own = laterX2["our own reply, newer than the unread a1"]!;
    expect(rowOpenTarget(readerOf([rowA1, own]), own).id).toBe("x2");
  });

  it("the opened message stays the target after the open reads it, and an older member opened stays itself", () => {
    const a2 = msg({ id: "a2", at: NEWER, unread: true });
    expect(rowTargetOf(readerOf([rowA1, a2])), "before the open").toBe("a2");
    const read = readerOf([rowA1, { ...a2, unread: false }]);
    expect(rowTargetOf(read), "the row's own target stays on its newest while the older a1 waits").toBe("a2");
    expect(rowOpenTarget(read, { ...a2, unread: false }, "a2").id).toBe("a2");
    expect(rowOpenTarget(read, rowA1).id, "an explicit open of the older a1 (search, a URL, a square)").toBe("a1");
  });

  it("a Resurfaced conversation ending in our own reply acts on its focus, the pinned original", () => {
    const pinned: MessageStateDTO = { messageId: "a1", state: "resurfaced", bubbleUpAt: null, setAt: "2026-09-21T07:00:00.000Z", updatedAt: "2026-09-21T07:00:00.000Z" };
    const original = { ...rowA1, unread: false, triage: pinned };
    const reply = msg({ id: "r2", at: NEWER, folder: SENT, from: ME });
    const reader = readerOf([original, reply]);
    expect(rowTargetOf(reader), "the Resurfaced row opens at its focus").toBe("a1");
    expect(rowOpenTarget(reader, original).id).toBe("a1");
  });

  it("CONTROL: the FX06 shape — a read first message and an unread reply with the file — opens at the reply", () => {
    const root = msg({ id: "root", at: "2026-09-20T08:06:00.000Z" });
    const reply = msg({ id: "reply", at: "2026-09-20T08:07:00.000Z", unread: true, hasAttachments: true, attachmentCount: 1 });
    const reader = readerOf([root, reply]);
    expect(rowTargetOf(reader)).toBe("reply");
    expect(rowOpenTarget(reader, reply).id).toBe("reply");
  });

  it("CONTROL: with no row for its conversation, the opened message is the target", () => {
    const junk = msg({ id: "j1", at: NEWER, threadId: "J", folder: FOLDER_OF_VIEW.spam });
    expect(rowOpenTarget(readerOf([rowA1, junk]), junk).id).toBe("j1");
  });
});

/**
 * A CONVERSATION OPENS ON ITS NEWEST (the c3 design): the row stands
 * for its newest letter, read or unread, so an older unread member never pulls the open back to
 * itself. The reopen case: four members, the newest read by the first open, the three before it unread.
 * MUTATION WATCHED: `latestOf(letters)` back in the unread arm answers t3 and l1.
 */
describe("the row opens at its newest letter, read or unread", () => {
  const at = (h: number) => `2026-10-23T0${h}:00:00.000Z`;
  const KAI = { name: "Kai", address: "kai@example.invalid" };

  it("the reopen case: t1-t3 unread, t4 read -> t4", () => {
    const ms = [1, 2, 3, 4].map((i) => msg({ id: `t${i}`, at: at(i), unread: i < 4 }));
    const t4 = ms[3]!;
    const reader = readerOf(ms);
    expect(rowTargetOf(reader)).toBe("t4");
    expect(rowOpenTarget(reader, t4).id).toBe("t4");
  });

  it("an older unread letter, a newer read one and our own reply -> the newer letter", () => {
    const reader = readerOf([
      msg({ id: "l1", at: at(1), unread: true }),
      msg({ id: "l2", at: at(2), from: KAI }),
      msg({ id: "r3", at: at(3), folder: SENT, from: ME }),
    ]);
    expect(rowTargetOf(reader)).toBe("l2");
  });

  it("CONTROL: every member unread -> the newest", () => {
    const ms = [1, 2, 3, 4].map((i) => msg({ id: `t${i}`, at: at(i), unread: true }));
    expect(rowTargetOf(readerOf(ms))).toBe("t4");
  });

  it("CONTROL: an unread letter before our own reply -> the letter", () => {
    const reader = readerOf([msg({ id: "l1", at: at(1), unread: true }), msg({ id: "r2", at: at(2), folder: SENT, from: ME })]);
    expect(rowTargetOf(reader)).toBe("l1");
  });

  it("CONTROL: an unread calendar acknowledgement somebody sent, newest -> the acknowledgement", () => {
    const reader = readerOf([msg({ id: "l1", at: at(1) }), msg({ id: "k2", at: at(2), from: KAI, unread: true, itipReplyHeader: true })]);
    expect(rowTargetOf(reader)).toBe("k2");
  });

  it("CONTROL: our own mail alone -> its newest", () => {
    const reader = readerOf([msg({ id: "o1", at: at(1), folder: SENT, from: ME }), msg({ id: "o2", at: at(2), folder: SENT, from: ME })]);
    expect(rowTargetOf(reader)).toBe("o2");
  });

  it("CONTROL: a Resurfaced row keeps its focus, the pinned member", () => {
    const pin: MessageStateDTO = { messageId: "t1", state: "resurfaced", bubbleUpAt: null, setAt: at(5), updatedAt: at(5) };
    const ms = [msg({ id: "t1", at: at(1), triage: pin }), msg({ id: "r2", at: at(2), folder: SENT, from: ME })];
    expect(rowTargetOf(readerOf(ms))).toBe("t1");
  });
});

/**
 * A LETTER FILED IN AFTER THE CONVERSATION WAS READ is where the row opens: `f2` is older than the read newest `t3`
 * and came into the Ohbox (`filedInAt`) after `t3` was read. Controls: filed in before that read (the c3 reopen
 * shape: the newest), no read known (the newest), the newest unread itself (the newest), two filed letters (the newer).
 * MUTATION WATCHED: drop the filed-since arm in `waitingTarget` and the first case answers `t3`.
 */
describe("a letter filed into a conversation already read", () => {
  const stamp = (h: number, m = 0, s = 0) => new Date(Date.UTC(2026, 11, 7, h, m, s)).toISOString();
  const FIRST_AT = stamp(8);
  const FILED_AT = stamp(9);
  const LAST_AT = stamp(10);
  const READ = stamp(12);
  const DANNY = { name: "Danny", address: "danny@elsewhere.invalid" };
  const t1 = msg({ id: "t1", at: FIRST_AT, lastReadAt: stamp(8, 30) });
  const t3 = msg({ id: "t3", at: LAST_AT, lastReadAt: READ });
  const filed = (filedInAt?: string, id = "f2", at = FILED_AT) =>
    msg({ id, at, from: DANNY, unread: true, ...(filedInAt ? { filedInAt } : {}) });

  it("opens on the filed letter", () => {
    expect(rowTargetOf(readerOf([t1, filed(stamp(18, 23, 8)), t3]))).toBe("f2");
  });

  it("control: filed in before the newest was read opens on the newest", () => {
    expect(rowTargetOf(readerOf([t1, filed(stamp(11)), t3]))).toBe("t3");
  });

  it("keeps the ordinary target when a later read was in another folder", () => {
    const readElsewhere = msg({
      id: "read-elsewhere", at: stamp(7), lastReadAt: stamp(19), folder: FOLDER_OF_VIEW.reads,
    });
    expect(rowTargetOf(readerOf([t1, filed(stamp(18)), t3, readElsewhere]))).toBe("t3");
  });

  it("control: no filing, or no read known, opens on the newest", () => {
    expect(rowTargetOf(readerOf([t1, filed(), t3]))).toBe("t3");
    const unknownRead = msg({ id: "t3", at: LAST_AT, lastReadAt: null });
    const t1Unknown = msg({ id: "t1", at: FIRST_AT, lastReadAt: null });
    expect(rowTargetOf(readerOf([t1Unknown, filed(stamp(18, 23, 8)), unknownRead]))).toBe("t3");
  });

  it("control: the newest unread is where it opens when the filing predates the read", () => {
    const unreadT3 = msg({ id: "t3", at: LAST_AT, unread: true });
    expect(rowTargetOf(readerOf([t1, filed(stamp(8, 15)), unreadT3]))).toBe("t3");
  });

  it("opens on a fresh filing while a newer unread reply waits", () => {
    const reply = msg({ id: "t4", at: stamp(13), unread: true });
    expect(rowTargetOf(readerOf([t1, filed(stamp(18)), t3, reply]))).toBe("f2");
  });

  it("prioritizes the last filing even when it is the older letter", () => {
    const firstFiling = filed(stamp(17), "g2", stamp(9, 30));
    const lastFiling = filed(stamp(18));
    expect(rowTargetOf(readerOf([t1, lastFiling, firstFiling, t3]))).toBe("f2");
  });

  it("two letters filed in since: the newer of them", () => {
    const g = filed(stamp(18, 24), "g2", stamp(9, 30));
    expect(rowTargetOf(readerOf([t1, filed(stamp(18, 23, 8)), g, t3]))).toBe("g2");
  });
});

/**
 * THE ENGINE'S OWN PRESS SAYS IT TOO: a move into the Ohbox paints `filedInAt` at the press, as the server's
 * move-to-INBOX change row will, so a row opened before the echo already lands on the letter. A move elsewhere
 * paints none. MUTATION WATCHED: drop `filedIn` from the move overlay and the first case reads undefined.
 */
describe("a move into the Ohbox paints when it filed the letter", () => {
  const NOW = new Date(Date.UTC(2026, 11, 7, 18, 23, 8));
  const ctx = { now: () => NOW, uuid: () => "u" };
  const held = msg({ id: "h", at: "2026-12-07T09:00:00.000Z", folder: FOLDER_OF_VIEW.screener, unread: true });
  const painted = (folder: string) => {
    const effects = mutationEffects(readerOf([held]), { kind: "move", messageId: "h", folder } as never, ctx);
    return (effects[0]?.entity as EngineMessage | undefined)?.filedInAt;
  };

  it("into the Ohbox: the press's instant", () => {
    expect(painted("INBOX")).toBe(NOW.toISOString());
  });

  it("control: elsewhere, none", () => {
    expect(painted("ohmail/News")).toBeUndefined();
  });
});
