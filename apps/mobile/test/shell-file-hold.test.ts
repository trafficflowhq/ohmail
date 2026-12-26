/**
 * A LETTER'S FILE IS FETCHED ONCE ON THE PHONE, WHATEVER IS DONE WITH IT. Native fetches it through the HTTP door, holds
 * it for the page of one scope, and shows and saves the held bytes; nothing opens a viewer or a picker but the press
 * that asked for one. The page learns the size and, for a photo, a small picture; bytes cross only when it asks to read.
 */
import { describe, expect, it, vi } from "vitest";
import { MutationRejectedError, OhmailEngine } from "@ohmail/client-engine";
import { deliverFile, ensurePreview } from "@ohmail/app-logic/reader/attachments";
import { readRequest } from "../src/shell/bridge-kinds";
import { FileHold, pictureSize, type FileHoldDeps } from "../src/shell/file-hold";
import { HttpDoor } from "../src/shell/http-door";
import { saveAttachment } from "../src/shell/file-save";
import { showAttachment } from "../src/shell/file-show";
import type { ShellSession } from "../src/net/pairing";
import { BridgeRefused } from "../web/src/bridge";
import { phoneFileShell, phoneLook } from "../web/src/file-shell";

const SCOPE = "p0123456789abcdef0123456789abcdef";
const signal = () => new AbortController().signal;
type Got = Awaited<ReturnType<FileHoldDeps["http"]["file"]>>;

/** A JPEG's first bytes: a table, then the frame header with its height and width. */
const jpeg = (width: number, height: number): Uint8Array => Uint8Array.from([
  0xff, 0xd8, 0xff, 0xdb, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xd9,
]);
const json = (body: unknown, status: number): Got => ({ status, type: "application/json", name: null, bytes: new TextEncoder().encode(JSON.stringify(body)) });

function phone(answer: Got | (() => Promise<Got>) = { status: 200, type: "image/jpeg", name: "kiln.jpg", bytes: jpeg(4000, 3000) }) {
  const asked: string[] = [];
  const small = vi.fn(async () => "c21hbGw=");
  const world = { live: true };
  const hold = new FileHold({
    http: {
      file: async (scope, id) => {
        if (!world.live || scope !== SCOPE) return { refused: "foreignScope" };
        asked.push(id);
        return typeof answer === "function" ? answer() : answer;
      },
      stands: async (scope) => world.live && scope === SCOPE,
    },
    small,
  });
  const written: Uint8Array[] = [];
  const removed: string[] = [];
  const show = vi.fn(async () => "shown" as const);
  const pick = vi.fn(async () => "saved" as const);
  const files = {
    http: hold, cache: async (bytes: Uint8Array) => { written.push(bytes); return `cache/${written.length}`; },
    remove: async (at: string) => { removed.push(at); }, show, pick,
  };
  const prepare = (attachmentId = "att-1") => hold.prepare({ scope: SCOPE, attachmentId }, signal());
  return { hold, asked, small, world, files, written, removed, show, pick, prepare };
}

describe("one fetch for everything", () => {
  it("prepared, looked at, saved twice: one request, the exact bytes each time, and no viewer or picker before a press", async () => {
    const bytes = Uint8Array.from({ length: 512 }, (_, i) => (i * 37) & 255);
    for (const type of ["application/pdf", "application/json"]) {
      const p = phone({ status: 200, type, name: "a.pdf", bytes });
      const got = await p.prepare();
      expect(got).toEqual({ hold: "f1", size: 512 });
      expect(p.show).not.toHaveBeenCalled();
      expect(p.pick).not.toHaveBeenCalled();
      expect(p.written, "a file nobody pressed was written to the phone").toEqual([]);
      const ask = { scope: SCOPE, attachmentId: "att-1" };
      const shown = await showAttachment(ask, signal(), p.files);
      expect(shown).toEqual({ shown: type === "application/pdf" ? "shown" : "refused" });
      for (let i = 0; i < 2; i += 1) {
        expect(await saveAttachment({ ...ask, filename: "a.pdf" }, signal(), p.files)).toEqual({ saved: "saved" });
      }
      expect(p.asked).toEqual(["att-1"]);
      for (const written of p.written) expect([...written]).toEqual([...bytes]);
      expect(p.removed, "a copy made for the viewer or the picker stayed").toHaveLength(p.written.length);
    }
  });

  it("is let go by its name, and what is no longer held is fetched for the press that wants it", async () => {
    const p = phone();
    const { hold } = await p.prepare() as { hold: string };
    p.hold.release({ scope: SCOPE, hold });
    await saveAttachment({ scope: SCOPE, attachmentId: "att-1", filename: "a" }, signal(), p.files);
    expect(p.asked).toEqual(["att-1", "att-1"]);
  });
});

describe("only for the page that stands", () => {
  it("another scope, a session that ended and an ask the page took back hold nothing and read nothing", async () => {
    const p = phone();
    const { hold } = await p.prepare() as { hold: string };
    expect(await p.hold.read({ scope: SCOPE, hold })).toHaveProperty("b64");
    expect(await p.hold.read({ scope: "p-other", hold })).toEqual({ refused: "foreignScope" });
    p.world.live = false;
    const save = saveAttachment({ scope: SCOPE, attachmentId: "att-1", filename: "a" }, signal(), p.files);
    expect(await save).toEqual({ saved: "failed" });
    expect(p.pick).not.toHaveBeenCalled();
    p.world.live = true;
    expect(await p.hold.read({ scope: SCOPE, hold }), "bytes outlived the session they were fetched in").toEqual({ refused: "foreignScope" });

    let land: (got: Got) => void = () => {};
    const slow = phone(() => new Promise<Got>((r) => { land = r; }));
    const left = new AbortController();
    const asked = slow.hold.prepare({ scope: SCOPE, attachmentId: "att-1" }, left.signal);
    left.abort();
    land({ status: 200, type: "application/pdf", name: null, bytes: new Uint8Array(3) });
    expect(await asked).toEqual({ refused: "foreignScope" });
    expect(await slow.hold.read({ scope: SCOPE, hold: "f1" })).toEqual({ refused: "foreignScope" });
  });

  it("the account binding is asked at every use, as the HTTP door asks it: once it does not hold, nothing held is given", async () => {
    let bound: string | null = "acct-1";
    let rebind: () => Promise<string | null> = async () => null;
    const sent: string[] = [];
    const session = {
      profile: { accountId: "acct-1", flavor: "managed" }, standalone: false, lifetime: signal(), leave: () => {},
      boundAccount: () => bound, rebind: () => rebind(),
      send: async (path: string) => { sent.push(path); return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "application/pdf" } }); },
    } as unknown as ShellSession;
    const door = new HttpDoor({ live: () => ({ session, scope: SCOPE }), ready: () => true });
    const hold = new FileHold({ http: door });
    const prepared = async () => (await hold.prepare({ scope: SCOPE, attachmentId: "att-1" }, signal())) as { hold: string };
    const first = await prepared();
    const p = phone();
    const files = { ...p.files, http: hold };
    // A renewal that confirms the same account is waited for, and the held file serves.
    bound = null;
    rebind = async () => (bound = "acct-1");
    expect(await hold.read({ scope: SCOPE, hold: first.hold })).toHaveProperty("b64");
    expect(sent).toHaveLength(1);
    for (const lost of [async () => null, async () => (bound = "acct-2")]) {
      const { hold: held } = await prepared();
      const before = sent.length;
      bound = null;
      rebind = lost;
      expect(await hold.read({ scope: SCOPE, hold: held }), "bytes went to a page whose account is not bound").toEqual({ refused: "foreignScope" });
      expect(await saveAttachment({ scope: SCOPE, attachmentId: "att-1", filename: "a" }, signal(), files)).toEqual({ saved: "failed" });
      expect(await showAttachment({ scope: SCOPE, attachmentId: "att-1" }, signal(), files)).toEqual({ shown: "failed" });
      expect(sent).toHaveLength(before);
      bound = "acct-1";
      expect(await hold.read({ scope: SCOPE, hold: held }), "the file outlived the binding").toEqual({ refused: "foreignScope" });
    }
    expect([p.written, p.show.mock.calls, p.pick.mock.calls]).toEqual([[], [], []]);
  });

  it("a binding lost while the small picture was drawn holds nothing", async () => {
    const p = phone();
    p.small.mockImplementation(async () => { p.world.live = false; return "c21hbGw="; });
    expect(await p.prepare()).toEqual({ refused: "foreignScope" });
  });

  it("the page's end forgets every file", async () => {
    const p = phone();
    await p.prepare();
    p.hold.clear();
    expect(await p.hold.read({ scope: SCOPE, hold: "f1" })).toEqual({ refused: "foreignScope" });
  });
});

describe("what crosses to the page", () => {
  it("a photo's small picture, only of a type and a size that may be decoded, and never one too heavy", async () => {
    expect(await phone().prepare()).toMatchObject({ small: "data:image/jpeg;base64,c21hbGw=" });
    for (const [type, bytes] of [
      ["application/pdf", jpeg(40, 30)], ["image/svg+xml", jpeg(40, 30)], ["image/jpeg", jpeg(8000, 6000)], ["image/jpeg", Uint8Array.from([1, 2, 3])],
    ] as const) {
      const p = phone({ status: 200, type, name: null, bytes });
      expect(await p.prepare(), type).not.toHaveProperty("small");
      expect(p.small, `${type} was decoded unasked`).not.toHaveBeenCalled();
    }
    const heavy = phone();
    heavy.small.mockResolvedValue("A".repeat(64 * 1024 + 1));
    expect(await heavy.prepare()).not.toHaveProperty("small");
    const broken = phone();
    broken.small.mockRejectedValue(new Error("cannot decode"));
    expect(await broken.prepare(), "a photo that cannot be drawn small did not come").toMatchObject({ hold: "f1" });
  });

  it("a refusal's facts by the server's envelope, without its words; a file past the door's bound is too large", async () => {
    const said = phone({ ...json({ error: { code: "mailbox_busy", message: "words", retryable: true } }, 429), retryAfter: "90" });
    expect(await said.prepare()).toEqual({ fault: { status: 429, code: "mailbox_busy", retryable: true, retryAfter: "90" } });
    expect(await phone({ status: 502, type: null, name: null, bytes: new Uint8Array(0) }).prepare()).toEqual({ fault: { status: 502, code: null, retryable: true } });
    // A part of the file, or what something on the way made of it, is not the file: the wire's failure, asked again.
    const part = phone({ status: 206, type: "application/pdf", name: "a.pdf", bytes: new Uint8Array(2) });
    expect(await part.prepare()).toEqual({ fault: { status: 206, code: "network", retryable: true } });
    expect(await saveAttachment({ scope: SCOPE, attachmentId: "att-1", filename: "a" }, signal(), part.files)).toEqual({ saved: "failed" });
    expect(await phone({ refused: "tooLarge" }).prepare()).toEqual({ fault: { status: 413, code: "payload_too_large", retryable: false } });
    expect(await phone().prepare("../x")).toMatchObject({ fault: { status: 400 } });
  });

  it("a picture's size is read off its first bytes", () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 4, 0, 0, 0, 3, 0]);
    const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 1, 0xf0, 0]);
    const riff = (kind: string, rest: number[]) => Uint8Array.from([..."RIFF\0\0\0\0WEBP", ...kind, "\0", "\0", "\0", "\0"].map((c) => c.charCodeAt(0)).concat(rest));
    expect(pictureSize(png)).toEqual({ width: 1024, height: 768 });
    expect(pictureSize(gif)).toEqual({ width: 320, height: 240 });
    expect(pictureSize(jpeg(4000, 3000))).toEqual({ width: 4000, height: 3000 });
    expect(pictureSize(riff("VP8X", [0, 0, 0, 0, 0x3f, 1, 0, 0xef, 0, 0]))).toEqual({ width: 320, height: 240 });
    expect(pictureSize(riff("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 0x40, 1, 0xf0, 0]))).toEqual({ width: 320, height: 240 });
    // Fourteen bits of the width less one, then fourteen of the height.
    expect(pictureSize(riff("VP8L", [0x2f, 0x3f, 0xc1, 0x3b, 0]))).toEqual({ width: 320, height: 240 });
    for (const none of [new Uint8Array(0), Uint8Array.from([0xff, 0xd8, 0xff, 0xda]), new TextEncoder().encode("<svg/>")]) expect(pictureSize(none)).toBeNull();
  });
});

describe("the page's engine over the phone's hold", () => {
  /** The page's engine and file door over this phone's hold, joined as the bridge joins them. */
  async function page() {
    const p = phone();
    const handlers: Record<string, (ask: never, signal: AbortSignal) => unknown> = {
      "file.prepare": (ask, at) => p.hold.prepare(ask, at), "file.read": (ask) => p.hold.read(ask), "file.release": (ask) => p.hold.release(ask),
      "file.show": (ask, at) => showAttachment(ask, at, p.files), "file.save": (ask, at) => saveAttachment(ask, at, p.files),
    };
    const bridge = { request: async (kind: string, ask: never, opts?: { signal?: AbortSignal }) => handlers[kind]!(ask, opts?.signal ?? signal()) } as never;
    const shell = phoneFileShell(bridge, SCOPE);
    const fetched: string[] = [];
    const engine = new OhmailEngine({ adapter: {
      sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
      mutate: async () => ({ changes: [], seq: null }), withdrawSend: async () => ({ outcome: "unsupported" as const }), fetchBody: async () => null,
      listAttachments: async () => [{ id: "att-1", filename: "kiln.jpg", contentType: "image/jpeg", sizeBytes: 9, inline: false, messageId: "m1" }],
      fetchAttachment: async (id: string) => { fetched.push(id); return new Blob([]); },
    } });
    engine.stagePartsWith(shell.stage);
    await engine.loadAttachments("m1");
    const item = () => { const held = engine.attachmentsOf("m1"); return held.state === "ready" ? held.items[0]! : undefined; };
    return { ...p, engine, shell, fetched, item, look: phoneLook(bridge, SCOPE) };
  }

  it("a photo on its tile, looked at and saved is one request, and its bytes never come to the page", async () => {
    const w = await page();
    const read = vi.spyOn(w.hold, "read");
    await ensurePreview(w.engine, w.shell, "m1", "att-1");
    expect(w.item()).toMatchObject({ state: "ready", small: "data:image/jpeg;base64,c21hbGw=" });
    expect(w.item()?.objectUrl, "the small picture would stand in the look").toBeUndefined();
    expect(await w.engine.deliverAttachment("m1", "att-1", () => w.look("m1", "att-1") as Promise<boolean>)).toBe(true);
    expect(await deliverFile(w.engine, w.shell, { messageId: "m1", attachmentId: "att-1", filename: "kiln.jpg" }, null as never)).toBe("saved");
    expect(w.asked).toEqual(["att-1"]);
    expect([w.show.mock.calls.length, w.pick.mock.calls.length]).toEqual([1, 1]);
    expect(read).not.toHaveBeenCalled();
    expect(w.fetched).toEqual([]);
    w.engine.releaseAttachments("m1");
    await saveAttachment({ scope: SCOPE, attachmentId: "att-1", filename: "a" }, signal(), w.files);
    expect(w.asked, "the phone held the file past its letter").toEqual(["att-1", "att-1"]);
  });

  it("a photo that goes with a forward is looked at in the page, from its own bytes", async () => {
    const w = await page();
    await ensurePreview(w.engine, w.shell, "m1", "att-1", { view: true });
    expect([...new Uint8Array(await w.engine.attachmentBlobOf("m1", "att-1")!.arrayBuffer())]).toEqual([...jpeg(4000, 3000)]);
    expect(w.asked).toEqual(["att-1"]);
  });
});

describe("the page's half", () => {
  const raw = (kind: string, fields: object) => ({ kind, id: 1, epoch: "e1", scope: SCOPE, ...fields });
  it("the guard admits a part by id and a hold by name, in the mail app alone", () => {
    for (const ask of [raw("file.prepare", { attachmentId: "att-1" }), raw("file.read", { hold: "f1" }), raw("file.release", { hold: "f1" })]) {
      expect(readRequest(ask, "ohmail"), ask.kind).not.toHaveProperty("refused");
      expect(readRequest(ask, "ohcal"), ask.kind).toHaveProperty("refused");
    }
    expect(readRequest(raw("file.prepare", { attachmentId: "../x" }), "ohmail")).toHaveProperty("refused");
    expect(readRequest(raw("file.read", { hold: "x".repeat(33) }), "ohmail")).toHaveProperty("refused");
  });

  it("hands the engine the hold with its weight and small picture, reads and lets go by its name, and carries the end of the wait", async () => {
    const asks: { kind: string; ask: unknown }[] = [];
    let options: { signal?: AbortSignal; deadlineMs?: number } | undefined;
    const answers: Record<string, unknown> = { "file.prepare": { hold: "f1", size: 9, small: "data:image/jpeg;base64,AQ==" }, "file.read": { b64: btoa("bytes") }, "file.release": {} };
    const shell = phoneFileShell({ request: async (kind: string, ask: unknown, opts?: typeof options) => { asks.push({ kind, ask }); options ??= opts; return answers[kind]; } } as never, SCOPE);
    const stop = new AbortController();
    const part = await shell.stage("att-1", "image/jpeg", stop.signal);
    expect(part).toMatchObject({ kind: "file", size: 9, small: "data:image/jpeg;base64,AQ==" });
    expect(options?.signal).toBe(stop.signal);
    expect(options!.deadlineMs, "a slow mail server was cut at the bridge's own minute").toBeGreaterThan(180_000);
    expect(await (await part.read!()).text()).toBe("bytes");
    part.release!();
    expect(asks).toEqual([
      { kind: "file.prepare", ask: { scope: SCOPE, attachmentId: "att-1" } },
      { kind: "file.read", ask: { scope: SCOPE, hold: "f1" } },
      { kind: "file.release", ask: { scope: SCOPE, hold: "f1" } },
    ]);
  });

  it("says a server's refusal and a lost line as the engine reads them", async () => {
    const failing = (how: () => Promise<unknown>) => phoneFileShell({ request: how } as never, SCOPE).stage("att-1", "image/png");
    await expect(failing(async () => ({ fault: { status: 429, code: "rate_limited", retryable: true, retryAfter: "90" } }))).rejects.toMatchObject({ retryAfterMs: 90_000 });
    await expect(failing(async () => ({ fault: { status: 404, code: "not_found", retryable: false } }))).rejects.toMatchObject({ code: "not_found", status: 404, retryable: false });
    for (const [refused, code] of [["deadline", "timeout"], ["unreachable", "network"]] as const) {
      const said = failing(async () => { throw new BridgeRefused(refused); });
      await expect(said).rejects.toBeInstanceOf(MutationRejectedError);
      await expect(said).rejects.toMatchObject({ code, retryable: true });
    }
  });
});
