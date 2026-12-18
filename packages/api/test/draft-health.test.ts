import { expect, it, vi } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { FIXED_NOW, makeDeps, req, seedMailbox, seedSession } from "./helpers.js";

it("reports a rolling count of draft edits and conflicts only to authenticated health probes", async () => {
  const { db, deps } = await makeDeps();
  const session = await seedSession(db, { now: FIXED_NOW });
  const mailboxId = await seedMailbox(db, { accountId: session.accountId });
  const detailSecret = crypto.randomUUID();
  const app = createApp(apiRoutes);
  const handle = (request: Request) =>
    app.handle(request, {
      ...deps,
      session: null,
      idempotency: null,
      health: { version: "test", detailSecret },
    });
  const probe = async () => (await handle(req("GET", "/health", { bearer: detailSecret }))).json();
  const create = await handle(req("POST", "/drafts", {
    bearer: session.token, body: JSON.stringify({ mailboxId, body: "First" }),
  }));
  expect(create.status).toBe(201);
  const { id, contentRevision } = await create.json();
  const edit = (body: string) =>
    handle(req("PUT", `/drafts/${id}`, {
      bearer: session.token, body: JSON.stringify({ body, ifContentRevision: contentRevision }),
    }));
  expect((await edit("Second")).status).toBe(200);
  expect((await edit("Third")).status).toBe(409);
  expect((await edit("Second")).status).toBe(200);
  expect(await (await handle(req("GET", "/health", {}))).json()).not.toHaveProperty("counters");
  expect((await probe()).counters).toEqual({ draftSaves: 3, draftConflicts: 1 });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 15 * 60_000 + 1);
  try {
    expect((await probe()).counters).toEqual({ draftSaves: 0, draftConflicts: 0 });
  } finally {
    clock.mockRestore();
  }
});
