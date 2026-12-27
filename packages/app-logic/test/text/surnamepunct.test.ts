import { describe, expect, it } from "vitest";
import { firstNameOf } from "../../src/text/first-name.js";

describe("firstNameOf with fullwidth and Arabic commas", () => {
  it("keeps a name with a fullwidth comma whole", () => {
    expect(firstNameOf("王， 明")).toBe("王， 明");
  });

  it("keeps a name with an Arabic comma whole", () => {
    expect(firstNameOf("حسن، علي")).toBe("حسن، علي");
  });

  it("still takes the first word of a plain spaced name", () => {
    expect(firstNameOf("  Ada Lund  ")).toBe("Ada");
  });
});
