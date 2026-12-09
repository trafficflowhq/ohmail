/**
 * A LETTER'S FILE, SAVED FROM THE SHELL. The page names a part and its sender's name for it, and nothing more crosses:
 * native fetches the part through the HTTP door, the name offered to the system's picker is a plain name, the cached
 * copy is gone whatever happened, and a malformed id, the calendar's app or a refused fetch writes nothing.
 */
import { describe, expect, it } from "vitest";
import { readRequest } from "../src/shell/bridge-kinds";
import { cleanFileName, cleanMime, NAME_MAX, saveAttachment, type FileSaveDeps } from "../src/shell/file-save";

const SCOPE = "p0123456789abcdef0123456789abcdef";

function world(answer: { status: number; type?: string; b64?: string } | { refused: "foreignScope" }, picked: "saved" | "cancelled" | Error = "saved") {
  const asked: { path: string; scope: string; method: string }[] = [];
  const cached: Uint8Array[] = [];
  const removed: string[] = [];
  const offered: { name: string; mime: string }[] = [];
  const deps: FileSaveDeps = {
    http: {
      file: async (scope, attachmentId) => {
        asked.push({ path: `/attachments/${encodeURIComponent(attachmentId)}`, scope, method: "GET" });
        if ("refused" in answer) return answer;
        return {
          status: answer.status,
          type: answer.type ?? null,
          name: null,
          bytes: Uint8Array.from(atob(answer.b64 ?? ""), (c) => c.charCodeAt(0)),
        };
      },
    },
    cache: async (bytes) => { cached.push(bytes); return `cache/${cached.length}`; },
    pick: async (_at, name, mime) => {
      offered.push({ name, mime });
      if (picked instanceof Error) throw picked;
      return picked;
    },
    remove: async (at) => { removed.push(at); },
  };
  return { deps, asked, cached, removed, offered };
}

const ask = (attachmentId: string, filename: string) => ({ scope: SCOPE, attachmentId, filename });
const signal = () => new AbortController().signal;

describe("the save kind at the bridge's guard", () => {
  const raw = (fields: object) => ({ kind: "file.save", id: 1, epoch: "e1", ...fields });
  it("admits a part by id in the mail app, and refuses a step, a path, or the calendar's app", () => {
    expect(readRequest(raw(ask("att-1", "Invoice.pdf")), "ohmail")).not.toHaveProperty("refused");
    for (const id of ["..", ".", "a/b", "a\\b", "%2e%2e", "", "x".repeat(300)]) {
      expect(readRequest(raw(ask(id, "a.pdf")), "ohmail"), id).toHaveProperty("refused");
    }
    expect(readRequest(raw(ask("att-1", "a.pdf")), "ohcal")).toHaveProperty("refused");
    expect(readRequest(raw({ scope: SCOPE, attachmentId: "att-1", filename: 7 }), "ohmail")).toHaveProperty("refused");
  });
});

describe("saving a part", () => {
  it("fetches the part through the door by its id, offers a plain name to the picker, and removes the copy", async () => {
    const w = world({ status: 200, type: "application/pdf; name=x", b64: btoa("%PDF-1") });
    await expect(saveAttachment(ask("att-1", "../../etc/Invoice.pdf"), signal(), w.deps)).resolves.toEqual({ saved: "saved" });
    expect(w.asked).toEqual([{ path: "/attachments/att-1", scope: SCOPE, method: "GET" }]);
    expect(new TextDecoder().decode(w.cached[0])).toBe("%PDF-1");
    expect(w.offered).toEqual([{ name: "Invoice.pdf", mime: "application/pdf" }]);
    expect(w.removed).toEqual(["cache/1"]);
  });

  it("removes the cached copy when the person puts the picker away, and when the picker fails", async () => {
    const cancelled = world({ status: 200, b64: btoa("x") }, "cancelled");
    await expect(saveAttachment(ask("att-1", "a.txt"), signal(), cancelled.deps)).resolves.toEqual({ saved: "cancelled" });
    expect(cancelled.removed).toEqual(["cache/1"]);
    const failed = world({ status: 200, b64: btoa("x") }, new Error("no activity"));
    await expect(saveAttachment(ask("att-1", "a.txt"), signal(), failed.deps)).resolves.toEqual({ saved: "failed" });
    expect(failed.removed).toEqual(["cache/1"]);
  });

  it("writes nothing for a refused fetch, an answer that is not the part, or a malformed id", async () => {
    for (const answer of [{ refused: "foreignScope" as const }, { status: 403 }, { status: 404 }]) {
      const w = world(answer);
      await expect(saveAttachment(ask("att-1", "a.pdf"), signal(), w.deps)).resolves.toEqual({ saved: "failed" });
      expect(w.cached).toEqual([]);
      expect(w.offered).toEqual([]);
    }
    const w = world({ status: 200, b64: btoa("x") });
    await expect(saveAttachment(ask("..", "a.pdf"), signal(), w.deps)).resolves.toEqual({ saved: "failed" });
    expect(w.asked).toEqual([]);
  });
});

describe("the name and type offered to the picker", () => {
  it("keeps the last segment, drops control and direction marks and leading dots, and never answers empty", () => {
    expect(cleanFileName("C:\\Users\\x\\report.docx")).toBe("report.docx");
    expect(cleanFileName("a/b/c.txt")).toBe("c.txt");
    expect(cleanFileName("invoice\u202Efdp.exe")).toBe("invoicefdp.exe");
    expect(cleanFileName("line\nbreak\u0000.txt")).toBe("linebreak.txt");
    expect(cleanFileName("..hidden")).toBe("hidden");
    for (const empty of ["", "..", "/", "\u202E", "   "]) expect(cleanFileName(empty), JSON.stringify(empty)).toBe("attachment");
  });

  it("caps a long name and keeps its extension", () => {
    const long = cleanFileName(`${"a".repeat(400)}.pdf`);
    expect(long.length).toBe(NAME_MAX);
    expect(long.endsWith(".pdf")).toBe(true);
  });

  it("passes a well-formed media type and makes anything else plain bytes", () => {
    expect(cleanMime("image/PNG; charset=x")).toBe("image/png");
    for (const bad of [undefined, "", "text", "text/html\r\nx: y", "../x"]) expect(cleanMime(bad)).toBe("application/octet-stream");
  });
});

describe("the saved file is the sender's bytes, exactly", () => {
  /* The door and the save together, over a server that answers the part's own bytes and media type. */
  async function savedThroughTheDoor(bytes: Uint8Array, type: string) {
    const { HttpDoor } = await import("../src/shell/http-door");
    let left = false;
    const send = async () => new Response(bytes.slice(), { status: 200, headers: { "content-type": type } });
    const session = {
      profile: { id: "a", origin: "https://mail.example.test", accountId: "acct-1", apiBase: null },
      bearer: null, fetch: send, send, ownerKey: "o", standalone: false,
      verifyIdentity: async () => ({ kind: "verified" }), boundAccount: () => "acct-1",
      lifetime: new AbortController().signal, leave: () => { left = true; }, oldCopy: null,
    };
    const door = new HttpDoor({ live: () => ({ session: session as never, scope: SCOPE }), ready: () => true });
    const cached: Uint8Array[] = [];
    const saved = await saveAttachment(ask("att-1", "f"), signal(), {
      http: door,
      cache: async (b) => { cached.push(b); return "cache/1"; },
      pick: async () => "saved",
      remove: async () => {},
    });
    return { saved, cached: cached[0], left };
  }

  it("keeps text that is not UTF-8, a byte-order mark, a binary file and an empty one byte for byte", async () => {
    const latin1 = Uint8Array.from([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x0a, 0xff]);
    const bom = Uint8Array.from([0xef, 0xbb, 0xbf, 0x68, 0x69]);
    const binary = Uint8Array.from({ length: 512 }, (_, i) => (i * 37) & 0xff);
    for (const [bytes, type] of [
      [latin1, "text/plain; charset=iso-8859-1"], [bom, "text/csv"], [binary, "application/octet-stream"],
      [new Uint8Array(0), "text/plain"],
    ] as const) {
      const got = await savedThroughTheDoor(bytes, type);
      expect(got.saved, type).toEqual({ saved: "saved" });
      expect([...(got.cached ?? [])], type).toEqual([...bytes]);
    }
  });

  it("names the file as the server's disposition does, the encoded spelling first", async () => {
    const { HttpDoor } = await import("../src/shell/http-door");
    const named = async (disposition: string | null) => {
      const send = async () => new Response(Uint8Array.from([1]), {
        status: 200, headers: { "content-type": "application/pdf", ...(disposition ? { "content-disposition": disposition } : {}) },
      });
      const session = {
        profile: { id: "a", origin: "https://mail.example.test", accountId: "acct-1", apiBase: null },
        bearer: null, fetch: send, send, ownerKey: "o", standalone: false,
        verifyIdentity: async () => ({ kind: "verified" }), boundAccount: () => "acct-1",
        lifetime: new AbortController().signal, leave: () => {}, oldCopy: null,
      };
      const door = new HttpDoor({ live: () => ({ session: session as never, scope: SCOPE }), ready: () => true });
      const got = await door.file(SCOPE, "att-1", signal());
      return "refused" in got ? null : got.name;
    };
    expect(await named(`attachment; filename="Invoice M_rz.pdf"; filename*=UTF-8''Invoice%20M%C3%A4rz.pdf`)).toBe("Invoice März.pdf");
    expect(await named(`attachment; filename="plain.pdf"`)).toBe("plain.pdf");
    expect(await named(null)).toBeNull();
  });

  it("reads a JSON file as a file, never as an answer naming an account", async () => {
    const json = new TextEncoder().encode(JSON.stringify({ accountId: "acct-other", note: "a file a sender attached" }));
    const got = await savedThroughTheDoor(json, "application/json");
    expect(got.saved).toEqual({ saved: "saved" });
    expect([...(got.cached ?? [])]).toEqual([...json]);
    expect(got.left, "a file's words never end the session").toBe(false);
  });
});
