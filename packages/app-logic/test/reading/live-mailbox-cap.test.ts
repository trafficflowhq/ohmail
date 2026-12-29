import { describe, expect, it } from "vitest";

import { liveBodyRefused, liveBodyVia } from "../../src/reading/live-body.js";

/** A busy mailbox connection is a retry now, not an hourly limit: it reads as failed, not busy. */
describe("load-it-now refusals for a busy mailbox", () => {
  it("reports mailbox_busy on 429 as failed from the classifier", () => {
    expect(liveBodyRefused(429, "mailbox_busy")).toEqual({ kind: "refused", reason: "failed" });
  });

  it("reports mailbox_busy on 429 as failed through the wire", async () => {
    const wire = liveBodyVia(async () => Response.json({ error: { code: "mailbox_busy" } }, { status: 429 }));
    await expect(wire("m")).resolves.toEqual({ kind: "refused", reason: "failed" });
  });

  it("keeps busy for rate_limited on 429 in the classifier", () => {
    expect(liveBodyRefused(429, "rate_limited")).toEqual({ kind: "refused", reason: "busy" });
  });

  it("keeps busy for rate_limited on 429 through the wire", async () => {
    const wire = liveBodyVia(async () => Response.json({ error: { code: "rate_limited" } }, { status: 429 }));
    await expect(wire("m")).resolves.toEqual({ kind: "refused", reason: "busy" });
  });

  it("keeps busy for a 429 with no code", async () => {
    const wire = liveBodyVia(async () => new Response("not json", { status: 429 }));
    await expect(wire("m")).resolves.toEqual({ kind: "refused", reason: "busy" });
  });
});
