import { describe, expect, it } from "vitest";
import { cleanDisplayName } from "../src/mailbox-address.js";

describe("cleanDisplayName angle wrappers", () => {
  it("strips the double angle pair in both directions", () => {
    expect(cleanDisplayName("«Lena Weiß»")).toBe("Lena Weiß");
    expect(cleanDisplayName("»Jan Meier«")).toBe("Jan Meier");
  });

  it("strips the single angle pair in both directions", () => {
    expect(cleanDisplayName("‹ Mia Roth ›")).toBe("Mia Roth");
    expect(cleanDisplayName("›O’Neil‹")).toBe("O’Neil");
  });

  it("keeps an incomplete angle pair unchanged", () => {
    expect(cleanDisplayName("«Lena Weiß«")).toBe("«Lena Weiß«");
  });
});