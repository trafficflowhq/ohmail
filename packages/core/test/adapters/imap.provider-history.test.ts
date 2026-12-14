import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { ImapAdapter, parseRef } from "../../src/adapters/imap.js";
import { HISTORY_DAILY_BYTES, providerRefusal, type HistoryPace, type ImapHistoryState } from "../../src/adapters/imap-history.js";
import type { ChangeBatch, ImapAdapterOpts, ImapCursor, KnownEntry, NativeLocator } from "../../src/adapters/imap-types.js";

const source = Buffer.from("Message-ID: <fixture>\r\n\r\nhello");

function fixture(
  folderUids: Record<string, number[]>,
  gmail = false,
  options: {
    host?: string;
    refuseSelect?: (path: string) => void;
    size?: number;
    header?: Buffer;
    now?: number;
    historyStore?: ImapAdapterOpts["historyStore"];
    bodies?: Map<number, Buffer>;
    sharedBody?: Buffer;
    sizes?: Map<number, number>;
    maxBatchMessages?: number;
    sentFolder?: string;
    receivedDates?: Map<number, Date>;
    emailIds?: Readonly<Record<string, string>>;
    onConnectionError?: (error: unknown) => void;
  } = {},
) {
  const calls: Array<{ folder: string; set: string | number[]; kind: string; count: number; since?: bigint }> = [];
  const seen = new Set<number>();
  const attachmentHeavy = new Set<number>();
  const fileSize = 320 * 1024;
  const text = Buffer.from("Message text");
  const structure = {
    type: "multipart/mixed",
    childNodes: [
      { type: "text/plain", size: text.length },
      {
        type: "application/octet-stream",
        size: fileSize,
        disposition: "attachment",
        dispositionParameters: { filename: "fixture.bin" },
      },
    ],
  };
  let bodyDelay = 0;
  let failure: Error | undefined;
  let now = options.now ?? Date.now();
  const detail: Array<Record<string, unknown>> = [];
  function selected(path: string) {
    const uids = folderUids[path] ?? [];
    return {
      path,
      uidValidity: 17n,
      uidNext: (uids.at(-1) ?? 0) + 1,
      exists: uids.length,
      highestModseq: 23n,
    };
  }
  const client = Object.assign(new EventEmitter(), {
    byeReason: "",
    capabilities: new Map(gmail ? [["CONDSTORE", true]] : []),
    mailbox: selected("INBOX"),
    async list() {
      return Object.keys(folderUids).map((path) => ({
        path, name: path, delimiter: "/", flags: new Set(), ...(path === options.sentFolder ? { specialUse: "\\Sent" } : {}),
      }));
    },
    async search(query: { uid?: string }) {
      const folder = this.mailbox.path;
      const [start, end] = (query.uid ?? "1:*").split(":");
      const hits = (folderUids[folder] ?? []).filter(
        (uid) => uid >= Number(start) && (end === "*" || uid <= Number(end)),
      );
      calls.push({ folder, kind: "uid", set: query.uid ?? "1:*", count: hits.length });
      return hits;
    },
    async mailboxOpen(path: string) {
      this.mailbox = selected(path);
    },
    async logout() {},
    close() {},
    async status(path: string) {
      calls.push({ folder: path, kind: "status", set: "", count: 0 });
      if (!(path in folderUids)) throw Object.assign(new Error("Missing folder"), {
        code: "NotFound", response: { responseStatus: "NO", response: { attributes: [{ section: [{ value: "NONEXISTENT" }] }] } },
      });
      return { messages: folderUids[path]!.length };
    },
    async getMailboxLock(path: string) {
      options.refuseSelect?.(path);
      this.mailbox = selected(path);
      return { release() {} };
    },
    async fetchOne(value: string, _query: unknown, opts?: { uid?: boolean }) {
      const folder = this.mailbox.path;
      const members = folderUids[folder] ?? [];
      const seq = opts?.uid ? members.indexOf(Number(value)) + 1 : Number(value);
      const uid = members[seq - 1];
      if (uid === undefined) return false;
      return { seq, uid, emailId: options.emailIds?.[folder + ":" + uid] };
    },
    async *fetch(set: string | number[], query: Record<string, unknown>, opts?: { changedSince?: bigint }) {
      const folder = this.mailbox.path;
      const uidSet = Array.isArray(set) ? new Set(set) : null;
      const ranges =
        typeof set === "string"
          ? set.split(",").map((part) => {
              const [start, end] = part.split(":");
              return [Number(start), end === "*" ? Infinity : Number(end ?? start)];
            })
          : [];
      const bySequence = opts === undefined && Object.keys(query).length === 1 && query.uid === true;
      const uids = (folderUids[folder] ?? []).flatMap((uid, index) => {
        const seq = index + 1;
        const value = bySequence ? seq : uid;
        return (uidSet ? uidSet.has(value) : ranges.some(([from, through]) => value >= from! && value <= through!))
          ? [{ uid, seq }] : [];
      });
      const kind = query.source
        ? "body"
        : query.bodyParts
          ? query.bodyStructure
            ? "head"
            : "parts"
          : query.flags
            ? "flag"
            : query.size
              ? "metadata"
              : "uid";
      calls.push({ folder, kind, set, count: uids.length, ...(opts?.changedSince === undefined ? {} : { since: opts.changedSince }) });
      if (kind === "body") {
        if (failure) throw failure;
        now += bodyDelay;
      }
      for (const { uid, seq } of uids) {
        const head = Buffer.from(
          `Message-ID: <fixture-${uid}>\r\nContent-Type: multipart/mixed; boundary=fixture\r\n\r\n`,
        );
        yield {
          uid, seq,
          ...(attachmentHeavy.has(uid) && kind === "head"
            ? {
                bodyStructure: structure,
                bodyParts: new Map([["header", head]]),
              }
            : {}),
          ...(attachmentHeavy.has(uid) && kind === "parts" ? { bodyParts: new Map([["1", text]]) } : {}),
          ...(options.header && query.bodyParts ? { headers: options.header } : {}),
          ...(query.size
            ? {
                size: options.sizes?.get(uid) ?? options.size ?? (attachmentHeavy.has(uid) ? fileSize + head.length + text.length : source.length),
                internalDate: options.receivedDates?.get(uid) ?? new Date(uid),
                envelope: { messageId: `<fixture-${uid}>` },
              }
            : {}),
          ...(query.source ? { source: options.bodies?.get(uid) ?? options.sharedBody ?? source } : {}),
          ...(query.flags ? { flags: new Set(seen.has(uid) ? ["\\Seen"] : []) } : {}),
        };
      }
    },
  });
  if (options.emailIds) client.capabilities.set("X-GM-EXT-1", true);
  const adapter = new ImapAdapter(
    {
      host: options.host ?? (gmail ? "imap.gmail.com" : "outlook.office365.com"),
      port: 993,
      secure: true,
      auth: { user: "fixture", pass: "fixture" },
    },
    {
      client,
      onConnectionError: options.onConnectionError,
      ...(options.maxBatchMessages === undefined ? {} : { maxBatchMessages: options.maxBatchMessages }),
      nowMs: () => now,
      log: (_event, values) => detail.push(values),
      ...(options.historyStore === undefined ? {} : { historyStore: options.historyStore }),
    },
  );
  return {
    adapter,
    disconnectForQuota() {
      client.byeReason = "Account exceeded command or bandwidth limits";
      client.emit("close");
    },
    calls,
    seen,
    detail,
    now: () => now,
    attachmentHeavy,
    setFailure: (err?: Error) => {
      failure = err;
    },
    advance: (ms: number) => {
      now += ms;
    },
    setBodyDelay: (ms: number) => {
      bodyDelay = ms;
    },
  };
}

function apply(cursor: ImapCursor, batch: ChangeBatch): ImapCursor {
  return {
    ...cursor,
    budgetStop: batch.budgetStop,
    folders: Object.fromEntries(
      Object.entries({ ...cursor.folders, ...batch.newCursor.folders }).map(([folder, state]) => [
        folder,
        {
          ...state,
          known: [
            ...(cursor.folders[folder]?.known ?? []),
            ...batch.creates
              .filter((change) => change.locator.folder === folder)
              .map((change) => ({
                uid: parseRef(change.locator.ref).uid,
                messageId: null,
                seen: change.seen,
              })),
          ],
        },
      ]),
    ),
  };
}

describe("provider history turns", () => {
  it("packs existing Exchange locators and reuses validated membership across active folders", async () => {
    const uids = Array.from({ length: 4000 }, (_, i) => i + 1);
    const folders = { INBOX: [...uids], Older: [...uids] };
    const { adapter, calls, seen } = fixture(folders);
    seen.add(30);
    seen.add(650);
    await adapter.connect();
    const known = uids
      .filter((uid) => uid <= 1400 && uid % 2 === 0)
      .map((uid) => ({ uid, seen: false, messageId: null }));
    let cursor: ImapCursor = {
      folders: Object.fromEntries(
        Object.keys(folders).map((folder) => [
          folder,
          { uidValidity: "17", uidNext: 0, highestModseq: "0", serverExists: uids.length, known },
        ]),
      ),
    };
    const found = new Set<number>();
    for (let turn = 0; turn < 9; turn++) {
      const batch = await adapter.changesSince(cursor, { messages: 100, startHistorySweep: false });
      for (const change of batch.flagChanges) found.add(parseRef(change.locator.ref).uid);
      cursor = apply(cursor, batch);
    }
    expect([...found].sort((a, b) => a - b)).toEqual([30, 650]);
    expect(calls.filter(({ kind }) => kind === "flag").every(({ count }) => count <= 512)).toBe(true);
    const membershipReads = (path: string) =>
      calls.filter(({ folder, kind, set }) => folder === path && kind === "uid" && set === "1:*");
    expect(membershipReads("INBOX")).toHaveLength(1);
    expect(membershipReads("Older")).toHaveLength(1);
    folders.INBOX.splice(1, 1);
    await adapter.changesSince(cursor, { messages: 100, startHistorySweep: false });
    expect(membershipReads("INBOX")).toHaveLength(2);
    await adapter.close();
  });

  it("crosses four sparse Gmail windows and holds the first unfinished page for replay", async () => {
    const uids = [30, 530, 1030, ...Array.from({ length: 140 }, (_, i) => 1550 + i), 2600];
    const { adapter, calls, attachmentHeavy, detail } = fixture({ INBOX: uids }, true);
    attachmentHeavy.add(30);
    await adapter.connect();
    const remembered: KnownEntry[] = [];
    const cursor: ImapCursor = {
      folders: {
        INBOX: { uidValidity: "17", uidNext: 2601, highestModseq: "23", scanNextUid: 1, known: [] },
      },
      knownWindows: {
        rows: 512,
        async read(_folder, _epoch, from, through) {
          return {
            rows: remembered.filter((entry) => entry.uid >= from && entry.uid <= through),
            release() {},
          };
        },
      },
    };
    const batch = await adapter.changesSince(cursor, { messages: 200, startHistorySweep: false });
    expect(batch.creates).toHaveLength(143);
    expect(batch.newCursor.folders.INBOX?.scanNextUid).toBe(2049);
    expect(calls.filter(({ kind }) => kind === "body").every(({ count }) => count <= 125)).toBe(true);
    const large = batch.creates.find((change) => parseRef(change.locator.ref).uid === 30);
    expect(large?.raw).toEqual(source);
    expect(large?.useFingerprintV2).toBeUndefined();
    expect(calls.some(({ kind }) => kind === "head" || kind === "parts")).toBe(false);
    expect(
      detail.some(({ mimeBytes }) => typeof mimeBytes === "number" && mimeBytes > 0 && mimeBytes < 16 * 1024),
    ).toBe(true);

    const capped = await adapter.changesSince(cursor, { messages: 60, startHistorySweep: false });
    expect(capped.creates).toHaveLength(60);
    expect(capped.newCursor.folders.INBOX?.scanNextUid).toBe(1537);
    const next = apply(cursor, capped);
    remembered.push(...next.folders.INBOX!.known);
    const replay = await adapter.changesSince(next, { messages: 200, startHistorySweep: false });
    const combined = [...capped.creates, ...replay.creates].map((change) => parseRef(change.locator.ref).uid);
    expect(combined.sort((a, b) => a - b)).toEqual(uids);
    expect(replay.newCursor.folders.INBOX?.scanNextUid).toBe(0);
    await adapter.close();

    const rotate = fixture({ INBOX: uids, Older: [30, 530, 1030, 1540, 2600] }, true);
    await rotate.adapter.connect();
    const twoFolders = {
      ...historyCursor(2601),
      folders: { INBOX: cursor.folders.INBOX!, Older: cursor.folders.INBOX! },
    };
    const first = await rotate.adapter.changesSince(twoFolders, { messages: 200, startHistorySweep: false });
    expect(first.creates.filter(({ locator }) => locator.folder === "INBOX")).toHaveLength(143);
    expect(first.creates.filter(({ locator }) => locator.folder === "Older").map(uid)).toEqual([30]);
    expect(first.newCursor.folders.Older?.scanNextUid).toBe(513);
    const second = await rotate.adapter.changesSince(apply(twoFolders, first), { messages: 200, startHistorySweep: false });
    expect(second.creates.some((change) => change.locator.folder === "Older" && uid(change) >= 530)).toBe(true);
    await rotate.adapter.close();
  });

  it("keeps a refused Gmail cursor replayable, waits, then halves the requested history rate", async () => {
    const { adapter, calls, setFailure, setBodyDelay, advance, detail } = fixture(
      { INBOX: Array.from({ length: 1200 }, (_, i) => i + 1) },
      true,
      { maxBatchMessages: 375, historyStore: store() },
    );
    await adapter.connect();
    const cursor: ImapCursor = {
      folders: {
        INBOX: { uidValidity: "17", uidNext: 1201, highestModseq: "23", scanNextUid: 1, known: [] },
      },
      knownWindows: {
        rows: 512,
        async read() {
          return { rows: [], release() {} };
        },
      },
    };
    const budget = { messages: 375, startHistorySweep: false };
    setFailure(Object.assign(new Error("fixture refusal"), { code: "ETHROTTLE", throttleReset: 40_000 }));
    const attempt = await adapter.changesSince(cursor, budget).catch(() => null);
    expect(attempt?.newCursor.folders.INBOX?.scanNextUid).toBeUndefined();
    setFailure();
    advance(39_999);
    const commands = calls.length;
    await adapter.changesSince(cursor, budget).catch(() => {});
    expect(calls).toHaveLength(commands);
    advance(1);
    const replay = await adapter.changesSince(cursor, budget);
    expect(replay.creates).toHaveLength(187);
    expect(replay.newCursor.folders.INBOX?.scanNextUid).toBe(1);
    expect(detail.some(({ cooldownMs }) => cooldownMs === 40_000)).toBe(true);
    advance(42);
    for (let turn = 0; turn < 4; turn++) {
      expect((await adapter.changesSince(cursor, budget)).creates).toHaveLength(187);
    }
    expect(detail.some(({ queueWaitMs }) => queueWaitMs === 42)).toBe(true);
    expect((await adapter.changesSince(cursor, budget)).creates).toHaveLength(375);

    setBodyDelay(25_001);
    for (let turn = 0; turn < 2; turn++) {
      const slow = await adapter.changesSince(cursor, budget);
      const reservedLiteral = 1024 * 1024 + 1;
      expect(slow.creates).toHaveLength(Math.floor((64 * 1024 * 1024 + 1) / reservedLiteral));
      expect(slow.newCursor.folders.INBOX?.scanNextUid).toBe(1);
    }
    setBodyDelay(0);
    expect((await adapter.changesSince(cursor, budget)).creates).toHaveLength(187);
    await adapter.close();
  });
});

function historyCursor(high: number, known: KnownEntry[] = [], from = 1, watermark = high): ImapCursor {
  return {
    folders: { INBOX: { uidValidity: "17", uidNext: watermark, highestModseq: "23", scanNextUid: from, known } },
    knownWindows: {
      rows: 512,
      async read(_folder, _epoch, start, end, _limit, extra) {
        return {
          rows: known.filter(({ uid }) => (uid >= start && uid <= end)
            || (extra !== undefined && uid >= extra.from && uid <= extra.through)),
          release() {},
        };
      },
    },
  };
}

const asked = { messages: 200, startHistorySweep: false };
const known = (uid: number): KnownEntry => ({ uid, seen: false, messageId: null });
const uid = (change: { locator: { ref: string } }) => parseRef(change.locator.ref).uid;

function leaveAllowance(f: ReturnType<typeof fixture>, bytes: number) {
  const pace = (f.adapter as unknown as { pace: HistoryPace }).pace;
  pace.charge(f.now(), pace.remaining(f.now()) - bytes);
  return pace;
}

describe("provider history review probes", () => {
  it("imports more than two GiB of Exchange history in one day", async () => {
    const body = Buffer.alloc(4 * 1024 * 1024);
    source.copy(body);
    const count = HISTORY_DAILY_BYTES / body.length + 1;
    const uids = Array.from({ length: count }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids }, false, { size: body.length, sharedBody: body, historyStore: store() });
    const imported = new Set<number>();
    let cursor = historyCursor(count + 1);
    await f.adapter.connect();
    try {
      for (let turn = 0; turn < count && imported.size < count; turn++) {
        const batch = await f.adapter.changesSince(cursor, asked);
        expect(f.detail.at(-1)?.capReason).not.toBe("daily_bytes");
        expect(batch.creates.length).toBeGreaterThan(0);
        batch.creates.forEach((change) => imported.add(uid(change)));
        const next = batch.newCursor.folders.INBOX!;
        cursor = historyCursor(count + 1, [...imported].map(known), next.scanNextUid, next.uidNext);
      }
      expect(imported.size * body.length).toBeGreaterThan(HISTORY_DAILY_BYTES);
    } finally {
      await f.adapter.close();
    }
  });

  it("starts a fresh generic IMAP adapter with its full daily window", () => {
    const f = fixture({ INBOX: [] }, false, { host: "imap.example.test" });
    expect(f.adapter["historicalImportRemaining"]()).toBe(HISTORY_DAILY_BYTES);
  });

  it("carries generic IMAP history bytes into a replacement adapter until the window expires", async () => {
    const startedAt = Date.now();
    const historyStore = store();
    const options = { host: "imap.example.test", historyStore };
    const uids = { INBOX: [1, 2, 600] };
    const first = fixture(uids, false, { ...options, now: startedAt });
    await first.adapter.connect();
    try {
      const batch = await first.adapter.changesSince(historyCursor(601), { ...asked, messages: 1 });
      expect(batch.creates).toHaveLength(1);
      expect(await historyStore.read()).toMatchObject({ genericWindow: { startedAt, used: source.length } });
      uids.INBOX.splice(uids.INBOX.indexOf(uid(batch.creates[0]!)), 1);
    } finally {
      await first.adapter.close();
    }

    const replacement = fixture(uids, false, { ...options, now: startedAt + 1 });
    await replacement.adapter.connect();
    try {
      const batch = await replacement.adapter.changesSince(historyCursor(601), { ...asked, messages: 1 });
      expect(batch.creates).toHaveLength(1);
      expect(await historyStore.read()).toMatchObject({ genericWindow: { startedAt, used: 2 * source.length } });
    } finally {
      await replacement.adapter.close();
    }

    const nextDay = startedAt + 24 * 60 * 60 * 1000;
    const refreshed = fixture(uids, false, { ...options, now: nextDay });
    await refreshed.adapter.connect();
    try {
      await refreshed.adapter.changesSince(historyCursor(601), { ...asked, messages: 1 });
      expect(await historyStore.read()).toMatchObject({ genericWindow: { startedAt: nextDay, used: source.length } });
    } finally {
      await refreshed.adapter.close();
    }
  });

  it.each([50_000, 50_001, 65_536, 65_537])("imports Exchange folders containing %i UIDs", async (size) => {
    const f = fixture({ INBOX: Array.from({ length: size }, (_, i) => i + 1) });
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(historyCursor(size + 1), asked);
      expect(batch.scanFailure).toBeUndefined();
      expect(batch.creates).toHaveLength(asked.messages);
      if (size > 50_000) expect(f.calls.some(({ kind, set }) => kind === "uid" && set === "1:*")).toBe(false);
    } finally {
      await f.adapter.close();
    }
  });

  it.each([0, 100 * 1024 * 1024, 32 * 1024])("blocks a Gmail literal sized %i with one byte left", async (size) => {
    const header = Buffer.from("Message-ID: <fixture>\r\n\r\n");
    const f = fixture({ INBOX: [20, 530, 1030, 1540, 2550] }, true, { size, header });
    await f.adapter.connect();
    try {
      const pace = leaveAllowance(f, 1);
      const cursor = historyCursor(2551);
      const batch = await f.adapter.changesSince(cursor, asked);
      expect(batch.creates).toHaveLength(0);
      expect(pace.remaining(f.now())).toBe(1);
      expect(batch.newCursor.folders.INBOX?.scanNextUid).toBe(1);
      expect(batch.hasBacklog).toBe(false);
      expect(batch.historyRetryAt).toBeGreaterThan(f.now());
      f.calls.length = 0;
      await f.adapter.changesSince(cursor, asked);
      expect(f.calls.filter(({ kind }) => ["uid", "metadata", "head", "parts", "body"].includes(kind))).toEqual([]);
    } finally {
      await f.adapter.close();
    }
  });

  it("keeps a spent rolling allowance when a replacement adapter reads the durable state", async () => {
    const now = Date.now();
    let state: ImapHistoryState = { cooldownUntil: 0, rate: 1, buckets: [[now + 60_000, HISTORY_DAILY_BYTES]] };
    const historyStore = {
      async read() { return state; },
      async update(change: (previous: ImapHistoryState | null) => ImapHistoryState) { state = change(state); },
    };
    for (let process = 0; process < 2; process++) {
      const f = fixture({ INBOX: [20, 530] }, true, { now, historyStore });
      await f.adapter.connect();
      try {
        const batch = await f.adapter.changesSince(historyCursor(531), asked);
        expect(batch.creates).toHaveLength(0);
        expect(batch.historyRetryAt).toBe(now + 60_000);
      } finally {
        await f.adapter.close();
      }
    }
  });

  it("honors the full durable provider wait before a replacement adapter reads", async () => {
    const now = Date.now();
    const wait = 92_415;
    const historyStore = {
      async read() { return { cooldownUntil: now + wait, rate: 0.5, buckets: [] }; },
      async update() { throw new Error("The durable provider wait is still in force"); },
    };
    const f = fixture({ INBOX: [20, 530] }, true, { now, historyStore });
    try {
      await expect(f.adapter.connect()).rejects.toMatchObject({ code: "ETHROTTLE", throttleReset: wait });
      expect(f.calls).toHaveLength(0);
    } finally {
      await f.adapter.close();
    }
  });

  it("meters the first reading of an older Gmail cursor without windows", async () => {
    const f = fixture({ INBOX: [1, 2, 3] }, true);
    await f.adapter.connect();
    try {
      leaveAllowance(f, 0);
      const batch = await f.adapter.changesSince({
        folders: { INBOX: { uidValidity: "17", uidNext: 0, highestModseq: "0", known: [] } },
      }, asked);
      expect(batch.creates).toHaveLength(0);
      expect(batch.hasBacklog).toBe(false);
      expect(batch.historyRetryAt).toBeGreaterThan(f.now());
    } finally {
      await f.adapter.close();
    }
  });

  it("caps Gmail body commands for callers without an explicit sweep schedule", async () => {
    const f = fixture({ INBOX: Array.from({ length: 600 }, (_, i) => i + 1) }, true);
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(historyCursor(601));
      const bodyCalls = f.calls.filter(({ kind }) => kind === "body");
      expect(bodyCalls.length).toBeGreaterThan(0);
      expect(Math.max(...bodyCalls.map(({ count }) => count))).toBeLessThanOrEqual(125);
      expect(batch.creates.length).toBeLessThanOrEqual(375);
    } finally {
      await f.adapter.close();
    }
  });

  it("settles history while new Gmail messages arrive on every turn", async () => {
    const older = [20, 530, 1030, 1540, 2550];
    const uids = [...older];
    const f = fixture({ INBOX: uids }, true);
    await f.adapter.connect();
    try {
      let watermark = 2551;
      let from = 1;
      const remembered: KnownEntry[] = [];
      for (let turn = 0; turn < 10; turn++) {
        const arrival = 2551 + turn;
        uids.push(arrival);
        const batch = await f.adapter.changesSince(historyCursor(arrival + 1, remembered, from, watermark), asked);
        const accepted = batch.creates.map(uid);
        expect(accepted).toContain(arrival);
        remembered.push(...accepted.map(known));
        watermark = batch.newCursor.folders.INBOX!.uidNext;
        from = batch.newCursor.folders.INBOX!.scanNextUid!;
        expect(watermark).toBe(arrival + 1);
      }
      expect(remembered.map(({ uid }) => uid).filter((uid) => uid < 2551).sort((a, b) => a - b)).toEqual(older);
      expect(from).toBe(0);
    } finally {
      await f.adapter.close();
    }
  });

  it("accounts for oversize Gmail headers before retaining more than the shared budget", async () => {
    const header = Buffer.from("Message-ID: <fixture>\r\n" + "X-Fill: data\r\n".repeat(18_500) + "\r\n");
    const f = fixture({ INBOX: Array.from({ length: 500 }, (_, i) => i + 1) }, true, {
      size: 100 * 1024 * 1024,
      header,
    });
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(historyCursor(501), asked);
      expect(batch.creates.length).toBeGreaterThan(0);
      expect(batch.creates.reduce((bytes, create) => bytes + (create.raw?.length ?? 0), 0)).toBeLessThanOrEqual(32 * 1024 * 1024);
      expect(batch.hasBacklog).toBe(true);
      expect(batch.newCursor.folders.INBOX?.scanNextUid).toBe(1);
    } finally {
      await f.adapter.close();
    }
  });

  it("finds flags in four Gmail windows through commands addressing at most 512 UIDs", async () => {
    const f = fixture({ INBOX: [20, 530, 1030, 1540, 2550] }, true);
    f.seen.add(20).add(1540);
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(historyCursor(2551, [known(20), known(1540)]), asked);
      const addressed = f.calls.filter(({ kind }) => kind === "flag").map(({ set }) =>
        Array.isArray(set) ? set.length : set.split(",").reduce((sum, span) => {
          const [lo, hi = lo] = span.split(":");
          return sum + Number(hi) - Number(lo) + 1;
        }, 0));
      expect(addressed.length).toBeGreaterThan(0);
      expect(Math.max(...addressed)).toBeLessThanOrEqual(512);
      expect(batch.flagChanges.map(uid)).toEqual([20, 1540]);
    } finally {
      await f.adapter.close();
    }
  });
});

const providerWaitCeiling = 15 * 60 * 1000;
const recentHint = 92_415;
const throttle = (wait: number) => Object.assign(new Error("Provider asked us to wait"), { code: "ETHROTTLE", throttleReset: wait });
const alert = {
  response: { attributes: [{ section: [{ value: "ALERT" }] }] },
  responseText: "Account exceeded command or bandwidth limits",
};

function store(initial: ImapHistoryState | null = null) {
  let state = initial;
  return {
    async read() { return state; },
    async update(change: (previous: ImapHistoryState | null) => ImapHistoryState) { state = change(state); },
  };
}

describe("provider history third review", () => {
  it("caps hostile wait hints and honors an ordinary hint in full", () => {
    expect(providerRefusal(throttle(9_999_999_999))?.wait).toBe(providerWaitCeiling);
    expect(providerRefusal(throttle(recentHint))?.wait).toBe(recentHint);
    expect(providerRefusal({ serverResponseCode: "ALERT", responseText: "Mailbox maintenance" })).toBeUndefined();
  });

  it("repairs a stored wait once so a replacement can dial after the bounded delay", async () => {
    const now = Date.now();
    const historyStore = store({ cooldownUntil: now + 9_999_999_999, buckets: [], rate: 1 });
    const waiting = fixture({ INBOX: [1] }, true, { now, historyStore });
    await expect(waiting.adapter.connect()).rejects.toMatchObject({ throttleReset: providerWaitCeiling });
    expect((await historyStore.read())?.cooldownUntil).toBe(now + providerWaitCeiling);
    const later = fixture({ INBOX: [1] }, true, { now: now + providerWaitCeiling, historyStore });
    await later.adapter.connect();
    await later.adapter.close();
  });

  it("recognizes Gmail quota alerts and persists the halved history rate", async () => {
    const historyStore = store();
    const f = fixture({ INBOX: [1] }, true, { historyStore });
    await f.adapter.connect();
    f.setFailure(Object.assign(new Error("Provider quota"), alert));
    await expect(f.adapter.changesSince(historyCursor(2), asked)).rejects.toMatchObject({ code: "ETHROTTLE" });
    expect(f.detail.at(-1)).toMatchObject({ providerRefusal: true });
    expect(await historyStore.read()).toMatchObject({ rate: 0.5, cooldownUntil: f.now() + providerWaitCeiling });
    await f.adapter.close();
  });

  it("still backs off when Exchange refuses a history read after the daily allowance", async () => {
    const historyStore = store({ cooldownUntil: 0, rate: 1, buckets: [] });
    const uids = Array.from({ length: 600 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids }, false, { historyStore });
    f.adapter["importBudgetWindow"] = { startedAt: f.now(), used: HISTORY_DAILY_BYTES };
    await f.adapter.connect();
    try {
      f.setFailure(Object.assign(new Error("Provider quota"), alert));
      await expect(f.adapter.changesSince(historyCursor(601), asked)).rejects.toMatchObject({ code: "ETHROTTLE" });
      expect(f.detail.at(-1)).toMatchObject({ providerRefusal: true, cooldownMs: providerWaitCeiling });
      expect(await historyStore.read()).toMatchObject({ rate: 0.5, cooldownUntil: f.now() + providerWaitCeiling });
      const replacement = fixture({ INBOX: [1] }, false, { now: f.now(), historyStore });
      await expect(replacement.adapter.connect()).rejects.toMatchObject({ throttleReset: providerWaitCeiling });
    } finally {
      await f.adapter.close();
    }
  });

  it("retains the rate cut from a read deadline in a replacement adapter", async () => {
    const historyStore = store();
    const uids = Array.from({ length: 1200 }, (_, i) => i + 1);
    const now = Date.now();
    for (let i = 0; i < 2; i++) {
      const f = fixture({ INBOX: uids }, false, { now: now + 600_000 * i, historyStore });
      await f.adapter.connect();
      f.setBodyDelay(181_000);
      await f.adapter.changesSince(historyCursor(1201), asked).catch(() => undefined);
      expect(f.detail.at(-1)).toMatchObject({ capReason: "read_bound" });
      await f.adapter.close();
    }
    const replay = fixture({ INBOX: uids }, false, { now: now + 1_200_000, historyStore });
    await replay.adapter.connect();
    try {
      const result = await replay.adapter.changesSince(historyCursor(1201), asked);
      expect(result.creates).toHaveLength(50);
      expect(await historyStore.read()).toMatchObject({ rate: 0.25 });
    } finally { await replay.adapter.close(); }
  });

  it("accepts the full historical source when the declared size is slightly understated", async () => {
    const f = fixture({ INBOX: [1] }, true, { size: source.length - 1 });
    await f.adapter.connect();
    try {
      const result = await f.adapter.changesSince(historyCursor(2), asked);
      expect(result.overrun).toBeUndefined();
      expect(result.creates.map(({ raw }) => raw)).toEqual([source]);
    } finally { await f.adapter.close(); }
  });

  it("keeps changed-since flags and expunges for completed small Gmail folders", async () => {
    const f = fixture({ INBOX: [1, 2, 4] }, true);
    f.seen.add(1);
    await f.adapter.connect();
    try {
      const result = await f.adapter.changesSince({
        folders: { INBOX: { uidValidity: "17", uidNext: 5, highestModseq: "20", scanNextUid: 0, known: [known(1), known(2), known(3), known(4)] } },
      }, asked);
      expect(f.calls.some(({ kind, since }) => kind === "flag" && since === 20n)).toBe(true);
      expect(result.flagChanges.map(uid)).toEqual([1]);
      expect(result.deletes.map(uid)).toEqual([3]);
    } finally { await f.adapter.close(); }
  });

  it("preserves a missing label while the byte pause prevents reading its replacement", async () => {
    const folders = { INBOX: [1], Older: [1], Renamed: [] as number[] };
    const f = fixture(folders, true, { size: 32 * 1024 });
    await f.adapter.connect();
    try {
      leaveAllowance(f, 0);
      const first = await f.adapter.changesSince(historyCursor(2), asked);
      expect(first.historyRetryAt).toBeGreaterThan(f.now());
      delete (folders as Partial<typeof folders>).Older;
      folders.Renamed.push(1);
      await f.adapter.close();
      await f.adapter.connect();
      const previous = historyCursor(2);
      previous.folders.Older = { uidValidity: "17", uidNext: 2, highestModseq: "23", known: [known(1)] };
      const held = await f.adapter.changesSince(previous, asked);
      expect(f.calls.some(({ folder, kind }) => folder === "Older" && kind === "status")).toBe(false);
      expect(held.foldersGone ?? []).not.toContain("Older");
      expect(held.deletes.some(({ locator }) => locator.folder === "Older")).toBe(false);
    } finally { await f.adapter.close(); }
  });

  it("reserves a pass slot for a later Gmail folder's arrival while Inbox imports", async () => {
    const f = fixture({ INBOX: Array.from({ length: 1200 }, (_, i) => i + 1), Older: [1, 2] }, true);
    await f.adapter.connect();
    try {
      const cursor = historyCursor(1201);
      cursor.folders.Older = { uidValidity: "17", uidNext: 2, highestModseq: "23", scanNextUid: 0, known: [known(1)] };
      const result = await f.adapter.changesSince(cursor, { ...asked, messages: 12 });
      expect(result.creates.some(({ locator }) => locator.folder === "Older" && parseRef(locator.ref).uid === 2)).toBe(true);
      expect(result.creates.length).toBeLessThanOrEqual(12);
    } finally { await f.adapter.close(); }
  });

  it("uses at most one large-message exception across arrivals and Gmail history", async () => {
    const mib = 1024 * 1024;
    const old = Buffer.alloc(40 * mib);
    const arrival = Buffer.alloc(31 * mib);
    const f = fixture({ INBOX: [1, 2] }, true, {
      bodies: new Map([[1, old], [2, arrival]]), sizes: new Map([[1, old.length], [2, arrival.length]]),
    });
    await f.adapter.connect();
    try {
      const cursor = historyCursor(3, [], 1, 2);
      const first = await f.adapter.changesSince(cursor, asked);
      expect(first.creates.map(uid)).toEqual([2]);
      const second = await f.adapter.changesSince(historyCursor(3, [known(2)], 1, 3), asked);
      expect(second.creates.map(uid)).toEqual([1]);
    } finally { await f.adapter.close(); }
  });
});

describe("arrivals during a held history sweep", () => {
  it("paces Exchange history when a live arrival shares the pass", async () => {
    const uids = Array.from({ length: 1201 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids }, false, {
      historyStore: store({ cooldownUntil: 0, rate: 0.125, buckets: [] }),
    });
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(historyCursor(1202, [], 1, 1201), asked);
      expect(batch.creates.filter((row) => uid(row) < 1201)).toHaveLength(25);
      expect(batch.creates.filter((row) => uid(row) >= 1201).map(uid)).toEqual([1201]);
      expect(batch.newCursor.folders.INBOX?.scanNextUid).toBe(1);
      expect(batch.newCursor.folders.INBOX?.uidNext).toBe(1202);
    } finally { await f.adapter.close(); }
  });

  it("fills a managed Exchange turn across multiple body reads while keeping the arrival first", async () => {
    const uids = Array.from({ length: 1201 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids }, false, {
      historyStore: store({ cooldownUntil: 0, rate: 1, buckets: [] }),
    });
    await f.adapter.connect();
    try {
      f.setBodyDelay(27_000);
      const budget = { messages: 450, startHistorySweep: false, exchangeHistoryTargetMs: 120_000 };
      const batch = await f.adapter.changesSince(historyCursor(1202, [], 1, 1201), budget);
      expect(batch.creates[0] && uid(batch.creates[0])).toBe(1201);
      expect(batch.creates).toHaveLength(450);
      expect(f.calls.filter(({ kind }) => kind === "body").every(({ count }) => count <= 150)).toBe(true);
      expect(batch.hasBacklog).toBe(true);
    } finally { await f.adapter.close(); }
  });

  it("keeps a short Exchange history read slice with a longer pacing target", async () => {
    const uids = Array.from({ length: 1201 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids }, false, {
      historyStore: store({ cooldownUntil: 0, rate: 1, buckets: [] }),
    });
    await f.adapter.connect();
    try {
      f.setBodyDelay(27_000);
      const budget = {
        messages: 450,
        startHistorySweep: false,
        exchangeHistoryTargetMs: 120_000,
        exchangeHistorySliceMs: 25_000,
      };
      const batch = await f.adapter.changesSince(historyCursor(1202, [], 1, 1201), budget);
      expect(batch.creates[0] && uid(batch.creates[0])).toBe(1201);
      expect(batch.creates.length).toBeLessThan(450);
      expect(batch.hasBacklog).toBe(true);
    } finally {
      await f.adapter.close();
    }
  });

  it("reads an Exchange arrival first while older mail continues past the former daily limit", async () => {
    const uids = Array.from({ length: 1201 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids });
    const ledger = f.adapter as unknown as { importBudgetWindow: { startedAt: number; used: number } };
    ledger.importBudgetWindow = { startedAt: f.now(), used: HISTORY_DAILY_BYTES };
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(historyCursor(1202, [], 1, 1201), asked);
      expect(uid(batch.creates[0]!)).toBe(1201);
      expect(batch.creates).toHaveLength(asked.messages);
      expect(batch.newCursor.folders.INBOX?.scanNextUid).toBe(1);
      expect(batch.newCursor.folders.INBOX?.uidNext).toBe(1202);
      expect(batch.historyRetryAt).toBeUndefined();
      expect(batch.hasBacklog).toBe(true);
      expect(ledger.importBudgetWindow.used).toBe(HISTORY_DAILY_BYTES);
    } finally { await f.adapter.close(); }
  });

  it("advances the Exchange arrival watermark before the locator set is paged", async () => {
    const uids = Array.from({ length: 1201 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids });
    const ledger = f.adapter as unknown as { importBudgetWindow: { startedAt: number; used: number } };
    ledger.importBudgetWindow = { startedAt: f.now(), used: HISTORY_DAILY_BYTES };
    const cursor: ImapCursor = {
      folders: { INBOX: {
        uidValidity: "17", uidNext: 1201, highestModseq: "23",
        known: Array.from({ length: 900 }, (_, index) => ({ uid: index + 1, seen: null, messageId: null })),
      } },
    };
    await f.adapter.connect();
    try {
      const first = await f.adapter.changesSince(cursor, asked);
      expect(uid(first.creates[0]!)).toBe(1201);
      expect(first.creates).toHaveLength(asked.messages);
      expect(first.newCursor.folders.INBOX?.uidNext).toBe(1202);
      expect(first.historyRetryAt).toBeUndefined();
      expect(first.hasBacklog).toBe(true);

      const continued = apply(cursor, first);
      const older = await f.adapter.changesSince(continued, asked);
      expect(older.creates).toHaveLength(101);
      expect(older.creates.every((change) => uid(change) < 1201)).toBe(true);

      uids.push(1202);
      const next = await f.adapter.changesSince(apply(continued, older), asked);
      expect(next.creates.map(uid)).toEqual([1202]);
      expect(next.newCursor.folders.INBOX?.uidNext).toBe(1203);
      expect(ledger.importBudgetWindow.used).toBe(HISTORY_DAILY_BYTES);
    } finally { await f.adapter.close(); }
  });

  it("paces Exchange Sent history and reaches the oldest letters", async () => {
    const uids = Array.from({ length: 2500 }, (_, index) => index + 1);
    const f = fixture({ INBOX: [], Sent: uids }, false, {
      sentFolder: "Sent",
      historyStore: store({ cooldownUntil: 0, rate: 0.125, buckets: [] }),
    });
    let cursor: ImapCursor = {
      folders: {
        INBOX: { uidValidity: "17", uidNext: 1, highestModseq: "23", scanNextUid: 0, known: [] },
        Sent: { uidValidity: "17", uidNext: 2501, highestModseq: "23", known: [known(1500)] },
      },
      knownWindows: {
        rows: 512,
        async read(folder, _epoch, start, end, _limit, extra) {
          return {
            rows: cursor.folders[folder]!.known.filter(({ uid }) =>
              (uid >= start && uid <= end) || (extra !== undefined && uid >= extra.from && uid <= extra.through)),
            release() {},
          };
        },
      },
    };
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(cursor, asked);
      expect(batch.creates).toHaveLength(25);
      expect(batch.creates.every((row) => row.locator.folder === "Sent")).toBe(true);
      expect(batch.creates.map(uid).some((uid) => uid <= 500)).toBe(true);
      expect(batch.newCursor.folders.Sent?.scanNextUid).toBe(1);
    } finally { await f.adapter.close(); }
  });

  it("paces legacy Exchange Sent backfill even when the live watermark is current", async () => {
    const uids = Array.from({ length: 2500 }, (_, index) => index + 1);
    const f = fixture({ INBOX: [], Sent: uids }, false, {
      sentFolder: "Sent",
      historyStore: store({ cooldownUntil: 0, rate: 0.125, buckets: [] }),
    });
    const cursor: ImapCursor = {
      folders: {
        Sent: { uidValidity: "17", uidNext: 2501, highestModseq: "23", known: uids.slice(500).map(known) },
      },
    };
    await f.adapter.connect();
    try {
      const first = await f.adapter.changesSince(cursor, asked);
      expect(first.creates).toHaveLength(25);
      expect(first.newCursor.folders.Sent?.scanNextUid).toBe(1);
      uids.push(2501);
      const next = await f.adapter.changesSince(apply(cursor, first), asked);
      expect(next.creates.filter((row) => uid(row) < 2501)).toHaveLength(25);
      expect(next.creates.filter((row) => uid(row) >= 2501).map(uid)).toEqual([2501]);
    } finally { await f.adapter.close(); }
  });

  it("shares the Exchange history pace with Sent while Inbox backfills", async () => {
    const inbox = Array.from({ length: 3000 }, (_, index) => index + 1);
    const sent = Array.from({ length: 1000 }, (_, index) => index + 1);
    const f = fixture({ INBOX: inbox, Sent: sent }, false, {
      sentFolder: "Sent",
      historyStore: store({ cooldownUntil: 0, rate: 0.125, buckets: [] }),
    });
    let cursor: ImapCursor = { folders: {} };
    await f.adapter.connect();
    try {
      const first = await f.adapter.changesSince(cursor, asked);
      expect(first.creates).toHaveLength(25);
      expect(first.creates.some(({ locator }) => locator.folder === "INBOX")).toBe(true);
      expect(first.creates.filter(({ locator }) => locator.folder === "Sent").map(uid)).toContain(1000);
      cursor = apply(cursor, first);
      sent.push(1001);
      const second = await f.adapter.changesSince(cursor, asked);
      expect(second.creates.filter((change) => change.locator.folder !== "Sent" || uid(change) < 1001))
        .toHaveLength(25);
      expect(second.creates.filter((change) => change.locator.folder === "Sent" && uid(change) >= 1001).map(uid))
        .toEqual([1001]);
    } finally { await f.adapter.close(); }
  });

  it("publishes a live watermark while the first Exchange history window is still open", async () => {
    const uids = Array.from({ length: 1200 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids });
    const ledger = f.adapter as unknown as { importBudgetWindow: { startedAt: number; used: number } };
    ledger.importBudgetWindow = { startedAt: f.now(), used: HISTORY_DAILY_BYTES };
    const stored = uids.slice(299).map(known);
    uids.push(1201);
    const cursor = historyCursor(1202, stored, 1, 0);
    await f.adapter.connect();
    try {
      const first = await f.adapter.changesSince(cursor, asked);
      expect(first.creates).toHaveLength(asked.messages);
      expect(first.creates.every((change) => uid(change) <= 299)).toBe(true);
      expect(first.historyRetryAt).toBeUndefined();
      const firstState = first.newCursor.folders.INBOX!;
      expect(firstState.scanNextUid).toBe(1);
      const settled = [...stored, ...first.creates.map((change) => known(uid(change)))];
      const second = await f.adapter.changesSince(
        historyCursor(1202, settled, firstState.scanNextUid, firstState.uidNext), asked,
      );
      expect(uid(second.creates[0]!)).toBe(1201);
      expect(firstState.uidNext).toBe(1201);
      expect([...first.creates, ...second.creates.slice(1)].map(uid).sort((a, b) => a - b))
        .toEqual(uids.slice(0, 299));
      expect(second.newCursor.folders.INBOX?.uidNext).toBe(1202);
      expect(second.newCursor.folders.INBOX?.scanNextUid).toBe(513);
      expect(ledger.importBudgetWindow.used).toBe(HISTORY_DAILY_BYTES);
    } finally { await f.adapter.close(); }
  });

  it("imports a new arrival on the next Exchange turn when the backfill began without a cursor", async () => {
    const uids = Array.from({ length: 1200 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids });
    const ledger = f.adapter as unknown as { importBudgetWindow: { startedAt: number; used: number } };
    ledger.importBudgetWindow = { startedAt: f.now(), used: HISTORY_DAILY_BYTES };
    const cursor: ImapCursor = { folders: {} };
    await f.adapter.connect();
    try {
      const first = await f.adapter.changesSince(cursor, asked);
      expect(first.creates).toHaveLength(asked.messages);
      expect(first.historyRetryAt).toBeUndefined();
      uids.push(1201);
      const next = await f.adapter.changesSince(apply(cursor, first), asked);
      expect(uid(next.creates[0]!)).toBe(1201);
      expect(next.creates).toHaveLength(asked.messages);
      expect(first.newCursor.folders.INBOX).toMatchObject({ uidValidity: "17", uidNext: 1201, scanNextUid: 1 });
      expect(next.newCursor.folders.INBOX).toMatchObject({ uidValidity: "17", uidNext: 1202, scanNextUid: 1 });
      expect(next.hasBacklog).toBe(true);
    } finally { await f.adapter.close(); }
  });

  it("imports the newest trial mail before the organizer folders exist", async () => {
    const f = fixture({ INBOX: [1], Sent: [2] }, false, {
      sentFolder: "Sent",
      refuseSelect(path) {
        if (path.startsWith("ohmail/")) {
          throw Object.assign(new Error("No such mailbox"), { responseStatus: "NO", mailboxMissing: true });
        }
      },
    });
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince({ folders: {} }, { ...asked, messages: 1, newestHistoryFirst: true });
      expect(batch.creates.map(uid)).toEqual([2]);
      expect(batch.deletes).toEqual([]);
    } finally {
      await f.adapter.close();
    }
  });

  it.each(["INBOX", "ohmail/Screener"])("keeps a refused listed folder visible during trial import: %s", async (folder) => {
    const f = fixture({ INBOX: [1], "ohmail/Screener": [2] }, false, {
      refuseSelect(path) {
        if (path === folder) {
          throw Object.assign(new Error("Listed folder refused"), { responseStatus: "NO", mailboxMissing: true });
        }
      },
    });
    await f.adapter.connect();
    try {
      await expect(f.adapter.changesSince({ folders: {} }, { ...asked, newestHistoryFirst: true }))
        .rejects.toThrow("Listed folder refused");
    } finally {
      await f.adapter.close();
    }
  });

  it("opens a trial's Gmail history at the newest window and resumes below it", async () => {
    const uids = Array.from({ length: 600 }, (_, index) => index + 1);
    const budget = { ...asked, messages: 80, newestHistoryFirst: true };
    let cursor: ImapCursor = { folders: {} };
    const imported: number[] = [];
    for (let turn = 0; imported.length < 601 && turn < 20; turn++) {
      const f = fixture({ INBOX: uids }, true);
      await f.adapter.connect();
      try {
        const batch = await f.adapter.changesSince(cursor, budget);
        expect(batch.creates.length).toBeGreaterThan(0);
        imported.push(...batch.creates.map(uid));
        if (turn === 0) {
          expect(imported[0]).toBe(600);
          uids.push(601);
        }
        cursor = apply(cursor, batch);
      } finally {
        await f.adapter.close();
      }
    }
    expect(imported.filter((value) => value !== 601)).toEqual(
      Array.from({ length: 600 }, (_, index) => 600 - index),
    );
    expect(imported.filter((value) => value === 601)).toHaveLength(1);
  });

  it("prefers the newest receive date outside the top Gmail UID window", async () => {
    const f = fixture({ INBOX: Array.from({ length: 600 }, (_, index) => index + 1) }, true, {
      receivedDates: new Map([[1, new Date(Date.UTC(2026, 11, 9))]]),
    });
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince({ folders: {} }, { ...asked, messages: 1, newestHistoryFirst: true });
      expect(batch.creates.map(uid)).toEqual([1]);
    } finally {
      await f.adapter.close();
    }
  });

  it.each([1, 2])("starts with a newer Sent letter with a body budget of %s", async (messages) => {
    const f = fixture({ INBOX: [1], Sent: [2] }, true, { sentFolder: "Sent" });
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince({ folders: {} }, { ...asked, messages, newestHistoryFirst: true });
      expect(batch.creates.map(uid)).toEqual([2, 1].slice(0, messages));
    } finally {
      await f.adapter.close();
    }
  });

  it("skips sparse gaps when reading Gmail history newest first", async () => {
    const f = fixture({ INBOX: [1, 1_000_000] }, true);
    await f.adapter.connect();
    try {
      let cursor: ImapCursor = { folders: {} };
      const imported: number[] = [];
      for (let turn = 0; turn < 4; turn++) {
        const batch = await f.adapter.changesSince(cursor, { ...asked, newestHistoryFirst: true });
        imported.push(...batch.creates.map(uid));
        cursor = apply(cursor, batch);
      }
      expect(imported).toEqual([1_000_000, 1]);
    } finally {
      await f.adapter.close();
    }
  });

  it("resumes a sparse descending window after the trial order is disabled", async () => {
    const f = fixture({ INBOX: [1, 1_000_000] }, true);
    await f.adapter.connect();
    try {
      let cursor = historyCursor(1_000_001, [known(1_000_000)], -999_488, 1_000_001);
      const skipped = await f.adapter.changesSince(cursor, asked);
      expect(skipped.creates).toEqual([]);
      cursor = apply(cursor, skipped);
      expect((await f.adapter.changesSince(cursor, asked)).creates.map(uid)).toEqual([1]);
    } finally {
      await f.adapter.close();
    }
  });

  it("imports a new Exchange arrival on the next turn with thousands of older messages pending", async () => {
    const uids = Array.from({ length: 3000 }, (_, index) => index + 1);
    const f = fixture({ INBOX: uids });
    await f.adapter.connect();
    try {
      const first = await f.adapter.changesSince(historyCursor(3001, [], 1, 0), asked);
      expect(first.creates).toHaveLength(asked.messages);
      const firstState = first.newCursor.folders.INBOX!;
      expect(firstState.scanNextUid).toBe(1);
      uids.push(3001);
      const cursor = historyCursor(3002, first.creates.map((change) => known(uid(change))), firstState.scanNextUid, firstState.uidNext);
      const next = await f.adapter.changesSince(cursor, asked);
      expect(uid(next.creates[0]!)).toBe(3001);
      expect(firstState.uidNext).toBe(3001);
      expect(next.newCursor.folders.INBOX).toMatchObject({ uidNext: 3002, scanNextUid: 1 });
      expect(next.hasBacklog).toBe(true);
    } finally { await f.adapter.close(); }
  });

  it("uses the ordinary byte budget for a later live arrival after the one large first letter", async () => {
    const large = Buffer.alloc(34 * 1024 * 1024);
    const f = fixture({ INBOX: [1], Recent: [4] }, true, {
      bodies: new Map([[1, large]]), sizes: new Map([[1, large.length]]),
    });
    await f.adapter.connect();
    try {
      const cursor = historyCursor(2);
      cursor.folders.Recent = { uidValidity: "17", uidNext: 4, highestModseq: "23", scanNextUid: 0, known: [] };
      const batch = await f.adapter.changesSince(cursor, asked);
      expect(batch.creates.map(uid)).toEqual([1, 4]);
      expect(batch.newCursor.folders.Recent?.uidNext).toBe(5);
    } finally { await f.adapter.close(); }
  });
});

describe("provider history fourth review", () => {
  it("continues with arrivals, flags and deletes behind two history folders at a reduced rate", async () => {
    const backlog = Array.from({ length: 700 }, (_, index) => index + 1);
    const f = fixture({ INBOX: backlog, Older: backlog, Recent: [1, 3, 4] }, true, {
      historyStore: store({ cooldownUntil: 0, rate: 0.5, buckets: [] }),
    });
    f.seen.add(1);
    const knownRecent = [known(1), known(2), known(3)];
    const cursor: ImapCursor = { folders: historyCursor(701).folders };
    cursor.folders.Older = { ...cursor.folders.INBOX! };
    cursor.folders.Recent = { uidValidity: "17", uidNext: 4, highestModseq: "20", scanNextUid: 0, known: knownRecent };
    await f.adapter.connect();
    try {
      const batch = await f.adapter.changesSince(cursor, { messages: 100, startHistorySweep: false });
      expect(batch.creates.filter(({ locator }) => locator.folder !== "Recent")).toHaveLength(50);
      expect(batch.creates.filter(({ locator }) => locator.folder === "Recent").map(uid)).toEqual([4]);
      expect(batch.flagChanges.filter(({ locator }) => locator.folder === "Recent").map(uid)).toContain(1);
      expect(batch.deletes.filter(({ locator }) => locator.folder === "Recent").map(uid)).toEqual([2]);
      expect(batch.newCursor.folders.Older?.scanNextUid).toEqual(1);
      expect(batch.hasBacklog).toBe(true);
    } finally { await f.adapter.close(); }
  });

  it("does not let repeated stored timeouts reduce history below one eighth", async () => {
    const historyStore = store({ cooldownUntil: 0, rate: 0.125, buckets: [] });
    const inbox = Array.from({ length: 1200 }, (_, index) => index + 1);
    const f = fixture({ INBOX: inbox }, false, { historyStore });
    await f.adapter.connect();
    try {
      f.setBodyDelay(181_000);
      await f.adapter.changesSince(historyCursor(1201), asked).catch(() => undefined);
      expect(await historyStore.read()).toMatchObject({ rate: 0.125 });
    } finally { await f.adapter.close(); }
  });

  it("returns a completed batch even if storing a new pace fails", async () => {
    const f = fixture({ INBOX: [1] }, true, { historyStore: {
      async read() { return null; },
      async update(change) {
        const next = change(null);
        if (next.rate !== 1) throw new Error("Temporary storage failure");
      },
    } });
    await f.adapter.connect();
    try {
      f.setBodyDelay(26_000);
      await f.adapter.changesSince(historyCursor(2), asked);
      const batch = await f.adapter.changesSince(historyCursor(2), asked);
      expect(batch.creates.map(uid)).toEqual([1]);
    } finally { await f.adapter.close(); }
  });

  it("persists and reports a quota BYE during final allowance settlement", async () => {
    const base = store({ cooldownUntil: 0, rate: 1, buckets: [] });
    let updates = 0;
    const errors: unknown[] = [];
    const f = fixture({ INBOX: [1] }, true, {
      onConnectionError: (error) => errors.push(error),
      historyStore: {
        read: base.read,
        async update(change) {
          await base.update(change);
          if (++updates === 2) f.disconnectForQuota();
        },
      },
    });
    await f.adapter.connect();
    try {
      await f.adapter.changesSince(historyCursor(2), asked);
      expect(await base.read()).toMatchObject({ rate: 0.5, cooldownUntil: f.now() + providerWaitCeiling });
      expect(errors).toEqual([expect.objectContaining({ code: "ETHROTTLE" })]);
    } finally { await f.adapter.close(); }
  });

  it("treats an exhausted Gmail proof allowance as an unavailable witness", async () => {
    const now = Date.now();
    const historyStore = store({ cooldownUntil: 0, rate: 1, buckets: [[now + 60_000, HISTORY_DAILY_BYTES]] });
    const f = fixture({ INBOX: [1] }, true, { now, historyStore });
    await f.adapter.connect();
    try {
      await expect(f.adapter.readIdentitySource({ folder: "INBOX", ref: "17:1", rfc822Size: 300 }))
        .resolves.toBeNull();
    } finally { await f.adapter.close(); }
  });

  it("uses Gmail's immutable email ID to compare equal and different copies", async () => {
    const f = fixture({ INBOX: [1], Copy: [2], Distinct: [3] }, true, {
      emailIds: { "INBOX:1": "111", "Copy:2": "111", "Distinct:3": "222" },
    });
    await f.adapter.connect();
    try {
      const current: NativeLocator = { folder: "INBOX", ref: "17:1" };
      await expect(f.adapter.proveServerMessageIdentity(current, { folder: "Copy", ref: "17:2" })).resolves.toBe(true);
      await expect(f.adapter.proveServerMessageIdentity(current, { folder: "Distinct", ref: "17:3" })).resolves.toBe(false);
    } finally { await f.adapter.close(); }
  });
});
