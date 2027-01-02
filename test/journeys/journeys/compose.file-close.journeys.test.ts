import { expect } from "vitest";
import { journey, journeysOf, stackOf } from "../bench/journey.js";
import type { Guard, ReceivedLetter } from "../bench/seam.js";

export const GUARDS: Guard[] = [
  {
    title: "The file arrives whole after the sending tab closes",
    rows: [], surfaces: ["W-i"], needs: ["stack", "pg", "mail"],
    timeout: 150_000,
    tolerates: [
      /^http response with a status of 404: GET$/,
      /^console: Failed to load resource: the server responded with a status of 404 \(Not Found\)$/,
    ],
  },
];

type DraftChange = { id: string; entity?: { subject: string; status: string } };

journeysOf("compose", () => {
  journey(GUARDS[0]!, async (b) => {
    const deadline = Date.now() + 120_000;
    const subject = "The workshop survey";
    const body = "The workshop survey is attached.";
    const filename = "survey.bin";
    const bytes = Buffer.alloc(3_000_000);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i ^ (i >>> 8)) & 255;

    const stack = stackOf(b);
    const recipient = stack.recipient();
    const account = await b.account();
    const writer = await b.person({ account });
    await writer.arrive("ohbox");
    await writer.act("press", "rail-compose");
    await writer.act("type", "compose-to", { value: recipient });
    await writer.act("type", "compose-subject", { value: subject });
    await writer.act("write", "compose-body", { value: body });
    await writer.attach({ name: filename, mimeType: "application/octet-stream", buffer: bytes });
    await writer.see("compose-attachment", { args: { name: filename } });

    const other = await writer.tab();
    await writer.holdMirrorWrites();
    await writer.act("press", "compose-send");
    await writer.closeTab();
    await other.arrive("drafts");

    let letters: ReceivedLetter[] = [];
    await expect.poll(async () => {
      letters = await stack.received(recipient, subject);
      return letters.length;
    }, { timeout: Math.max(1, deadline - Date.now()), message: "The recipient receives one copy after the sending tab closes" }).toBe(1);
    await expect.poll(async () => {
      const asked = await b.ask(account, "GET", "/sync?since=0&types=draft&limit=100");
      expect(asked.status).toBe(200);
      const { changes } = asked.body as { changes: { creates: DraftChange[]; updates: DraftChange[]; deletes: DraftChange[] } };
      const drafts = new Map([...changes.creates, ...changes.updates].map(({ id, entity }) => [id, entity]));
      for (const { id } of changes.deletes) drafts.delete(id);
      return [...drafts.values()].filter((draft) => draft?.subject === subject).map((draft) => draft?.status);
    }, { timeout: Math.max(1, deadline - Date.now()), message: "The sender's draft settles as sent" }).toEqual(["sent"]);

    letters = await stack.received(recipient, subject);
    expect(letters, "There is still exactly one delivery after Send settles").toHaveLength(1);
    expect(letters[0]!.text.replace(/\r?\n$/, "")).toBe(body);
    const files = letters[0]!.attachments;
    expect(files).toHaveLength(1);
    expect(files[0]!.filename).toBe(filename);
    expect(files[0]!.content).toHaveLength(3_000_000);
    expect(files[0]!.content.equals(bytes), "The received file contains every original byte").toBe(true);
  });
});
