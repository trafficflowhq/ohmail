import net from "node:net";
import { afterAll, expect, it, vi } from "vitest";
import { replyAllRecipients, replyRecipients, type LetterPeople } from "@ohmail/app-logic/writing/compose-from";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { ImapAdapter, type ImapConfig } from "@trafficflow/core/adapters/imap";
import { SendConnections, normalizeMime } from "@trafficflow/core/mail";
import { mailboxCredentials, messageBodies, messages } from "@trafficflow/db";
import { FIXED_NOW, makeDeps, req, seedMailbox, seedSession } from "../packages/api/test/helpers.js";
import { makeSendAdapter } from "../packages/api/src/send-adapter.js";

/**
 * A LETTER THAT ASKS FOR ITS ANSWER ELSEWHERE, from its own bytes to the envelope a mail server is handed: parsed as
 * arriving mail is, read back through the API, addressed by the composer's rule and sent over SMTP.
 */
const ME = "me@mail.example";
const letter = (head: string) => Buffer.from(`${head}\r\nSubject: Hill walk\r\nMessage-ID: <${Math.random()}@post.example>\r\nDate: Sun, 20 Dec 2026 09:59:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nMeet me by the fountain.\r\n`);

const servers: net.Server[] = [];
afterAll(() => { for (const server of servers) server.close(); });

async function smtp() {
  const got = { rcpt: [] as string[], data: "" };
  const server = net.createServer((socket) => {
    let rest = "", inData = false;
    socket.on("error", () => socket.destroy());
    socket.write("220 post ESMTP\r\n");
    socket.on("data", (chunk) => {
      rest += chunk.toString("latin1");
      for (let end = rest.indexOf("\r\n"); end >= 0; end = rest.indexOf("\r\n")) {
        const line = rest.slice(0, end); rest = rest.slice(end + 2);
        if (inData) {
          if (line !== ".") got.data += `${line}\n`;
          else { inData = false; socket.write("250 queued\r\n"); }
        } else if (/^EHLO/i.test(line)) socket.write("250-post\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (/^AUTH/i.test(line)) socket.write("235 ok\r\n");
        else if (/^RCPT TO/i.test(line)) { got.rcpt.push(/<([^>]*)>/.exec(line)![1]!); socket.write("250 ok\r\n"); }
        else if (/^DATA/i.test(line)) { inData = true; socket.write("354 go\r\n"); }
        else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  servers.push(server);
  return { got, port: (server.address() as net.AddressInfo).port };
}

const emptySent = {
  list: async () => [{ path: "INBOX", delimiter: "/", flags: new Set<string>() },
    { path: "Sent", delimiter: "/", flags: new Set<string>(), specialUse: "\\Sent" }],
  on: () => undefined, logout: async () => undefined, close: () => undefined,
  getMailboxLock: async () => ({ release: () => undefined }), search: async () => [],
};

async function answered(head: string, all = false) {
  const post = await smtp();
  let deps: ApiDeps | null = null;
  const made = await makeDeps(FIXED_NOW, {}, {
    sendAdapter: (id: string) => makeSendAdapter(deps!, id, {},
      (cfg: ImapConfig) => new ImapAdapter(cfg, { client: emptySent as never }),
      new SendConnections({ timers: { set: () => 0, clear: () => undefined } })),
  });
  // The helpers stand in for the mail server; this one is dialled.
  vi.restoreAllMocks();
  deps = made.deps;
  const session = await seedSession(made.db, { now: FIXED_NOW });
  const scope = { accountId: session.accountId, mailboxId: await seedMailbox(made.db, { accountId: session.accountId, address: ME }) };
  for (const transport of ["imap", "smtp"] as const) {
    const enc = await made.deps.keyProvider.encrypt("a-pass");
    await made.db.insert(mailboxCredentials).values({
      ...scope, transport, secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
      meta: { host: "127.0.0.1", port: post.port, secure: false, user: ME },
    });
  }
  const mail = await normalizeMime(letter(head));
  const [row] = await made.db.insert(messages).values({
    ...scope, bodyHash: "h", dedupKey: "k", subject: mail.subject, fromAddress: mail.from.address, fromName: mail.from.name,
    toAddresses: mail.to, ccAddresses: mail.cc, date: mail.date, messageIdHeader: mail.canonical.messageIdHeader,
  }).returning();
  await made.db.insert(messageBodies).values({ messageId: row!.id, accountId: scope.accountId, text: mail.textBody, headers: { ...mail.headers } });

  const app = createApp(apiRoutes);
  const call = async (method: string, path: string, body?: unknown) => {
    const headers = { "idempotency-key": `${method} ${path}` };
    const res = await app.handle(req(method, path, { bearer: session.token, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { ...made.deps, session: null, idempotency: null });
    const answer = await res.json() as Record<string, never>;
    expect(res.ok, JSON.stringify(answer)).toBe(true);
    return answer;
  };
  const held = await call("GET", `/messages/${row!.id}`) as unknown as LetterPeople;
  const people = all ? replyAllRecipients(held, [ME])! : { to: replyRecipients(held, [ME]) ?? [held.from], cc: [] };
  const draft = await call("POST", "/drafts", {
    mailboxId: scope.mailboxId, inReplyToMessageId: row!.id, subject: "Re: Hill walk", body: "I will be there.", ...people,
  }) as unknown as { id: string };
  await call("POST", `/drafts/${draft.id}/send`);
  return { rcpt: post.got.rcpt, data: post.got.data, held };
}

it("sends the answer to the Reply-To address, with the letter quoted", async () => {
  const { rcpt, data } = await answered(`From: Shop <no-reply@shop.example>\r\nReply-To: =?utf-8?b?UsOtbw==?= Linden <river@post.example>\r\nTo: ${ME}`);
  expect(rcpt).toEqual(["river@post.example"]);
  expect(data).toContain("Meet me by the fountain.");
});

it("answers the author of a letter whose Reply-To can be read two ways, and says so", async () => {
  const { rcpt, held } = await answered(`From: Shop <hello@shop.example>\r\nReply-To: vera@home.example <nina@post.example>\r\nTo: ${ME}`);
  expect(rcpt).toEqual(["hello@shop.example"]);
  expect(held).toMatchObject({ replyTo: [], replyToUnclear: true });
});

it("sends an answer to all to a group's members and every author", async () => {
  const { rcpt } = await answered(`From: Mira <mira@hall.example>, Jan <jan@hall.example>\r\nTo: Tenors: Ben <ben@hall.example>, ${ME}, Leo <leo@hall.example>;`, true);
  expect(rcpt).toEqual(["mira@hall.example", "jan@hall.example", "ben@hall.example", "leo@hall.example"]);
});

it("sends the answer to an address written in plain letters of its own language", async () => {
  const { rcpt } = await answered(`From: Shop <no-reply@shop.example>\r\nReply-To: J\u00fcrg <info@b\u00fccher.example>\r\nTo: ${ME}`);
  expect(rcpt).toEqual(["info@xn--bcher-kva.example"]);
});
