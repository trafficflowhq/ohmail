import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { zipEntryName } from "../src/attachments-service.js";

describe("download-all cuts a long name only at a whole character", () => {
  it("the bare cap cut drops half a camera rather than keep it", async () => {
    const name = zipEntryName("a".repeat(199) + "📷Scan");
    const zip = new JSZip();
    zip.file(name, "OK");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const loaded = await JSZip.loadAsync(bytes);
    expect(Object.keys(loaded.files)).toEqual(["a".repeat(199)]);
    expect(await loaded.files["a".repeat(199)]!.async("string")).toBe("OK");
  });

  it("a pair that fits inside the cap stays whole", () => {
    expect(zipEntryName("a".repeat(198) + "📷Scan")).toBe("a".repeat(198) + "📷");
  });
});