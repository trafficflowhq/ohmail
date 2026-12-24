import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftFileAnnounceBody, DraftFileDTO, DraftFilePieceBody } from "@ohmail/wire";
import type { DraftFilesDoor } from "../src/draft-files-door.js";
import { DRAFT_FILES_NONE, DraftFilesUp } from "../src/draft-files-up.js";
import { MutationRejectedError } from "../src/types.js";

const PIECE = 4;
const hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const refused = (code: string) => new MutationRejectedError(code, { code, retryable: false, status: 409 });
const network = () => new MutationRejectedError("no connection", { code: "network", retryable: true });

/** A server that keeps the real one's rules: the same id is the same upload, pieces come in order, a removed file is gone. */
function server() {
  const held = new Map<string, { draftId: string; body: DraftFileAnnounceBody; parts: Uint8Array[]; gone: boolean }>();
  const calls: string[] = [];
  const dto = (id: string): DraftFileDTO => {
    const { body, parts } = held.get(id)!;
    const pieces = Math.max(1, Math.ceil(body.sizeBytes / PIECE));
    return { ...body, pieces, received: parts.length, ready: parts.length === pieces, keptUntil: "2027-01-01" };
  };
  const at = {
    kept: true as boolean | null,
    /** Runs before the server acts; a throw is a request that never arrived. */
    before: async (_call: string): Promise<void> => {},
    /** Runs after it acted; a throw is a lost answer. */
    after: async (_call: string): Promise<void> => {},
  };
  const step = async <T>(call: string, act: () => T): Promise<T> => {
    calls.push(call);
    await at.before(call);
    const answer = act();
    await at.after(call);
    return answer;
  };
  const door: DraftFilesDoor = {
    kept: () => step("kept", () => at.kept),
    announce: (draftId, body) => step(`announce ${body.filename}`, () => {
      const known = held.get(body.id);
      if (known?.gone) throw refused("draft_file_gone");
      if (!known) held.set(body.id, { draftId, body, parts: [], gone: false });
      return { answer: { file: dto(body.id), pieceBytes: PIECE }, seq: 1 };
    }),
    piece: (_draftId, id, body: DraftFilePieceBody) => step(`piece ${body.piece}`, () => {
      const known = held.get(id);
      if (!known || known.gone) throw refused("draft_file_gone");
      const bytes = new Uint8Array(Buffer.from(body.contentBase64, "base64"));
      if (hex(bytes) !== body.contentSha256) throw refused("validation_failed");
      if (body.piece > known.parts.length) throw refused("draft_file_piece_early");
      if (body.piece === known.parts.length) known.parts.push(bytes);
      return { file: dto(id), seq: 7 };
    }),
    read: (_draftId, id, piece) => step(`read ${piece}`, () => ({
      piece, contentBase64: Buffer.from(held.get(id)!.parts[piece]!).toString("base64"),
    })),
    remove: (_draftId, id) => step("remove", () => {
      const known = held.get(id);
      // An id nobody announced yet ends too, so that an announce still on its way finds it ended.
      if (known) known.gone = true;
      else held.set(id, { draftId: _draftId, body: { id, filename: "", contentType: "", sizeBytes: 0, contentSha256: "" }, parts: [], gone: true });
    }),
  };
  const living = () => [...held.values()].filter((f) => !f.gone);
  return { at, door, calls, held, living, dto };
}

function device(door: DraftFilesDoor) {
  const said: boolean[] = [];
  const changed = vi.fn();
  const net = { offline: false };
  const up = new DraftFilesUp(door, {
    uuid: () => randomUUID(), changed, offline: () => net.offline, onWorking: (w) => said.push(w),
  });
  const states = (slot = "compose") => up.files(slot).map((f) => f.state);
  return { up, said, changed, net, states };
}

const file = (bytes: Uint8Array, filename = "plan.pdf") => ({ filename, contentType: "application/pdf", bytes });
/** A door that opens when told. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
}
/** Hashing is real work outside the fake clock: let it and everything after it settle. */
const settle = async (until: () => boolean, what: string): Promise<void> => {
  for (const end = performance.now() + 10_000; performance.now() < end;) {
    if (until()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`never: ${what}`);
};
const quiet = async (): Promise<void> => { for (let i = 0; i < 25; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("a file goes up", () => {
  it("picked before its row exists: once the row is there, piece by piece, and its bytes come back the same", async () => {
    const s = server();
    const d = device(s.door);
    const bytes = randomBytes(10);
    const id = d.up.pick("compose", file(bytes));
    await quiet();
    expect([d.states(), s.calls]).toEqual([["waiting"], []]);
    d.up.bind("compose", "draft-1");
    d.up.bind("compose", "draft-1");
    await settle(() => d.states()[0] === "ready", "the file is there");
    expect(s.calls).toEqual(["kept", "announce plan.pdf", "piece 0", "piece 1", "piece 2"]);
    expect(d.up.files("compose")[0]).toMatchObject({ id, sizeBytes: 10, received: 3, pieces: 3, contentSha256: hex(bytes), refusal: null });
    expect(d.up.refs("compose")).toEqual([{ id, contentSha256: hex(bytes) }]);
    expect(await d.up.fetch("draft-1", s.dto(id))).toEqual(new Uint8Array(bytes));
    expect(d.said).toEqual([true, false]);
    expect(() => d.up.bind("compose", "draft-2")).toThrow("another draft");
  });

  it("an empty file is a file", async () => {
    const s = server();
    const d = device(s.door);
    d.up.bind("compose", "draft-1");
    const id = d.up.pick("compose", file(new Uint8Array(0)));
    await settle(() => d.states()[0] === "ready", "the empty file is there");
    expect(await d.up.fetch("draft-1", s.dto(id))).toHaveLength(0);
  });

  it.each(["announce plan.pdf", "piece 1"])("a lost answer (%s) resumes the same upload without a second file", async (lost) => {
    const s = server();
    const d = device(s.door);
    const bytes = randomBytes(10);
    let once = true;
    s.at.after = async (call) => { if (once && call === lost) { once = false; throw network(); } };
    d.up.bind("compose", "draft-1");
    d.up.pick("compose", file(bytes));
    await settle(() => !once && d.states()[0] === "waiting", "the answer is lost");
    expect(d.up.refs("compose")).toBeNull();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle(() => d.states()[0] === "ready", "the file is there");
    expect(s.living().map((f) => hex(Buffer.concat(f.parts)))).toEqual([hex(bytes)]);
    expect(s.calls.filter((c) => c === "piece 0")).toHaveLength(1);
  });

  it("a piece that comes too early asks the server once where it stands", async () => {
    const s = server();
    const d = device(s.door);
    let once = true;
    // The server lost a piece it had counted: its next one is an earlier one.
    s.at.before = async (call) => { if (once && call === "piece 2") { once = false; [...s.held.values()][0]!.parts.pop(); } };
    const bytes = randomBytes(12);
    d.up.bind("compose", "draft-1");
    d.up.pick("compose", file(bytes));
    await settle(() => d.states()[0] === "ready", "the file is there");
    expect(hex(Buffer.concat(s.living()[0]!.parts))).toBe(hex(bytes));

    const never = server();
    never.at.before = async (call) => { if (call.startsWith("piece")) throw refused("draft_file_piece_early"); };
    const other = device(never.door);
    other.up.bind("compose", "draft-1");
    other.up.pick("compose", file(bytes));
    await settle(() => other.states()[0] === "refused", "a second time is a refusal");
    expect(never.calls.filter((c) => c.startsWith("announce"))).toHaveLength(2);
  });
});

describe("what does not go up", () => {
  it("a refusal keeps its code and the next file still goes; pressed again it is asked again, one that ended is not", async () => {
    const s = server();
    const d = device(s.door);
    s.at.before = async (call) => {
      if (call === "announce big.pdf") throw refused("draft_files_full");
      if (call === "announce gone.pdf") throw refused("draft_file_gone");
    };
    d.up.bind("compose", "draft-1");
    for (const name of ["big.pdf", "gone.pdf", "small.pdf"]) d.up.pick("compose", file(randomBytes(3), name));
    await settle(() => d.states()[2] === "ready", "the last one is there");
    expect(d.up.files("compose").map((f) => f.refusal)).toEqual(["draft_files_full", "draft_file_gone", null]);
    expect(d.up.refs("compose")).toBeNull();
    s.at.before = async () => {};
    d.up.poke();
    await settle(() => d.states()[0] === "ready", "there is room now");
    expect(d.states()).toEqual(["ready", "refused", "ready"]);
  });

  it("no connection: 5, 10, 20 seconds, and 5 again after a success; offline nothing is asked", async () => {
    const s = server();
    const d = device(s.door);
    let down = true;
    s.at.before = async (call) => { if (down && call.startsWith("announce")) throw network(); };
    const asked = () => s.calls.filter((c) => c.startsWith("announce")).length;
    d.up.bind("compose", "draft-1");
    d.up.pick("compose", file(randomBytes(3)));
    let n = 1;
    for (const wait of [5_000, 10_000, 20_000]) {
      await settle(() => asked() === n && d.states()[0] === "waiting", `try ${n}`);
      await quiet();
      await vi.advanceTimersByTimeAsync(wait - 1);
      await quiet();
      expect(asked()).toBe(n);
      if (n === 3) down = false;
      await vi.advanceTimersByTimeAsync(1);
      n += 1;
    }
    await settle(() => d.states()[0] === "ready", "the file is there");
    down = true;
    d.up.pick("compose", file(randomBytes(3)));
    await settle(() => asked() === 5 && d.states()[1] === "waiting", "the next file's first try");
    await quiet();
    d.net.offline = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await quiet();
    expect(asked()).toBe(5);
    [d.net.offline, down] = [false, false];
    d.up.poke();
    await settle(() => d.states()[1] === "ready", "the connection is back");
  });

  it("a server that keeps none is told apart from one that does not answer", async () => {
    const none = server();
    none.at.kept = false;
    const a = device(none.door);
    a.up.bind("compose", "draft-1");
    a.up.pick("compose", file(randomBytes(3)));
    a.up.pick("compose", file(randomBytes(3)));
    await settle(() => a.states().every((st) => st === "refused"), "both are refused");
    expect([a.up.files("compose")[0]!.refusal, none.calls]).toEqual([DRAFT_FILES_NONE, ["kept"]]);

    const silent = server();
    silent.at.kept = null;
    const b = device(silent.door);
    b.up.bind("compose", "draft-1");
    b.up.pick("compose", file(randomBytes(3)));
    await settle(() => silent.calls.length === 1 && b.states()[0] === "waiting", "no answer");
    silent.at.kept = true;
    await quiet();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle(() => b.states()[0] === "ready", "it answers now");
  });
});

describe("an answer that cannot be about this file", () => {
  it.each([
    ["another file", { id: "someone-else" }],
    ["another content", { contentSha256: "f".repeat(64) }],
    ["ready with a piece missing", { ready: true, received: 0 }],
    ["more pieces than there are", { received: 9 }],
    ["another number of pieces", { pieces: 7 }],
  ])("%s: the bytes are kept, nothing is named as ready, and it is asked again", async (_what, wrong) => {
    const s = server();
    let spoil = true;
    const door: DraftFilesDoor = {
      ...s.door,
      announce: async (...a) => {
        const said = await s.door.announce(...a);
        return spoil ? { ...said, answer: { ...said.answer, file: { ...said.answer.file, ...wrong } } } : said;
      },
    };
    const d = device(door);
    const bytes = randomBytes(10);
    d.up.bind("compose", "draft-1");
    d.up.pick("compose", file(bytes));
    await settle(() => s.calls.length === 2 && d.states()[0] === "waiting", "the answer is not believed");
    expect(d.up.refs("compose")).toBeNull();
    spoil = false;
    await quiet();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle(() => d.states()[0] === "ready", "the file is there");
    expect(hex(Buffer.concat(s.living()[0]!.parts))).toBe(hex(bytes));
  });
});

describe("which files a letter has", () => {
  it("references are null until every file is there, in the order picked, and [] for an empty slot; the list is the same until something changed", async () => {
    const s = server();
    const d = device(s.door);
    expect(d.up.refs("compose")).toEqual([]);
    const held = gate();
    s.at.before = async (call) => { if (call === "announce two.pdf") await held.opened; };
    d.up.bind("compose", "draft-1");
    const ids = ["one.pdf", "two.pdf"].map((name) => d.up.pick("compose", file(randomBytes(3), name)));
    await settle(() => d.states()[0] === "ready", "the first is there");
    expect(d.up.refs("compose")).toBeNull();
    expect(d.up.files("compose")).toBe(d.up.files("compose"));
    held.open();
    await settle(() => d.states()[1] === "ready", "the second is there");
    expect(d.up.refs("compose")!.map((r) => r.id)).toEqual(ids);
  });

  it("two files of the same name, size and content are two files", async () => {
    const s = server();
    const d = device(s.door);
    const bytes = randomBytes(5);
    d.up.bind("compose", "draft-1");
    const [one, two] = [d.up.pick("compose", file(bytes)), d.up.pick("compose", file(bytes))];
    await settle(() => d.states().every((st) => st === "ready"), "both are there");
    expect(new Set([one, two, ...s.held.keys()]).size).toBe(2);
    await d.up.remove("compose", one);
    expect(d.up.refs("compose")!.map((r) => r.id)).toEqual([two]);
    expect(s.held.get(two)!.gone).toBe(false);
  });
});

describe("taking a file off", () => {
  it("while its announce is in the air: it is taken off at once, and the announce that arrives later finds it ended", async () => {
    const s = server();
    const d = device(s.door);
    const held = gate();
    s.at.before = async (call) => { if (call.startsWith("announce")) await held.opened; };
    d.up.bind("compose", "draft-1");
    const id = d.up.pick("compose", file(randomBytes(10)));
    await settle(() => s.calls.includes("announce plan.pdf"), "the announce is in the air");
    const gone = d.up.remove("compose", id);
    void d.up.remove("compose", id);
    expect(d.states()).toEqual(["removing"]);
    expect(d.up.refs("compose")).toBeNull();
    // The next file does not wait for the call that hangs.
    const next = d.up.pick("compose", file(randomBytes(3), "next.pdf"));
    s.at.before = async () => {};
    await gone;
    await settle(() => d.states().join() === "ready", "the next file is there");
    held.open();
    d.up.poke();
    await quiet();
    expect(d.up.refs("compose")!.map((r) => r.id)).toEqual([next]);
    expect(s.living().map((f) => f.body.id)).toEqual([next]);
    await d.up.remove("compose", next);
    expect([d.up.files("compose"), d.up.refs("compose"), s.living()]).toEqual([[], [], []]);
  });

  it("a lost announce answer: the server may have it, so it is asked to remove it", async () => {
    const s = server();
    const d = device(s.door);
    s.at.after = async (call) => { if (call.startsWith("announce")) throw network(); };
    d.up.bind("compose", "draft-1");
    const id = d.up.pick("compose", file(randomBytes(3)));
    await settle(() => s.held.size === 1 && d.states()[0] === "waiting", "the answer is lost");
    await d.up.remove("compose", id);
    expect(s.living()).toEqual([]);
  });

  it("one the server never heard of goes without a call, and a refused removal puts the file back", async () => {
    const s = server();
    const d = device(s.door);
    await d.up.remove("compose", d.up.pick("compose", file(randomBytes(3))));
    expect([d.up.files("compose"), s.calls]).toEqual([[], []]);
    d.up.bind("compose", "draft-1");
    const id = d.up.pick("compose", file(randomBytes(3)));
    await settle(() => d.states()[0] === "ready", "the file is there");
    s.at.before = async () => { throw network(); };
    await expect(d.up.remove("compose", id)).rejects.toMatchObject({ code: "network" });
    expect(d.states()).toEqual(["ready"]);
    s.at.before = async () => {};
    await d.up.remove("compose", id);
    expect(d.up.files("compose")).toEqual([]);
  });
});

describe("two devices write one letter", () => {
  const both = () => {
    const s = server();
    const [one, two] = [device(s.door), device(s.door)];
    for (const d of [one, two]) d.up.bind("compose", "draft-1");
    /** The draft's row as the server names it now, on the way to a device. */
    const row = () => s.living().map((f) => s.dto(f.body.id));
    return { s, one, two, row };
  };

  it("a file attached on one is there on the other without a byte read, and both name the same set", async () => {
    const { s, one, two, row } = both();
    one.up.pick("compose", file(randomBytes(10)));
    await settle(() => one.states()[0] === "ready", "the file is there");
    two.up.told("compose", row());
    expect(two.states()).toEqual(["ready"]);
    expect(two.up.refs("compose")).toEqual(one.up.refs("compose"));
    expect(s.calls.some((c) => c.startsWith("read"))).toBe(false);
  });

  it("one that is still being handed over there holds the letter here until it is whole", async () => {
    const { s, one, two, row } = both();
    const held = gate();
    s.at.before = async (call) => { if (call === "piece 1") await held.opened; };
    one.up.pick("compose", file(randomBytes(10)));
    await settle(() => s.calls.includes("piece 1"), "half of it is there");
    two.up.told("compose", row());
    expect([two.states(), two.up.refs("compose")]).toEqual([["coming"], null]);
    held.open();
    await settle(() => one.states()[0] === "ready", "the file is there");
    two.up.told("compose", row());
    expect([two.states(), two.up.refs("compose")]).toEqual([["ready"], one.up.refs("compose")]);
  });

  it("one taken off there leaves here, one just attached here does not, and one taken off here never comes back with an older row", async () => {
    const { one, two, row } = both();
    const id = one.up.pick("compose", file(randomBytes(3), "old.pdf"));
    await settle(() => one.states()[0] === "ready", "the file is there");
    const older = row();
    two.up.told("compose", older);
    const mine = two.up.pick("compose", file(randomBytes(3), "new.pdf"));
    await settle(() => two.states()[1] === "ready", "the second is there");
    await one.up.remove("compose", id);
    two.up.told("compose", []);
    expect(two.up.files("compose").map((f) => f.id)).toEqual([mine]);
    one.up.told("compose", older);
    expect(one.up.files("compose")).toEqual([]);
  });

  it("a device takes off what another attached", async () => {
    const { s, one, two, row } = both();
    const id = one.up.pick("compose", file(randomBytes(3)));
    await settle(() => one.states()[0] === "ready", "the file is there");
    two.up.told("compose", row());
    await two.up.remove("compose", id);
    expect(s.living()).toEqual([]);
    // The first one's row never named it: an older row says nothing, one as new as the upload says that it is gone.
    one.up.told("compose", [], 6);
    expect(one.states()).toEqual(["ready"]);
    one.up.told("compose", [], 7);
    expect(one.up.files("compose")).toEqual([]);
  });
});

describe("a letter moved into a window of its own", () => {
  it("take: a file the server has already is named by its own id, once, and leaves with a row that no longer names it after one that did", async () => {
    const s = server();
    const d = device(s.door);
    d.up.bind("compose", "draft-1");
    const bytes = randomBytes(3);
    const id = d.up.pick("compose", file(bytes));
    await settle(() => d.states()[0] === "ready", "the file is there");
    const taken = { id, filename: "plan.pdf", contentType: "application/pdf", sizeBytes: 3, contentSha256: hex(bytes) };
    const asked = s.calls.length;
    d.up.take("window", taken);
    d.up.take("window", taken);
    await quiet();
    expect(s.calls, "taking a file asks the server nothing").toHaveLength(asked);
    expect(d.up.files("window")).toEqual([
      { id, filename: "plan.pdf", contentType: "application/pdf", sizeBytes: 3, contentSha256: hex(bytes), state: "ready", refusal: null, received: 1, pieces: 1, told: false },
    ]);
    expect(d.up.refs("window")).toEqual([{ id, contentSha256: hex(bytes) }]);
    // A row that names it tells the window the letter has it; a later row that does not takes it off.
    d.up.told("window", [s.dto(id)]);
    expect(d.up.files("window")).toHaveLength(1);
    d.up.told("window", [], 7);
    expect(d.up.files("window")).toEqual([]);
    // An id this slot took off never comes back.
    d.up.take("window", taken);
    await d.up.remove("window", id);
    d.up.take("window", taken);
    expect(d.up.files("window")).toEqual([]);
  });
});

describe("the end", () => {
  it("sign-out before the first await prevents every later call, and a late answer writes nothing", async () => {
    const early = server();
    const a = device(early.door);
    a.up.bind("compose", "draft-1");
    a.up.pick("compose", file(randomBytes(3)));
    a.up.stop();
    await quiet();
    expect([early.calls, a.said]).toEqual([[], [true, false]]);

    const s = server();
    const d = device(s.door);
    const held = gate();
    s.at.before = async (call) => { if (call === "piece 0") await held.opened; };
    d.up.bind("compose", "draft-1");
    const id = d.up.pick("compose", file(randomBytes(10)));
    await settle(() => s.calls.includes("piece 0"), "a piece is in the air");
    d.up.stop();
    d.changed.mockClear();
    held.open();
    d.up.pick("compose", file(randomBytes(3)));
    d.up.bind("other", "draft-2");
    d.up.poke();
    await quiet();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(s.calls.at(-1)).toBe("piece 0");
    expect(d.changed).not.toHaveBeenCalled();
    expect([d.up.files("compose"), d.said]).toEqual([[], [true, false]]);
    await expect(d.up.fetch("draft-1", s.dto(id))).rejects.toMatchObject({ code: "stopped" });
  });

  it("sign-out while a file comes back: no byte of it is handed over", async () => {
    const s = server();
    const d = device(s.door);
    d.up.bind("compose", "draft-1");
    const id = d.up.pick("compose", file(randomBytes(3)));
    await settle(() => d.states()[0] === "ready", "the file is there");
    const held = gate();
    s.at.before = async () => { await held.opened; };
    const fetched = expect(d.up.fetch("draft-1", s.dto(id))).rejects.toMatchObject({ code: "stopped" });
    d.up.stop();
    held.open();
    await fetched;
  });

  it("a released slot stops, the other one goes on, and the working signal is said once each way", async () => {
    const s = server();
    const d = device(s.door);
    const held = gate();
    s.at.before = async (call) => { if (call.startsWith("piece")) await held.opened; };
    d.up.bind("compose", "draft-1");
    d.up.bind("reply", "draft-2");
    d.up.pick("compose", file(randomBytes(3), "one.pdf"));
    d.up.pick("reply", file(randomBytes(10), "two.pdf"));
    await settle(() => s.calls.filter((c) => c === "piece 0").length === 2, "both are on their way");
    d.up.release("compose");
    held.open();
    await settle(() => d.states("reply")[0] === "ready", "the other is there");
    expect(d.up.files("compose")).toEqual([]);
    expect(d.said).toEqual([true, false]);
  });
});

describe("a file read back", () => {
  it.each([
    ["a changed byte", (parts: Uint8Array[]) => { parts[1] = new Uint8Array(parts[1]!.map((v, i) => (i === 0 ? v ^ 1 : v))); }],
    ["one byte more", (parts: Uint8Array[]) => { parts[2] = new Uint8Array([...parts[2]!, 0]); }],
    ["one byte less", (parts: Uint8Array[]) => { parts[2] = parts[2]!.slice(1); }],
  ])("with %s is refused, never returned", async (_what, spoil) => {
    const s = server();
    const d = device(s.door);
    d.up.bind("compose", "draft-1");
    const id = d.up.pick("compose", file(randomBytes(12)));
    await settle(() => d.states()[0] === "ready", "the file is there");
    const dto = s.dto(id);
    spoil(s.held.get(id)!.parts);
    await expect(d.up.fetch("draft-1", dto)).rejects.toMatchObject({ code: "draft_file_not_whole" });
  });
});
