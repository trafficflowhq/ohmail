import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { AttachmentsService, type OpenAdapter } from "../src/attachments-service.js";

describe("download-all keeps reserved Windows device names extractable", () => {
  it("underscores reserved basenames and suffices the collision, leaving lookalikes alone", async () => {
    const filenames = ["Aux.csv", "_Aux.csv", "COM1.log", "COM10.log"];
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
    const expected = ["_Aux.csv", "_Aux (2).csv", "_COM1.log", "COM10.log"];
    expect(Object.keys(loaded.files)).toEqual(expected);
    const bodies = await Promise.all(expected.map((k) => loaded.files[k]!.async("string")));
    expect(bodies).toEqual(["2", "3", "4", "5"]);
  });
});