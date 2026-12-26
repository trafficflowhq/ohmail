import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { zipEntryName } from "../src/attachments-service.js";

describe("download-all keeps the file extension", () => {
  it("a name over the cap keeps its final extension", async () => {
    const name = zipEntryName("a".repeat(199) + ".pdf");
    expect(name).toBe("a".repeat(196) + ".pdf");
    const zip = new JSZip();
    zip.file(name, "OK");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const loaded = await JSZip.loadAsync(bytes);
    expect(Object.keys(loaded.files)).toEqual(["a".repeat(196) + ".pdf"]);
    expect(await loaded.files["a".repeat(196) + ".pdf"]!.async("string")).toBe("OK");
  });

  it("paths reduce to the basename and dot-only names stay nothing", () => {
    expect(zipEntryName("folder/report.PDF")).toBe("report.PDF");
    expect(zipEntryName("..")).toBe("");
  });
});