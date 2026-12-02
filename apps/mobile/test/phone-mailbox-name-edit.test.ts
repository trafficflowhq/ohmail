import { describe, expect, it } from "vitest";
import { secretOf } from "@ohmail/app-logic/mailboxes/connect/secret";
import { phoneMailboxWires } from "../web/src/mailboxes-wire";
import type { Bridge } from "../web/src/bridge";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";

const MBX = "mbx-1" as MailboxId;

/** A bridge that records every request and answers from a table, as the phone shell would. */
function fakeBridge(answers: Record<string, unknown>) {
  const asked: { kind: string; ask: unknown }[] = [];
  const bridge = {
    request: async (kind: string, ask: unknown) => {
      asked.push({ kind, ask });
      return answers[kind] ?? {};
    },
  } as unknown as Bridge;
  return { bridge, asked };
}

function editOf(bridge: Bridge) {
  const { connect } = phoneMailboxWires(bridge, "scope", true);
  if (connect === "none" || typeof connect !== "object" || typeof connect.edit !== "function") {
    throw new Error("the standalone phone has an edit");
  }
  return connect.edit;
}

describe("a phone mailbox edit", () => {
  it("saves a name-only edit through the name channel and dials no server", async () => {
    const { bridge, asked } = fakeBridge({ "phone.name": { name: "Anna Muster" } });
    const answer = await editOf(bridge)(MBX, { displayName: "Anna Muster" });
    expect(answer).toEqual({ ok: true, value: null });
    expect(asked).toEqual([{ kind: "phone.name", ask: { do: "save", mailboxId: "mbx-1", name: "Anna Muster" } }]);
  });

  it("clears the name when the edit says null", async () => {
    const { bridge, asked } = fakeBridge({ "phone.name": { name: null } });
    expect(await editOf(bridge)(MBX, { displayName: null })).toEqual({ ok: true, value: null });
    expect(asked.map((a) => a.kind)).toEqual(["phone.name"]);
  });

  it("refuses a name the phone did not save", async () => {
    const { bridge } = fakeBridge({ "phone.name": { refused: "notReady" } });
    const answer = await editOf(bridge)(MBX, { displayName: "Anna" });
    expect(answer.ok).toBe(false);
  });

  it("sends a server edit as before, and the name after it only when the server edit held", async () => {
    const held = fakeBridge({ "phone.mailbox": { edited: { ok: true, value: null } }, "phone.name": { name: "Anna" } });
    const patch = { imap: { host: "imap.example.invalid", port: 993, user: "anna", pass: secretOf("pw-123") }, displayName: "Anna" };
    expect(await editOf(held.bridge)(MBX, patch)).toEqual({ ok: true, value: null });
    expect(held.asked.map((a) => a.kind)).toEqual(["phone.mailbox", "phone.name"]);
    expect((held.asked[0]!.ask as { patch: { imap: { pass: string } } }).patch.imap.pass).toBe("pw-123");

    const refused = { ok: false, refusal: { kind: "auth" } };
    const failed = fakeBridge({ "phone.mailbox": { edited: refused } });
    expect(await editOf(failed.bridge)(MBX, patch)).toEqual(refused);
    expect(failed.asked.map((a) => a.kind)).toEqual(["phone.mailbox"]);
  });

  it("answers nothing for an empty edit", async () => {
    const { bridge, asked } = fakeBridge({});
    expect((await editOf(bridge)(MBX, {})).ok).toBe(false);
    expect(asked).toEqual([]);
  });
});
