import { describe, expect, it } from "vitest";

import { liveBodyVia } from "../../src/reading/live-body.js";

/** The bridge reads a 424's body: the mail server's own busy code is a plain failure, not "unreachable". */
describe("load-it-now refusals through liveBodyVia", () => {
  it("reports a refused fetch as failed, not unreachable", async () => {
    const wire = liveBodyVia(async () =>
      Response.json({ error: { code: "mail_server_busy" } }, { status: 424 }),
    );
    await expect(wire("m")).resolves.toEqual({ kind: "refused", reason: "failed" });
  });

  it("reports a refused sign-in as an answer of the server too", async () => {
    const wire = liveBodyVia(async () =>
      Response.json({ error: { code: "mail_server_login_refused" } }, { status: 424 }),
    );
    await expect(wire("m")).resolves.toEqual({ kind: "refused", reason: "failed" });
  });

  it("keeps an unreachable refusal for other 424 codes", async () => {
    const wire = liveBodyVia(async () =>
      Response.json({ error: { code: "mail_server_unreachable" } }, { status: 424 }),
    );
    await expect(wire("m")).resolves.toEqual({ kind: "refused", reason: "unreachable" });
  });

  it("falls back to the status when the 424 body cannot be read", async () => {
    const wire = liveBodyVia(async () => new Response("not json", { status: 424 }));
    await expect(wire("m")).resolves.toEqual({ kind: "refused", reason: "unreachable" });
  });
});
