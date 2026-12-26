import { describe, it, expect } from "vitest";
import { zipEntryName } from "../src/attachments-service.js";

// A zip entry is written to a filesystem: the name must stay inside 255 UTF-8 bytes with room
// for the de-duplication suffix, not just inside the 200-character cap.
describe("download-all keeps long international names inside a filesystem byte cap", () => {
  it("a CJK stem is cut by bytes, keeping the extension whole", () => {
    // Multibyte characters: the character count alone lets the name overflow the byte cap.
    expect(zipEntryName("報".repeat(90) + ".pdf")).toBe("報".repeat(81) + ".pdf");
  });

  it("a wide emoji stem is cut by bytes too", () => {
    expect(zipEntryName("📷".repeat(64) + ".jpg")).toBe("📷".repeat(61) + ".jpg");
  });

  it("a pair that fits inside both bounds stays whole", () => {
    expect(zipEntryName("a".repeat(198) + "📷Scan")).toBe("a".repeat(198) + "📷");
  });
});