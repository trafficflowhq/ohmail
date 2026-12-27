import type { EngineMutation } from "@ohmail/wire";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "../src/index.js";

/**
 * A LETTER QUEUED WITHOUT A CONNECTION AND REFUSED OVER ITS SENDER NAME IS A DRAFT AGAIN, FILES AND ALL. The files were
 * on this device alone, inside the send; the person checks From and sends again, so they have to be with the draft.
 */
const PLAN = { filename: "plan.txt", contentType: "text/plain", contentBase64: "UGxhbg==", sizeBytes: 4 };
const letter = (senderName: string | null, attachments = [PLAN]) => ({
  kind: "mail_send", inReplyTo: null, draftId: "draft-1", mailboxId: "mbx-1", subject: "Plans", body: "Here they are.",
  to: [{ name: null, address: "lena@example.invalid" }], cc: [], bcc: [], attachments, senderName,
}) as unknown as EngineMutation;

/** One device over one disk: each opening is a new engine, as after a restart. The account's name is the server's. */
function device() {
  const factory = new IDBFactory();
  const server = { online: false, name: "Mila Brunner" as string | null };
  const delivered: Record<string, unknown>[] = [];
  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl: FetchLike = async (url, init) => {
    const path = new URL(url, "http://localhost").pathname;
    if (!server.online && !path.startsWith("/sync")) throw new TypeError("Network request failed");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    if (path.endsWith("/send")) {
      if (body.ifSenderName !== server.name) {
        return answer(409, { error: { code: "sender_name_changed", message: "Check the sender before sending." } });
      }
      delivered.push(body);
      return answer(200, { status: "sent", providerMessageId: "<id@x>" });
    }
    if (path.startsWith("/drafts/")) return answer(200, { id: "draft-1", bcc: [], mailboxId: "mbx-1", contentRevision: "a".repeat(64) });
    if (path.startsWith("/sync")) {
      return answer(200, { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "MA", hasMore: false, serverTime: "2026-12-01" });
    }
    return answer(200, {});
  };
  const open = async () => {
    const store = new IndexedDbMirrorStore({ owner: "sender-name-files", factory });
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: fetchImpl }), store });
    await engine.start();
    return { engine, close: () => store.close() };
  };
  return { server, delivered, open };
}
const until = async (holds: () => boolean) => {
  for (let i = 0; i < 200 && !holds(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

it("after two restarts the draft holds its file, and it goes out with the letter under the name on screen", async () => {
  const { server, delivered, open } = device();
  const first = await open();
  expect((await first.engine.mutate(letter(null), { key: "press-1" })).status).toBe("queued");
  first.close();

  // Back on: another device had taken the name meanwhile.
  server.online = true;
  const second = await open();
  void second.engine.syncOnce();
  await until(() => second.engine.recoveredDraftFiles("draft-1") !== undefined);
  expect(delivered).toEqual([]);
  second.close();

  const third = await open();
  expect(third.engine.recoveredDraftFiles("draft-1")).toEqual([PLAN]);
  const files = third.engine.recoveredDraftFiles("draft-1")!;
  expect((await third.engine.mutate(letter(server.name, files as typeof PLAN[]), { key: "press-2" })).status).toBe("confirmed");
  expect(delivered).toEqual([expect.objectContaining({ ifSenderName: "Mila Brunner", attachments: [expect.objectContaining({ filename: "plan.txt" })] })]);
  expect(third.engine.recoveredDraftFiles("draft-1")).toBeUndefined();
  third.close();
});
