import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { AttachmentsService, type OpenAdapter } from "../src/attachments-service.js";

describe("download-all when names differ only in case or unicode spelling", () => {
  it("suffices the duplicates so every entry lands at its own path", async () => {
    const filenames = ["Café.pdf", "CAFÉ (2).PDF", "Cafe\u0301.pdf", "_ERRORS.TXT", "note.txt"];
    const parts = filenames.map((filename, i) => ({
      id: String(i + 2), messageId: "m", filename, contentType: "text/plain",
      partId: String(i + 2), contentSha256: null, mailboxId: "box", locator: {}, sizeBytes: 1,
    }));
    const service = new AttachmentsService();
    Object.defineProperty(service, "resolveTargets", { value: async () => parts });
    const openAdapter: OpenAdapter = async () => ({
      fetchPart: async (_loc, partId) => ({
        contentType: "text/plain", filename: null, body: new TextEncoder().encode(partId ?? ""),
      }),
      close: async () => {},
    });

    const { zip } = await service.downloadAll(
      {} as Parameters<AttachmentsService["downloadAll"]>[0],
      { messageId: "m" },
      { openAdapter },
    );
    const loaded = await JSZip.loadAsync(zip);
    const expected = ["Café.pdf", "CAFÉ (2).PDF", "Cafe\u0301 (3).pdf", "_ERRORS (2).TXT", "note.txt"];
    expect(Object.keys(loaded.files)).toEqual(expected);
    const bodies = await Promise.all(expected.map((k) => loaded.files[k]!.async("string")));
    expect(bodies).toEqual(["2", "3", "4", "5", "6"]);
  });
});