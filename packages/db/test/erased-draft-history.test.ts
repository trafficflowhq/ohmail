import { describe, expect, it } from "vitest";
import { withoutErasedDraftHistory } from "../src/erased-draft-history.js";

describe("legacy edited draft quotes", () => {
  it("leaves an unmarked quote unchanged when its source is erased", () => {
    const body = {
      text: "alpha beta my own alpha beta",
      html: '<blockquote data-quoted-history="edited"><p>alpha beta my own alpha beta</p></blockquote>',
    };

    expect(withoutErasedDraftHistory(body, [{
      id: "00000000-0000-0000-0000-000000000001",
      sender: "",
      text: "alpha beta",
    }])).toEqual(body);
  });
});
