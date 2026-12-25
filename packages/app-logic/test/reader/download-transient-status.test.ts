import { describe, expect, it } from "vitest";
import { faultOf } from "../../src/reader/files-model.js";

/** A temporary server answer (408, 429) with no named code still offers a manual retry. */

describe("a temporary attachment download failure", () => {
  it("an unnamed refusal that is retryable at 408 or 429 offers retry under our own sentence", () => {
    expect(
      faultOf({ mimeType: "application/pdf", state: "failed", code: null, status: 408, retryable: true }),
    ).toEqual({ key: "faultOhmail", way: "retry" });
    expect(
      faultOf({ mimeType: "application/pdf", state: "failed", code: null, status: 429, retryable: true }),
    ).toEqual({ key: "faultOhmail", way: "retry" });
  });

  it("named faults and non-retryable refusals stay as they were", () => {
    expect(
      faultOf({
        mimeType: "application/pdf",
        state: "failed",
        code: "mailbox_busy",
        status: 429,
        retryable: true,
      }),
    ).toEqual({ key: "faultBusy", way: "retry" });
    expect(
      faultOf({ mimeType: "application/pdf", state: "failed", code: null, status: 429, retryable: false }),
    ).toEqual({ key: "faultRefused", way: null });
  });
});
