import { describe, expect, it } from "vitest";
import { HttpAdapter } from "../src/index.js";
import { letterOf, letterRecord, opened, onItsRow, type DraftSave, type LetterLedger } from "../src/engine/letter-save.js";

describe("discard against an older server", () => {
  it("keeps a newer draft when the server does not support conditional discard", async () => {
    let body: string | null = "Newer words";
    const adapter = new HttpAdapter({
      baseUrl: "http://localhost",
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        if (init?.method === "DELETE" && path === "/drafts/one") {
          body = null; // An older server ignores query parameters on its delete route.
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      },
    });
    await expect(adapter.mutate({ kind: "draft_discard", draftId: "one", ifContentRevision: "a".repeat(64) }, {
      idempotencyKey: "discard",
    })).rejects.toMatchObject({ code: "discard_unsupported" });
    expect(body).toBe("Newer words");
  });

  it("Undo's source travels only on the first save", async () => {
    const posts: Record<string, unknown>[] = [];
    const puts: Record<string, unknown>[] = [];
    const adapter = new HttpAdapter({
      baseUrl: "http://localhost",
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        if (init?.method === "POST" && path === "/drafts") {
          posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(JSON.stringify({ id: "row-1", contentRevision: "b".repeat(64) }), { status: 201 });
        }
        if (init?.method === "PUT" && path === "/drafts/row-1") {
          puts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(JSON.stringify({ id: "row-1", contentRevision: "c".repeat(64) }), { status: 200 });
        }
        return new Response(null, { status: 404 });
      },
    });
    const first: DraftSave = {
      kind: "draft_save", draftId: null, mailboxId: "mb", subject: "Plans", body: "one", to: [], cc: [], bcc: [],
      filesOf: "discarded",
    };
    await adapter.mutate(first, { idempotencyKey: "key" });
    // The answer was lost: the create goes again under its key, and it still names the source.
    await adapter.mutate(first, { idempotencyKey: "key" });
    expect(posts.map((p) => p.filesOf)).toEqual(["discarded", "discarded"]);
    // The row's own saves never carry it, not even a mutation that still holds the field.
    await adapter.mutate({ ...first, draftId: "row-1" }, { idempotencyKey: "put-key" });
    expect(puts).toHaveLength(1);
    expect(puts[0]).not.toHaveProperty("filesOf");

    // The pending create survives a disk round-trip with its source.
    const l: LetterLedger = {};
    opened(l, first, "key", 1, () => "spare");
    const onDisk = JSON.stringify({ id: "entry", at: 1, ...letterRecord({ key: "key", mutation: first, letter: l }) });
    expect((letterOf(JSON.parse(onDisk)).mutation as DraftSave).filesOf).toBe("discarded");

    // Newer words under the same key: the same letter keeps its source, and the create that goes
    // out still carries it.
    const later: DraftSave = { ...first, body: "two" };
    opened(l, later, "key", 2, () => "spare");
    const moved = letterOf(JSON.parse(JSON.stringify({ id: "entry", at: 2, ...letterRecord({ key: "key", mutation: later, letter: l }) })));
    expect((moved.mutation as DraftSave).filesOf).toBe("discarded");
    await adapter.mutate(moved.mutation as DraftSave, { idempotencyKey: "spare" });
    expect(posts.at(-1)).toMatchObject({ filesOf: "discarded", body: "two" });

    // Once the letter has its row, the save is an edit and the source is no longer carried.
    const edit = onItsRow(later, { id: "row-1", revision: "b".repeat(64) });
    expect(edit).not.toHaveProperty("filesOf");
  });

  it("an older server ignores the optional source and answers a normal draft", async () => {
    const asked: string[] = [];
    const adapter = new HttpAdapter({
      baseUrl: "http://localhost",
      fetch: async (url, init) => {
        asked.push(`${init?.method} ${new URL(url).pathname}`);
        if (init?.method === "POST" && new URL(url).pathname === "/drafts") {
          // A normal 201: the older server never heard of the field and answers the draft it knows.
          return new Response(JSON.stringify({ id: "row-9", contentRevision: "b".repeat(64) }), { status: 201 });
        }
        return new Response(null, { status: 404 });
      },
    });
    const done = await adapter.mutate({
      kind: "draft_save", draftId: null, mailboxId: "mb", subject: "Plans", body: "one", to: [], cc: [], bcc: [],
      filesOf: "discarded",
    }, { idempotencyKey: "key" });
    expect(done.entityId).toBe("row-9");
    // One POST, and no retry, no second create and no edit behind it.
    expect(asked).toEqual(["POST /drafts"]);
  });

  it("the file guard is optional and the existing revision stays intact", async () => {
    const seen: URLSearchParams[] = [];
    const paths: string[] = [];
    const adapter = new HttpAdapter({
      baseUrl: "http://localhost",
      fetch: async (url) => {
        paths.push(new URL(url).pathname);
        seen.push(new URL(url).searchParams);
        return new Response(null, { status: 204 });
      },
    });
    const rev = "a".repeat(64);
    const digestOf = async (text: string): Promise<string> =>
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
        .map((b) => b.toString(16).padStart(2, "0")).join("");
    const discard = (undoFileIds?: readonly string[]) =>
      adapter.mutate({ kind: "draft_discard", draftId: "one", ifContentRevision: rev, ...(undoFileIds !== undefined ? { undoFileIds } : {}) }, {
        idempotencyKey: `discard-${seen.length}`,
      });
    await discard();
    await discard([]);
    await discard(["b", "a", "b"]);
    // The stated version rides every request unchanged, and the ordinary one is the request it always was.
    expect(seen.map((q) => q.get("ifContentRevision"))).toEqual([rev, rev, rev]);
    expect(seen[0]!.toString()).toBe(`ifContentRevision=${rev}`);
    expect(seen[1]!.get("undoFiles")).toBe(await digestOf("[]"));
    expect(seen[2]!.get("undoFiles")).toBe(await digestOf('["a","b"]'));

    // A guard that cannot be stated refuses, and never falls back to a plain delete.
    seen.length = 0;
    paths.length = 0;
    await expect(adapter.mutate({ kind: "draft_discard", draftId: "one", undoFileIds: [] }, { idempotencyKey: "no-rev" }))
      .rejects.toMatchObject({ retryable: false });
    expect(paths).toEqual([]);
  });
});