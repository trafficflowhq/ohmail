import { describe, expect, it } from "vitest";
import { cleanDisplayName } from "../src/mailbox-address.js";

describe("cleanDisplayName wrappers", () => {
  it("strips one German low-high double pair", () => {
    expect(cleanDisplayName(" „Lena Weiß“ ")).toBe("Lena Weiß");
  });

  it("strips one German low single pair", () => {
    expect(cleanDisplayName("‚Tom Berg‘")).toBe("Tom Berg");
  });

  it("keeps apostrophes inside a name alone", () => {
    expect(cleanDisplayName("“O’Neil”")).toBe("O’Neil");
  });

  it("still strips the straight and curly pairs already known", () => {
    expect(cleanDisplayName('"Blue Team"')).toBe("Blue Team");
    expect(cleanDisplayName("'Blue Team'")).toBe("Blue Team");
    expect(cleanDisplayName("‘Blue Team’")).toBe("Blue Team");
    expect(cleanDisplayName("“Blue Team”")).toBe("Blue Team");
  });

  it("leaves mismatched marks and bare names untouched", () => {
    expect(cleanDisplayName("„Lena Weiß'")).toBe("„Lena Weiß'");
    expect(cleanDisplayName("Lena Weiß")).toBe("Lena Weiß");
  });
});