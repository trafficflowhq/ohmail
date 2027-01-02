/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { createApp, apiRoutes } from "@trafficflow/api";
import { FIXED_NOW, makeDeps, req, seedSession } from "../../../packages/api/test/helpers.js";
import { secretOf } from "@ohmail/app-logic/mailboxes/connect/secret";
import { ApiError, mailboxes, OFFLINE_CODE } from "../app/api-client";
import { webConnectWire } from "../app/(product)/mailbox/connect-wire";
import { withNodeBlobs } from "./fixtures/node-blobs";

afterEach(() => vi.restoreAllMocks());

async function setup() {
  const { db, deps } = await withNodeBlobs(makeDeps);
  const session = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const app = createApp(apiRoutes);
  type Body = Parameters<typeof mailboxes.create>[0];
  const post = (body: Body, key?: string) => {
    deps.idempotency = null;
    return app.handle(req("POST", "/mailboxes", {
      bearer: session.token, body: JSON.stringify(body), headers: key ? { "Idempotency-Key": key } : {},
    }), deps);
  };
  const list = vi.spyOn(mailboxes, "list").mockImplementation(async () => {
    const response = await app.handle(req("GET", "/mailboxes", { bearer: session.token }), deps);
    expect(response.status).toBe(200);
    return response.json();
  });
  const input = {
    provider: "imap", address: "new@example.test",
    imap: { host: "imap.example.test", port: 993, secure: true, pass: secretOf("fixture-password") },
  };
  const wire = webConnectWire({ owner: () => session.accountId, returned: "page" });
  const remove = (id: string) => app.handle(req("DELETE", `/mailboxes/${id}`, { bearer: session.token }), deps);
  return { input, wire, post, list, remove };
}

const lost = () => new ApiError(0, OFFLINE_CODE, "Connection lost");

it("keeps the rejection when another press connected the address and this press never arrived", async () => {
  const { wire, input, post, list } = await setup();
  let sent = false;
  let otherStatus: number | undefined;
  vi.spyOn(mailboxes, "create").mockImplementation(async (body, opts) => {
    if (!sent) {
      sent = true;
      otherStatus = (await post({ ...body, imap: { ...body.imap, pass: "other-fixture-password" } })).status;
      throw lost();
    }
    const response = await post(body, opts?.idempotencyKey);
    const result = await response.json();
    throw new ApiError(response.status, result.error.code, result.error.message);
  });
  const result = await wire.connect(input, "seed");
  expect(otherStatus).toBe(201);
  expect(result).toMatchObject({ ok: false, refusal: { code: "mailbox_exists" } });
  expect(list).not.toHaveBeenCalled();
});

it("replays the committed receipt on another press after the replies could not be read", async () => {
  const { wire, input, post, list } = await setup();
  list.mockRejectedValueOnce(lost());
  let storedId: string | undefined;
  let attempts = 0;
  const keys = new Set<string | undefined>();
  vi.spyOn(mailboxes, "create").mockImplementation(async (body, opts) => {
    const key = opts?.idempotencyKey;
    keys.add(key);
    const response = await post(body, key);
    const result = await response.json();
    expect(response.status).toBe(201);
    storedId ??= result.id;
    if (++attempts <= 4) throw lost();
    return result;
  });
  expect(await wire.connect(input, "seed")).toMatchObject({ ok: false, refusal: { code: OFFLINE_CODE } });
  expect(await wire.connect({ ...input, imap: { ...input.imap, pass: secretOf("fixture-password") } }, "seed"))
    .toEqual({ ok: true, value: { mailboxId: storedId, address: input.address } });
  expect(attempts).toBe(5);
  expect([...keys]).toEqual([expect.any(String)]);
  expect(list).not.toHaveBeenCalled();
}, 20_000);

it("ends a pending press quietly and gives the next press a fresh key", async () => {
  const { wire, input } = await setup();
  const create = vi.spyOn(mailboxes, "create").mockRejectedValue(
    new ApiError(409, "idempotency_in_progress", "The server is still working on the key."),
  );
  vi.useFakeTimers();
  try {
    const first = wire.connect(input, "seed");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await first).toMatchObject({ ok: false, refusal: { status: 0, code: null, message: "" } });
    const key = create.mock.calls[0]?.[1]?.idempotencyKey;
    expect(key).toEqual(expect.any(String));
    expect(create.mock.calls.map((args) => args[1]?.idempotencyKey)).toEqual([key, key, key, key]);

    create.mockResolvedValueOnce({ id: "fresh-mailbox" } as Awaited<ReturnType<typeof mailboxes.create>>);
    expect(await wire.connect(input, "seed")).toMatchObject({ ok: true });
    expect(create.mock.lastCall?.[1]?.idempotencyKey).not.toBe(key);
  } finally {
    vi.useRealTimers();
  }
});

it("runs a fresh create when a keyed mailbox was removed before its receipt was read", async () => {
  const { input, post, remove } = await setup();
  const body = { ...input, imap: { ...input.imap, user: input.address, pass: "fixture-password" } };
  const key = crypto.randomUUID();
  const first = await post(body, key);
  expect(first.status).toBe(201);
  const original = await first.json();
  expect((await remove(original.id)).status).toBe(204);
  const recreated = await post(body, key);
  expect(recreated.status).toBe(201);
  const second = await recreated.json();
  expect(second.id).not.toBe(original.id);
  expect(second.status).toBe("connected");
});
