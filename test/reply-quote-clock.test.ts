import type { EngineMutation } from "@ohmail/wire";
import { expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core";
import { HttpAdapter, type FetchLike } from "@ohmail/client-engine";
import { FIXED_NOW, makeDeps, seedBody, seedMailbox, seedMessage, seedSession } from "../packages/api/test/helpers.js";

/** The sender's clock, from the press through the client, the route and the service to the letter that leaves. */
it.each([
  [{ zone: "Europe/Zurich", locale: "en-GB" }, "08:00 GMT+2"],
  [{ zone: "not a zone", locale: "en-GB" }, "06:00 UTC"],
  [undefined, "06:00 UTC"],
] as const)("a reply pressed on the clock %j dates its quote %s", async (forwardClock, time) => {
  const delivered: OutboundMessage[] = [];
  const sendAdapter: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) {
      delivered.push(msg);
      return { providerMessageId: msg.messageId ?? "<none>" };
    },
    async messageInSent() { return false; },
    async close() { /* nothing to release */ },
  });
  const { db, deps } = await makeDeps(FIXED_NOW, {}, { sendAdapter });
  const s = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const mailboxId = await seedMailbox(db, { accountId: s.accountId, address: "me@atelier.example" });
  const letter = await seedMessage(db, {
    accountId: s.accountId, mailboxId, subject: "Workshop plan", fromAddress: "lena@atelier.example",
    date: new Date("2026-09-26T06:00:00.000Z"), nativeLocator: { folder: "INBOX", ref: "42:7" },
  });
  await seedBody(db, { messageId: letter.id, text: "Here is the plan.", html: null });
  const app = createApp(apiRoutes);
  const fetchImpl: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${s.token}`);
    return app.handle(new Request(url, { ...init, headers }), { ...deps, session: null, idempotency: null });
  };
  const press = {
    kind: "mail_send", mailboxId, inReplyTo: letter.id, subject: "Re: Workshop plan", body: "Noon works for me.",
    to: [{ name: null, address: "lena@atelier.example" }], ...(forwardClock ? { forwardClock } : {}),
  } as EngineMutation;
  await new HttpAdapter({ baseUrl: "http://localhost", fetch: fetchImpl }).mutate(press, { idempotencyKey: "reply-clock" });
  expect(delivered).toHaveLength(1);
  expect(delivered[0]!.text).toContain(`On Sat, Sep 26, 2026, ${time}, `);
});
