import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SEND_MAX_ATTACHMENT_PARTS, ServiceError } from "@trafficflow/services/mail";
import { readPressSeen } from "../src/routes/drafts.js";

const rev = "a".repeat(64);
const ref = (contentSha256 = "b".repeat(64)) => ({ id: randomUUID(), contentSha256 });

/** A refusal at the door: the same 400 for anything the press states unclearly. */
async function refuses(raw: unknown, code = "validation_failed", status = 400): Promise<void> {
  try {
    readPressSeen(raw);
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect(error).toMatchObject({ code, httpStatus: status });
    return;
  }
  expect.unreachable("the press was read");
}

describe("readPressSeen: what a press saw of a draft whose files the server keeps", () => {
  it("refuses unclear file references and keeps an empty list apart from none", async () => {
    // No list: a plain string is the version alone, and nothing else stands in for one.
    expect(readPressSeen(undefined)).toEqual({ revision: undefined, files: undefined });
    expect(readPressSeen(null)).toEqual({ revision: undefined, files: undefined });
    expect(readPressSeen(rev)).toEqual({ revision: rev, files: undefined });
    // An empty list states that there were none; it is not the absence of a statement.
    expect(readPressSeen({ files: [] })).toEqual({ revision: undefined, files: { named: [], carried: [] } });
    // A list of files rides beside the version, ids lower-cased as they stand.
    const upper = randomUUID().toUpperCase();
    expect(readPressSeen({ revision: rev, files: [{ id: upper, contentSha256: "b".repeat(64) }] }))
      .toEqual({ revision: rev, files: { named: [{ id: upper.toLowerCase(), contentSha256: "b".repeat(64) }], carried: [] } });
    // Beside them, the ids of files the press carries itself: a list of ids, none of them twice, none of them named too.
    const id = randomUUID();
    expect(readPressSeen({ files: [], carried: [id] }).files).toEqual({ named: [], carried: [id] });
    for (const carried of ["x", [1], ["x"], [id, id]]) await refuses({ files: [], carried });
    await refuses({ files: [{ id, contentSha256: "b".repeat(64) }], carried: [id] });
    // Unclear references: a double id, a checksum in the wrong form, a number, a list over the limit.
    const one = ref();
    await refuses({ files: [one, { ...one, contentSha256: "c".repeat(64) }] });
    await refuses({ files: [{ id: randomUUID(), contentSha256: "B".repeat(64) }] });
    await refuses({ files: [{ id: randomUUID(), contentSha256: "abc" }] });
    await refuses(5);
    await refuses({ revision: rev });
    await refuses({ files: "none" });
    await refuses({ revision: "junk", files: { named: [], carried: [] } });
    await refuses({ files: Array.from({ length: SEND_MAX_ATTACHMENT_PARTS + 1 }, () => ref()) }, "payload_too_large", 413);
  });
});