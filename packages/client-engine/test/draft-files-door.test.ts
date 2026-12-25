import { describe, expect, it, vi } from "vitest";
import { HttpAdapter, MutationRejectedError } from "@ohmail/client-engine";
import type { DraftFileAnnounceBody, DraftFilePieceBody } from "@ohmail/wire";

/**
 * THE CLIENT'S DOOR TO THE FILES OF A DRAFT ON THE ACCOUNT'S SERVER. The four routes are the
 * server's; this is the one small object an engine gets that calls them. Held here: what
 * `/hello` says about keeping them (three answers, never a guess), that each call names the
 * draft, the file and the piece on the way out, and that a refusal keeps its code.
 */

/** An adapter whose transport answers every request with `body` at `status`. */
function recording(body: unknown, status = 200, headers: Record<string, string> = {}) {
  const asked: Array<{ method: string; url: string; body: unknown }> = [];
  const adapter = new HttpAdapter({
    baseUrl: "http://wire.test",
    getCookie: () => null,
    fetch: async (url, init) => {
      asked.push({
        method: init?.method ?? "GET", url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "x-sync-seq": "7", ...headers } });
    },
  });
  return { adapter, asked };
}

describe("does this server keep the files of drafts", () => {
  it("a server that keeps them, one that does not, and no answer are three answers", async () => {
    const keeper = recording({ product: "ohmail", features: { draftFiles: true } });
    await expect(keeper.adapter.draftFiles.kept()).resolves.toBe(true);

    const plain = recording({ product: "ohmail", features: {} });
    await expect(plain.adapter.draftFiles.kept()).resolves.toBe(false);

    const broken = recording({ error: { code: "boom" } }, 500);
    await expect(broken.adapter.draftFiles.kept()).resolves.toBeNull();

    const foreign = new HttpAdapter({
      baseUrl: "http://wire.test",
      getCookie: () => null,
      fetch: async () => new Response("<html>not ohmail</html>", { status: 200, headers: { "content-type": "text/html" } }),
    });
    await expect(foreign.draftFiles.kept()).resolves.toBeNull();

    const thrown = new HttpAdapter({
      baseUrl: "http://wire.test",
      getCookie: () => null,
      fetch: async () => { throw new Error("network down"); },
    });
    await expect(thrown.draftFiles.kept()).resolves.toBeNull();
  });
});

describe("the four calls, as they leave", () => {
  const announceBody: DraftFileAnnounceBody = {
    id: "f1", filename: "photo.png", contentType: "image/png", sizeBytes: 3, contentSha256: "ab",
  };
  const pieceBody: DraftFilePieceBody = { piece: 0, contentBase64: "YWJj", contentSha256: "cd" };
  const file = {
    id: "f1", filename: "photo.png", contentType: "image/png", sizeBytes: 3, contentSha256: "ab",
    pieces: 1, received: 1, ready: true, keptUntil: "2026-01-02T00:00:00.000Z",
  };
  const answer = { file, pieceBytes: 4096 };

  it("the four calls name the draft, the file and the piece, and a refusal keeps its code", async () => {
    const asked: Array<{ method: string; url: string; body: unknown }> = [];
    const adapter = new HttpAdapter({
      baseUrl: "http://wire.test",
      getCookie: () => null,
      fetch: async (url, init) => {
        asked.push({
          method: init?.method ?? "GET", url,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        // Each route answers its own shape: the announce a {file, pieceBytes}, the piece upload
        // and the piece read the DTOs they name.
        const body = url.endsWith("/pieces") ? file
          : url.includes("?piece=") ? { piece: 0, contentBase64: "YWJj" } : answer;
        return new Response(JSON.stringify(body), { status: 200, headers: { "x-sync-seq": "7" } });
      },
    });
    const door = adapter.draftFiles;
    expect(door).toBeDefined();
    if (!door) throw new Error("no door");

    const announced = await door.announce("d1", announceBody);
    expect(asked.at(-1)).toEqual({ method: "POST", url: "http://wire.test/drafts/d1/files", body: announceBody });
    expect(announced.answer).toEqual(answer);
    expect(announced.seq).toBe(7);

    const placed = await door.piece("d1", "f1", pieceBody);
    expect(asked.at(-1)).toEqual({ method: "POST", url: "http://wire.test/drafts/d1/files/f1/pieces", body: pieceBody });
    expect(placed.file).toEqual(file);
    expect(placed.seq).toBe(7);

    const piece = await door.read("d1", "f1", 0);
    expect(asked.at(-1)).toEqual({ method: "GET", url: "http://wire.test/drafts/d1/files/f1?piece=0", body: undefined });
    expect(piece).toEqual({ piece: 0, contentBase64: "YWJj" });

    await door.remove("d1", "f1");
    expect(asked.at(-1)).toEqual({ method: "DELETE", url: "http://wire.test/drafts/d1/files/f1", body: undefined });

    const refused = recording({ error: { code: "draft_files_full", message: "the draft has too many files" } }, 409);
    await expect(refused.adapter.draftFiles.piece("d1", "f1", pieceBody)).rejects.toSatisfy(
      (err: unknown) => err instanceof MutationRejectedError && err.code === "draft_files_full",
    );
  });
});

describe("a stopped call", () => {
  it("an aborted signal rejects", async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = new HttpAdapter({
      baseUrl: "http://wire.test",
      getCookie: () => null,
      fetch: async (_url, init) => {
        if (init?.signal?.aborted === true) throw new Error("aborted");
        return new Response(JSON.stringify({ file: null }), { status: 200 });
      },
    });
    await expect(adapter.draftFiles.announce("d1", {
      id: "f1", filename: "photo.png", contentType: "image/png", sizeBytes: 3, contentSha256: "ab",
    }, controller.signal)).rejects.toThrow(MutationRejectedError);
  });
});

describe("a call that never comes back", () => {
  it("ends at its deadline, as one that may have arrived", async () => {
    vi.useFakeTimers();
    try {
      const adapter = new HttpAdapter({ baseUrl: "http://wire.test", getCookie: () => null, fetch: () => new Promise<Response>(() => {}) });
      const hung = expect(adapter.draftFiles.remove("d1", "f1")).rejects.toMatchObject({ code: "timeout", retryable: true });
      await vi.advanceTimersByTimeAsync(30_000);
      await hung;
    } finally {
      vi.useRealTimers();
    }
  });
});
