// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { ComposeAttachment, EngineDraft, EngineMessage, EngineMutation } from "@ohmail/wire";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core";
import { type FetchLike, HttpAdapter, MemoryMirrorStore, OhmailEngine } from "@ohmail/client-engine";
import { handOffComposer, readComposeRow, resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { useDraftFiles } from "@ohmail/app-logic/writing/draft-files";
import { sizeOfFile, serverFileOf } from "@ohmail/app-logic/write/files";
import {
  offerComposeWindowFiles,
  receiveComposeWindowFiles,
  takeComposeWindowFiles,
} from "../../../packages/app-logic/src/writing/compose-window-files.js";
import { mountWriting, rounds, unmountWritings } from "./_write-1-writing.js";
import { stubDom } from "./_draft-shell.js";
import en from "../messages/en.json";
import { world } from "../../../packages/api/test/_draft-files-world.js";
import { seedBody, seedMessage, seedThread } from "../../../packages/api/test/helpers.js";

/** ONE PERSON, TWO DEVICES, THE REAL ROUTES: a file attached on one stands on the letter of the other, and leaves with it. */
type MailSend = Extract<EngineMutation, { kind: "mail_send" }>;
// The server and its database run in this process: they need the platform's own Blob, which the page's lacks a method of.
Object.assign(globalThis, { Blob: NodeBlob });
const app = createApp(apiRoutes);
const engines: OhmailEngine[] = [];
afterEach(() => {
  cleanup();
  for (const e of engines.splice(0)) e.dispose();
});
const hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const attached = (bytes: Uint8Array, filename = "plan.pdf"): ComposeAttachment => ({
  filename, contentType: "application/pdf", contentBase64: Buffer.from(bytes).toString("base64"),
});

async function person(keeps = true) {
  const sent: OutboundMessage[] = [];
  const open: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) {
      sent.push(msg);
      return { providerMessageId: msg.messageId! };
    },
    async messageInSent() { return false; },
    async close() {},
  });
  const w = await world({ sendAdapter: open, takes: keeps ? "all" : "" });
  const p = await w.person();
  const deps = {
    ...w.deps,
    hello: {
      flavor: "managed", needsSetup: false, auth: { password: false, totp: false, webauthn: false, publicSignup: false },
      features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: true, scheduleFiles: false, ...(keeps ? { draftFiles: true } : {}) },
    },
  } as ApiDeps;
  const draftId = await p.draft();
  const device = async (after?: (call: string, response: Response) => void) => {
    const calls: string[] = [];
    let before: (call: string) => Promise<void> = async () => {};
    const fetch: FetchLike = async (url, init) => {
      const call = `${init?.method ?? "GET"} ${new URL(url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id")}`;
      calls.push(call);
      await before(call);
      const headers = new Headers(init?.headers as HeadersInit | undefined);
      headers.set("authorization", `Bearer ${p.token}`);
      const response = await app.handle(new Request(url, { method: init?.method ?? "GET", headers, ...(init?.body === undefined ? {} : { body: init.body as string }) }), {
        ...deps, session: null, idempotency: null,
      });
      after?.(call, response);
      return response;
    };
    const engine = new OhmailEngine({
      adapter: new HttpAdapter({ baseUrl: "http://localhost", getCookie: () => null, fetch }), store: new MemoryMirrorStore(), now: () => w.clock.now(),
    });
    engines.push(engine);
    await engine.syncOnce();
    const editor = renderHook(() => {
      const [, turn] = useState(0);
      const [files, setFiles] = useState<ComposeAttachment[]>([]);
      const [open, setOpen] = useState(true);
      const [slot, setSlot] = useState("compose");
      const [row, setDraft] = useState<string | null>(draftId);
      useState(() => engine.subscribe(() => turn((n) => n + 1)));
      const here = useDraftFiles(engine, {
        slot, draftId: row, attachments: files, open,
        add: (more) => setFiles((now) => [...now, ...more]),
        drop: (gone) => setFiles((now) => now.filter((file) => !gone.includes(file))),
        keptAfterAll: (file) => setFiles((now) => [...now, file]),
      });
      return { files, setFiles, here, setOpen, setSlot, setDraft };
    });
    const now = () => editor.result.current;
    return {
      engine, calls, now, unmount: editor.unmount,
      on: (f: (call: string) => Promise<void>) => { before = f; },
      sync: () => act(async () => { await engine.syncOnce(); }),
      attach: (...more: ComposeAttachment[]) => act(async () => now().setFiles((files) => [...files, ...more])),
      /** The person takes one off, as the editor says it. */
      takeOff: (at: number) =>
        act(async () => {
          const [before, after] = [now().files, now().files.filter((_, i) => i !== at)];
          now().setFiles(after);
          now().here.changed(before, after);
        }),

      names: () => now().files.map((file) => file.filename),
      press: (sendAt?: string): MailSend | null => now().here.press({
        kind: "mail_send", inReplyTo: null, draftId, mailboxId: p.mailboxId, subject: "s", body: "b",
        to: [{ name: null, address: "you@people.test" }], ...(now().files.length > 0 ? { attachments: now().files } : {}),
        ...(sendAt ? { sendAt } : {}),
      } as MailSend),
      row: () => engine.read().get<EngineDraft>("draft", draftId),
    };
  };
  return { w, p, sent, device, draftId };
}
const carried = (msg: OutboundMessage | undefined): Array<[string, string]> =>
  (msg?.attachments ?? []).map((a) => [a.filename ?? "", hex(new Uint8Array(a.content))]);

describe("a letter's files on every device", () => {
  it("attached on one: on the other by name and size without a byte read, and sent from there whole", async () => {
    const one = await person();
    const [a, b] = [await one.device(), await one.device()];
    const [bytes, more] = [randomBytes(1_400_000), randomBytes(20)];
    await a.attach(attached(bytes));
    await waitFor(() => expect(a.now().here.safe).toBe(true), { timeout: 20_000 });
    one.w.clock.advance(1_000);
    await a.attach(attached(more, "notes.pdf"));
    await waitFor(() => expect(a.now().here.safe && a.names().length).toBe(2), { timeout: 20_000 });
    await b.sync();
    await waitFor(() => expect(b.names()).toEqual(["plan.pdf", "notes.pdf"]));
    expect(b.now().files.map(sizeOfFile)).toEqual([1_400_000, 20]);
    expect(b.calls.some((c) => c.startsWith("GET /drafts/:id/files"))).toBe(false);
    const press = b.press()!;
    expect([press.attachments, press.draftFiles?.length]).toEqual([undefined, 2]);
    await act(async () => { await b.engine.mutate(press); });
    expect(carried(one.sent[0])).toEqual([["plan.pdf", hex(bytes)], ["notes.pdf", hex(more)]]);
  }, 60_000);

  it("nobody waits: a press before the upload is done leaves from this window, whole, and once", async () => {
    const one = await person();
    const a = await one.device();
    let open!: () => void;
    const held = new Promise<void>((resolve) => { open = resolve; });
    a.on(async (call) => { if (call.endsWith("/pieces")) await held; });
    const bytes = randomBytes(50);
    await a.attach(attached(bytes));
    await waitFor(() => expect(a.calls).toContain("POST /drafts/:id/files/:id/pieces"));
    const press = a.press()!;
    expect([press.attachments?.length, press.draftFiles]).toEqual([1, []]);
    await act(async () => { await a.engine.mutate(press); });
    expect(carried(one.sent[0])).toEqual([["plan.pdf", hex(bytes)]]);
    open();
  }, 60_000);

  it("another device's file that is not whole yet holds the press, and is named", async () => {
    const one = await person();
    const [a, b] = [await one.device(), await one.device()];
    let open!: () => void;
    const held = new Promise<void>((resolve) => { open = resolve; });
    a.on(async (call) => { if (call.endsWith("/pieces")) await held; });
    await a.attach(attached(randomBytes(50)));
    await waitFor(() => expect(a.calls).toContain("POST /drafts/:id/files/:id/pieces"));
    await b.sync();
    await waitFor(() => expect(b.names()).toEqual(["plan.pdf"]));
    expect([b.press(), b.now().here.waiting]).toEqual([null, ["plan.pdf"]]);
    await act(async () => { open(); });
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    await b.sync();
    await waitFor(() => expect(b.press()?.draftFiles).toHaveLength(1));
    expect(b.now().here.waiting).toEqual([]);
  }, 60_000);

  it("taken off on one leaves the other, and a letter that still shows it sends nothing", async () => {
    const one = await person();
    const [a, b] = [await one.device(), await one.device()];
    await a.attach(attached(randomBytes(30)), attached(randomBytes(30), "stays.pdf"));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    await b.sync();
    await waitFor(() => expect(b.names()).toHaveLength(2));
    const old = b.press()!;
    await a.takeOff(0);
    await waitFor(() => expect(a.calls).toContain("DELETE /drafts/:id/files/:id"));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    const refused = await b.engine.mutate(old);
    expect(refused).toMatchObject({ status: "rolled_back", error: { code: "draft_files_changed" } });
    expect(one.sent).toHaveLength(0);
    await b.sync();
    await waitFor(() => expect(b.names()).toEqual(["stays.pdf"]));
    expect(b.press()!.draftFiles).toHaveLength(1);
  }, 60_000);

  it("a removal the server did not take puts the file back", async () => {
    const one = await person();
    const a = await one.device();
    await a.attach(attached(randomBytes(30)));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    a.on(async (call) => { if (call.startsWith("DELETE")) throw new Error("no line"); });
    await a.takeOff(0);
    await waitFor(() => expect(a.names()).toEqual(["plan.pdf"]));
    expect(a.press()?.draftFiles).toHaveLength(1);
  }, 60_000);

  it("an editor that is emptied takes nothing off: the files stay with their draft, and come back with it", async () => {
    const one = await person();
    const a = await one.device();
    await a.attach(attached(randomBytes(30)));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    await a.sync();
    await act(async () => { a.now().setFiles([]); a.now().setSlot("another letter"); });
    expect(a.calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    // The same draft, opened again in the same editor.
    await waitFor(() => expect(a.names()).toEqual(["plan.pdf"]));
    expect(a.press()?.draftFiles).toHaveLength(1);
  }, 60_000);

  it("a file whose draft is gone goes up again with the letter that takes it over", async () => {
    const one = await person();
    const a = await one.device();
    const file = attached(randomBytes(30));
    await a.attach(file);
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    const was = a.press()!.draftFiles!;
    // Taken off elsewhere for good, as a discarded draft's files are; Undo puts the letter, and the bytes it still has, back.
    await one.p.call("DELETE", `/drafts/${one.draftId}/files/${was[0]!.id}`);
    await a.sync();
    await waitFor(() => expect(a.names()).toEqual([]));
    await act(async () => { a.now().setSlot("the letter again"); a.now().setFiles([file]); });
    await waitFor(() => expect(a.now().here.safe && a.names().length).toBe(1));
    expect(a.press()!.draftFiles![0]!.id).not.toBe(was[0]!.id);
    expect(a.press()!.draftFiles![0]!.contentSha256).toBe(was[0]!.contentSha256);
  }, 60_000);

  it("a mixed letter: the file of the other device is named, one just picked here rides, and both arrive", async () => {
    const one = await person();
    const [a, b] = [await one.device(), await one.device()];
    const [there, here] = [randomBytes(40), randomBytes(41)];
    await a.attach(attached(there));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    await b.sync();
    await waitFor(() => expect(b.names()).toEqual(["plan.pdf"]));
    b.on(async (call) => {
      if (call.endsWith("/pieces")) throw new Error("no line for uploads");
    });
    await b.attach(attached(here, "new.pdf"));
    await waitFor(() => expect(b.calls).toContain("POST /drafts/:id/files/:id/pieces"));
    const press = b.press()!;
    expect([press.attachments?.length, press.draftFiles?.length, press.draftFilesCarried?.length]).toEqual([1, 1, 1]);
    // Planned, it names both: two files may share a name, and one missing elsewhere is still told.
    expect([press.attachmentNames, b.press("2027-01-04T09:00:00.000Z")!.attachmentNames]).toEqual([undefined, ["plan.pdf", "new.pdf"]]);
    expect(b.now().here.waiting).toEqual([]);
    await act(async () => void (await b.engine.mutate(press)));
    expect(carried(one.sent[0]).sort()).toEqual([["new.pdf", hex(here)], ["plan.pdf", hex(there)]].sort());
  }, 60_000);

  it("one taken off on the other device leaves with no press from here, though this window still has its bytes", async () => {
    const one = await person();
    const [a, b] = [await one.device(), await one.device()];
    await a.attach(attached(randomBytes(40)));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    await b.sync();
    await waitFor(() => expect(b.names()).toEqual(["plan.pdf"]));
    a.on(async (call) => {
      if (call.endsWith("/pieces")) throw new Error("no line for uploads");
    });
    await a.attach(attached(randomBytes(41), "new.pdf"));
    await waitFor(() => expect(a.calls.filter((c) => c.endsWith("/files/:id/pieces")).length).toBeGreaterThan(1));
    await b.takeOff(0);
    await waitFor(() => expect(b.calls).toContain("DELETE /drafts/:id/files/:id"));
    const refused = await a.engine.mutate(a.press()!);
    expect(refused).toMatchObject({ status: "rolled_back", error: { code: "draft_files_changed" } });
    expect(one.sent).toHaveLength(0);
    await a.sync();
    await waitFor(() => expect(a.names()).toEqual(["new.pdf"]));
  }, 60_000);

  it.each(["at once", "the letter first, its files a moment later"])("a file joins no other letter: the editor turns, %s", async (how) => {
    const one = await person();
    const a = await one.device();
    a.on(async (call) => {
      if (call.endsWith("/pieces")) throw new Error("no line");
    });
    await a.attach(attached(randomBytes(40), "private.pdf"));
    await waitFor(() => expect(a.calls).toContain("POST /drafts/:id/files/:id/pieces"));
    const other = await one.p.draft();
    const turn = () => {
      a.now().setSlot("another letter");
      a.now().setDraft(other);
    };
    if (how === "at once") {
      await act(async () => {
        turn();
        a.now().setFiles([]);
      });
    } else {
      // While its row is not known yet: nothing of the last letter goes up for the next one.
      await act(async () => {
        a.now().setSlot("another letter");
        a.now().setDraft(null);
      });
      await act(async () => a.now().setFiles([]));
      await act(async () => a.now().setDraft(other));
    }
    a.on(async () => {});
    await a.sync();
    await act(async () => void a.engine.draftFilesUp!.poke());
    await a.sync();
    expect(a.names()).toEqual([]);
    expect(await one.p.named(other)).toEqual([]);
    expect(a.press()?.draftFiles).toEqual([]);
  }, 60_000);

  it("a letter moved into another window keeps its files' numbers: one taken off elsewhere since is refused, never handed over again", async () => {
    const one = await person();
    const [a, b] = [await one.device(), await one.device()];
    const bytes = randomBytes(30);
    const file = attached(bytes);
    await a.attach(file);
    await waitFor(() => expect(a.now().here.safe).toBe(true), { timeout: 20_000 });
    const old = a.press()!.draftFiles!;
    await b.sync();
    await waitFor(() => expect(b.names()).toEqual(["plan.pdf"]));
    await b.takeOff(0);
    await waitFor(() => expect(b.calls).toContain("DELETE /drafts/:id/files/:id"));
    await waitFor(async () => expect(await one.p.named(one.draftId)).toEqual([]));
    // a has not synced since the removal: it still holds the file whole, and the move carries its number and checksum.
    const owner = "letter-moved";
    const offer = offerComposeWindowFiles(owner, "letter-1", [file], (id) => a.engine.draftFilesUp!.wholeAs(id));
    expect(offer).not.toBeNull();
    const got = await new Promise<boolean>((done) => receiveComposeWindowFiles(owner, "letter-1", done));
    expect(got).toBe(true);
    const [moved] = takeComposeWindowFiles(owner, "letter-1");
    expect(serverFileOf(moved!)).toMatchObject({ slot: "", id: old[0]!.id, here: true, contentSha256: hex(bytes) });
    // c is the new window: it syncs first, so its row names no file, and takes the letter over with its files.
    const c = await one.device();
    await c.attach(moved!);
    await waitFor(
      () => expect(c.press()?.draftFiles).toEqual([{ id: old[0]!.id, contentSha256: hex(bytes) }]),
      { timeout: 20_000 },
    );
    const refused = await c.engine.mutate(c.press()!);
    expect(refused).toMatchObject({ status: "rolled_back", error: { code: "draft_files_changed" } });
    expect(one.sent).toHaveLength(0);
    expect(c.calls.filter((call) => call.includes("/files")), "nothing was handed over again").toEqual([]);
    expect(await one.p.named(one.draftId)).toEqual([]);
  }, 60_000);

  it("a removal goes through after its editor turned to another letter, and its refusal touches no other letter", async () => {
    const one = await person();
    const a = await one.device();
    await a.attach(attached(randomBytes(40)));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    let open!: () => void;
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    a.on(async (call) => {
      if (call.startsWith("DELETE")) await held;
    });
    await a.takeOff(0);
    await act(async () => a.now().setDraft(null));
    await act(async () => a.now().setSlot("another letter"));
    await act(async () => open());
    await waitFor(async () => expect(await one.p.named(one.draftId)).toEqual([]));
    expect(a.names()).toEqual([]);
  }, 60_000);

  it("a question nobody answered is asked again when the server answers something else, and the file goes up", async () => {
    const one = await person();
    const a = await one.device();
    a.on(async (call) => {
      if (call === "GET /hello") throw new Error("no line");
    });
    await a.attach(attached(randomBytes(40)));
    await waitFor(() => expect(a.calls).toContain("GET /hello"));
    a.on(async () => {});
    await a.sync();
    await waitFor(() => expect(a.now().here.safe).toBe(true));
  }, 60_000);

  it("a letter whose words were kept as a new draft takes its files along", async () => {
    const one = await person();
    const a = await one.device();
    await a.attach(attached(randomBytes(40)));
    await waitFor(() => expect(a.now().here.safe).toBe(true));
    const other = await one.p.draft();
    await a.sync();
    await act(async () => a.now().setDraft(other));
    await waitFor(async () => expect(await one.p.named(other)).toHaveLength(1));
    expect(a.names()).toEqual(["plan.pdf"]);
    expect(await one.p.named(one.draftId), "the first draft keeps its own").toHaveLength(1);
  }, 60_000);

  it("a server that keeps none: one question, no other call, and the press of always", async () => {
    const one = await person(false);
    const a = await one.device();
    const before = a.calls.length;
    const bytes = randomBytes(30);
    const file = attached(bytes);
    expect(a.calls.filter((c) => c === "GET /hello")).toEqual([]);
    await a.attach(file);
    await waitFor(() => expect(a.engine.draftFilesUp?.keptNow()).toBe(false));
    expect(a.calls.slice(before)).toEqual(["GET /hello"]);
    expect(a.press()?.attachments).toEqual([file]);
    await a.takeOff(0);
    expect([a.press()?.attachments, a.calls.slice(before)]).toEqual([undefined, ["GET /hello"]]);
  }, 60_000);

  it("a look at another device's file reads it once and whole", async () => {
    const one = await person();
    const [a, b] = [await one.device(), await one.device()];
    const bytes = randomBytes(1_200_000);
    await a.attach(attached(bytes));
    await waitFor(() => expect(a.now().here.safe).toBe(true), { timeout: 20_000 });
    await b.sync();
    await waitFor(() => expect(b.names()).toHaveLength(1));
    expect(hex(await b.now().here.read(b.now().files[0]!))).toBe(hex(bytes));
  }, 60_000);
});

async function writing(after?: (call: string, response: Response) => void) {
  stubDom();
  const one = await person();
  const remote = await one.p.whole(one.draftId);
  const a = await one.device(after);
  a.unmount();
  const w = await mountWriting({ account: { engine: a.engine, mailboxId: one.p.mailboxId }, scope: one.draftId });
  await act(async () => w.now().openDraft(a.row()!));
  await waitFor(() => expect(w.now().composeFiles.safe).toBe(true));
  const undo = async () => {
    await act(async () => w.now().discardCompose());
    await rounds(2);
    await act(async () => w.reports.find(r => r.message === en.compose.toastDiscard)!.options!.onAction!());
    await rounds(2);
  };
  return { ...one, a, w, remote, undo };
}

describe("Undo with files on the account", () => {
  afterEach(unmountWritings);

  it("Undo keeps the remote ID and never uploads a second copy", async () => {
    const { p, a, w, remote, draftId, undo } = await writing();
    const local = attached(randomBytes(30));
    const half = attached(randomBytes(40));
    const attach = (file: ComposeAttachment) => act(async () => {
      const fields = w.now().compose;
      w.now().onComposeFields({ ...fields, attachments: [...fields.attachments!, file] });
    });
    await attach(local);
    await waitFor(() => expect(w.now().composeFiles.safe).toBe(true));
    const whole = serverFileOf(local)!.id;
    const pieces = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    a.on(async call => {
      if (call.endsWith("/pieces")) await pieces.promise;
      if (call === "POST /drafts") await answer.promise;
    });
    await p.announce(draftId, crypto.randomUUID(), 15);
    await attach(half);
    await waitFor(async () => expect(await p.named(draftId)).toHaveLength(4));
    await a.sync();
    await waitFor(() => expect(w.now().compose.attachments).toHaveLength(4));
    const old = serverFileOf(half)!.id;
    a.calls.length = 0;
    await undo();
    await waitFor(() => expect(a.calls).toContain("POST /drafts"), { timeout: 5000 });
    expect(a.calls.filter(c => c.endsWith("/files"))).toEqual([]);
    expect(w.now().compose.attachments).toHaveLength(4);
    await act(async () => { answer.resolve(); pieces.resolve(); });
    await waitFor(() => expect(w.now().composeFiles.safe).toBe(true), { timeout: 5000 });
    const ids = w.now().compose.attachments!.map(f => serverFileOf(f)!.id);
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining([remote, whole]));
    expect(ids).not.toContain(old);
    expect(w.now().compose.missingAttachmentNames).toEqual(["plan.pdf"]);
    expect(a.calls.filter(c => c.endsWith("/files"))).toHaveLength(1);
    const [back] = a.engine.read().list<EngineDraft>("draft");
    expect((await p.named(back!.id)).sort()).toEqual(ids.sort());
  }, 60_000);

  it("a file removed while Undo waits for a row stays off beside a new file of the same name", async () => {
    const { p, a, w, draftId, undo } = await writing();
    const answer = Promise.withResolvers<void>();
    a.on(async call => { if (call === "POST /drafts") await answer.promise; });
    await undo();
    await waitFor(() => expect(a.calls).toContain("POST /drafts"), { timeout: 5000 });
    const replacement = attached(randomBytes(33));
    await act(async () => w.now().onComposeFields({ ...w.now().compose, attachments: [] }));
    await act(async () => w.now().onComposeFields({ ...w.now().compose, attachments: [replacement] }));
    await act(async () => answer.resolve());
    await waitFor(() => expect(w.now().composeFiles.safe).toBe(true), { timeout: 5000 });
    expect(w.now().compose.attachments?.map(sizeOfFile)).toEqual([33]);
    expect(a.calls.filter(c => c === "DELETE /drafts/:id/files/:id")).toHaveLength(1);
    expect(await p.named(readComposeRow(draftId)!)).toEqual([serverFileOf(replacement)!.id]);
  }, 60_000);

  it("Undo after a lost DELETE answer restores the deleted draft and its file", async () => {
    const { a, p, w, remote, draftId, undo } = await writing((call, response) => {
      if (call === "DELETE /drafts/:id/conditional" && response.status === 204) throw new TypeError("offline");
    });
    const withdraw = a.engine.withdrawQueued.bind(a.engine);
    const withdrawn = vi.spyOn(a.engine, "withdrawQueued").mockImplementationOnce(async key => {
      const outcome = await withdraw(key);
      await a.engine.syncOnce();
      return outcome;
    });
    await undo();
    await waitFor(() => expect(a.engine.store.isTombstoned("draft", draftId)).toBe(true));
    expect(await withdrawn.mock.results[0]!.value).toBe("withdrawn");
    await waitFor(() => expect(w.now().compose.body).toBe("b"));
    await waitFor(() => expect(w.now().composeFiles.safe).toBe(true), { timeout: 5000 });
    expect(await p.named(readComposeRow(draftId)!)).toEqual([remote]);
  }, 60_000);

  it("closing while Undo waits for DELETE keeps the words and names the missing file on reload", async () => {
    const { a, p, w, draftId, undo } = await writing();
    const answer = Promise.withResolvers<void>();
    a.on(async call => { if (call === "DELETE /drafts/:id/conditional") await answer.promise; });
    await undo();
    expect(a.calls).toContain("DELETE /drafts/:id/conditional");
    handOffComposer();
    await w.unmount();
    answer.resolve();
    await waitFor(() => expect(a.engine.store.isTombstoned("draft", draftId)).toBe(true));
    await a.sync();
    resetComposerForTest();
    const back = await mountWriting({ account: { engine: a.engine, mailboxId: p.mailboxId }, scope: draftId });
    await waitFor(() => expect(back.now().compose.body).toBe("b"));
    expect(readComposeRow(draftId)).toBeNull();
    expect(back.now().compose.missingAttachmentNames).toEqual(["plan.pdf"]);
    expect(back.now().compose.holdMissingAttachments).toBe(true);
  }, 60_000);

  it("a refused or unanswered discard never transfers files to another letter", async () => {
    const { p, a, w, remote, draftId, undo } = await writing();
    const other = await p.draft();
    await a.sync();
    const joined = await p.whole(draftId);
    const answer = Promise.withResolvers<void>();
    a.on(async call => { if (call.startsWith("DELETE")) await answer.promise; });
    await undo();
    await act(async () => w.now().openDraft(a.engine.read().get<EngineDraft>("draft", other)!));
    await rounds(4);
    await act(async () => answer.resolve());
    await waitFor(() => expect(a.calls.some(c => c.startsWith("DELETE"))).toBe(true));
    await rounds(15);
    expect((await p.named(draftId)).sort()).toEqual([remote, joined].sort());
    expect(await p.named(other)).toEqual([]);
    expect(readComposeRow(draftId)).toBe(other);
    expect(w.now().compose.attachments ?? []).toEqual([]);
    expect(a.calls.filter(c => c === "POST /drafts")).toEqual([]);
  }, 60_000);
});

describe("a letter that gets another row while a file of it is on the account alone", () => {
  afterEach(unmountWritings);

  async function forwardFromDrafts() {
    const { p, a, w, write, sent } = await replying();
    const draftId = await write("forward", "With the plan.");
    handOffComposer();
    await w.unmount();
    const remote = await p.whole(draftId);
    await a.sync();
    resetComposerForTest();
    const back = await mountWriting({ account: { engine: a.engine, mailboxId: p.mailboxId }, scope: draftId });
    await act(async () => back.now().openDraft(a.engine.read().get<EngineDraft>("draft", draftId)!));
    return { p, a, w: back, remote, draftId, sent };
  }

  it.each(["new letter", "forward"])("the other device saved, this %s is written on: its words become a new draft, and the file is named, never left out in silence", async (mode) => {
    const { p, a, w, remote, draftId, sent } = mode === "forward" ? await forwardFromDrafts() : await writing();
    await waitFor(() => expect(w.now().compose.attachments?.map(file => file.filename)).toEqual(["plan.pdf"]));
    expect((await p.call("PUT", `/drafts/${draftId}`, { body: "words of the other device" })).status).toBe(200);
    await act(async () => w.now().onComposeFields({ ...w.now().compose, to: "you@people.test", body: "written here on the older words" }));
    await waitFor(() => expect(readComposeRow(draftId)).not.toBe(draftId), { timeout: 15_000 });
    await waitFor(() => expect(w.now().compose.attachments ?? []).toEqual([]));
    expect(w.now().compose.missingAttachmentNames, "the letter says which file it has no more").toEqual(["plan.pdf"]);
    expect(w.now().compose.holdMissingAttachments, "and does not leave before the person has seen that").toBe(true);
    expect(await p.named(draftId), "the first draft keeps its file").toEqual([remote]);
    await act(async () => w.now().sendCompose());
    await rounds(20);
    expect(a.calls.filter(call => call.endsWith("/send"))).toEqual([]);
    expect(sent).toHaveLength(0);
    handOffComposer();
    await w.unmount();
    await a.sync();
    resetComposerForTest();
    const back = await mountWriting({ account: { engine: a.engine, mailboxId: p.mailboxId }, scope: draftId });
    await waitFor(() => expect(back.now().compose.missingAttachmentNames).toEqual(["plan.pdf"]));
    await act(async () => back.now().sendCompose());
    await rounds(20);
    expect(a.calls.filter(call => call.endsWith("/send"))).toEqual([]);
    await act(async () => back.now().onComposeFields({ ...back.now().compose, missingAttachmentNames: [] }));
    await act(async () => back.now().sendCompose());
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 8_000 });
  }, 60_000);
});

/** A letter that arrived, and the real editor over the real routes, for a reply or a forward of it. */
async function replying() {
  stubDom();
  const one = await person();
  const threadId = await seedThread(one.w.db, { accountId: one.p.accountId, subject: "the plan" });
  const { id: letter } = await seedMessage(one.w.db, {
    accountId: one.p.accountId, mailboxId: one.p.mailboxId, threadId, subject: "the plan", folder: "INBOX", date: new Date(), arrivedAt: new Date(),
  });
  await seedBody(one.w.db, { messageId: letter });
  const a = await one.device();
  a.unmount();
  const w = await mountWriting({ account: { engine: a.engine, mailboxId: one.p.mailboxId }, scope: one.p.accountId });
  /** The drafts this editor made. */
  const rows = () => a.engine.read().list<EngineDraft>("draft").filter((d) => d.id !== one.draftId);
  const write = async (mode: "reply" | "forward", words: string): Promise<string> => {
    await act(async () => (mode === "reply" ? w.now().openReply(letter) : w.now().openForward(letter)));
    await rounds(4);
    if (mode === "forward") await act(async () => w.now().setReplyEnvelope({ to: "you@people.test", cc: "", bcc: "" }));
    await act(async () => w.now().onReplyBody({ text: words, html: "" }));
    await waitFor(() => expect(rows()).toHaveLength(1), { timeout: 15_000 });
    return rows()[0]!.id;
  };
  return { ...one, server: one.w, a, w, letter, rows, write };
}

describe("a reply with a file on the account, on a real server", () => {
  afterEach(unmountWritings);

  it("its draft has a version: Discard puts the reply away, the file waits, and Undo brings it back", async () => {
    const { a, p, w: writing, server, rows, write } = await replying();
    const row = await write("reply", "With the plan.");
    const file = attached(randomBytes(30));
    await act(async () => writing.now().setReplyAttachments([file]));
    await waitFor(async () => expect(await p.named(row)).toHaveLength(1), { timeout: 15_000 });
    await waitFor(() => expect(writing.now().replyFiles.safe).toBe(true));
    const kept = serverFileOf(file)!.id;
    expect(a.engine.confirmedDraft?.(row)?.contentRevision, "the guard of a discard has its version").toMatch(/^[0-9a-f]{64}$/);
    await act(async () => writing.now().discardReply());
    await waitFor(() => expect(writing.replyTo()).toBeNull());
    await waitFor(() => expect(a.calls).toContain("DELETE /drafts/:id/conditional"));
    await waitFor(async () => expect((await p.call("GET", `/drafts/${row}`)).status).toBe(404));
    expect(writing.reports.map((r) => r.message)).toEqual([en.compose.toastDiscard]);
    const waits = await server.row(kept);
    expect([waits.draftId, waits.dekEnc !== null], "the file waits for the Undo").toEqual([row, true]);
    await act(async () => writing.reports[0]!.options!.onAction!());
    await waitFor(() => expect(writing.now().replyAttachments.map((f) => f.filename)).toEqual(["plan.pdf"]), { timeout: 8_000 });
    expect(writing.now().missingReplyFiles).toEqual([]);
    await waitFor(() => expect(rows()).toHaveLength(1), { timeout: 15_000 });
    await waitFor(async () => expect(await p.named(rows()[0]!.id)).toHaveLength(1), { timeout: 15_000 });
  }, 90_000);

  it.each(["with a file", "without one"])("its first save is still on the line, %s: Discard puts it away all the same, and the draft goes when it lands", async (how) => {
    const { a, w, letter, rows } = await replying();
    // This session knows that the server keeps files: a letter with one was open before.
    await a.engine.draftFilesUp!.kept();
    const line = Promise.withResolvers<void>();
    a.on(async (call) => { if (call === "POST /drafts") await line.promise; });
    await act(async () => w.now().openReply(letter));
    await rounds(4);
    await act(async () => w.now().onReplyBody({ text: "With the plan.", html: "" }));
    if (how === "with a file") await act(async () => w.now().setReplyAttachments([attached(randomBytes(30))]));
    await waitFor(() => expect(a.calls).toContain("POST /drafts"), { timeout: 15_000 });
    expect(rows().map((d) => d.contentRevision), "no version yet").toEqual([undefined]);
    await act(async () => w.now().discardReply());
    await waitFor(() => expect(w.replyTo()).toBeNull());
    expect(w.reports.map((r) => r.message)).toEqual([en.compose.toastDiscard]);
    await act(async () => line.resolve());
    await waitFor(() => expect(a.calls).toContain("DELETE /drafts/:id"), { timeout: 15_000 });
    await waitFor(() => expect(rows()).toEqual([]));
  }, 90_000);
});

describe("a reply or a forward that gets another row while a file of it is on the account alone", () => {
  afterEach(unmountWritings);

  it.each(["reply", "forward"] as const)("the other device saved, this %s is written on: the file is named and Send waits", async (mode) => {
    const { a, w, p, letter, rows, write, sent } = await replying();
    const row = await write(mode, "With the plan.");
    const remote = await p.whole(row);
    await a.sync();
    await waitFor(() => expect(w.now().replyAttachments.map((f) => serverFileOf(f)?.here)).toEqual([false]), { timeout: 8_000 });
    expect((await p.call("PUT", `/drafts/${row}`, { body: "words of the other device" })).status).toBe(200);
    await act(async () => w.now().onReplyBody({ text: "With the plan, written on here.", html: "" }));
    await waitFor(() => expect(rows()).toHaveLength(2), { timeout: 15_000 });
    await waitFor(() => expect(w.now().replyAttachments).toEqual([]));
    expect(w.now().missingReplyFiles, "the letter says which file it has no more").toEqual(["plan.pdf"]);
    a.calls.length = 0;
    await act(async () => w.now().sendReply(letter));
    await rounds(20);
    expect([a.calls.filter((c) => c.endsWith("/send")), sent.length], "and does not leave without it").toEqual([[], 0]);
    expect(await p.named(row), "the first draft keeps its file").toEqual([remote]);
  }, 90_000);

  it.each(["reply", "forward"] as const)("reopened with a file whose name the draft never held: the other device saved, the %s is written on, and the file is named", async (mode) => {
    const { a, w, p, letter, rows, write, sent } = await replying();
    const row = await write(mode, "With the plan.");
    handOffComposer();
    await w.unmount();
    // The file reached the server, and no save of this editor ever wrote its name into the draft.
    const remote = await p.whole(row);
    await a.sync();
    resetComposerForTest();
    const back = await mountWriting({ account: { engine: a.engine, mailboxId: p.mailboxId }, scope: p.accountId });
    if (mode === "forward") {
      const original = a.engine.read().get<EngineMessage>("message", letter)!;
      await act(async () => back.now().restoreMessageDraft(original, [], {
        current: () => true, tryDraft: draft => draft.id === row, opened: () => {},
      }));
    } else {
      await act(async () => back.now().openDraft(a.engine.read().get<EngineDraft>("draft", row)!));
    }
    await waitFor(() => expect(back.replyTo()).toBe(letter));
    await waitFor(() => expect(back.now().replyAttachments.map((f) => serverFileOf(f)?.here)).toEqual([false]), { timeout: 8_000 });
    expect((await p.call("PUT", `/drafts/${row}`, { body: "words of the other device" })).status).toBe(200);
    await act(async () => back.now().onReplyBody({ text: "With the plan, written on here.", html: "" }));
    await waitFor(() => expect(rows()).toHaveLength(2), { timeout: 15_000 });
    await waitFor(() => expect(back.now().replyAttachments).toEqual([]));
    expect(back.now().missingReplyFiles, "the letter says which file it has no more").toEqual(["plan.pdf"]);
    expect(await p.named(row), "the first draft keeps its file").toEqual([remote]);
    await act(async () => back.now().sendReply(letter));
    await rounds(20);
    expect(a.calls.filter(call => call.endsWith("/send"))).toEqual([]);
    expect(sent).toHaveLength(0);
    await act(async () => back.now().removeMissingReplyFiles());
    await act(async () => back.now().sendReply(letter));
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 8_000 });
  }, 90_000);
});
