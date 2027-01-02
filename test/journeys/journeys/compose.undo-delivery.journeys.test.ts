import { expect } from "vitest";
import { journey, journeysOf, stackOf } from "../bench/journey.js";
import type { Guard } from "../bench/seam.js";

export const GUARDS: Guard[] = [
  {
    title: "Undo Send and deliver only the edited letter",
    rows: [], surfaces: ["W-i"], needs: ["stack", "pg", "mail"], timeout: 150_000,
  },
];

journeysOf("compose", () => {
  journey(GUARDS[0]!, async (b) => {
    const deadline = Date.now() + 120_000;
    const subject = "Workshop collection";
    const first = "Leave it at the entrance.";
    const revised = "Bring it to the courtyard.";
    const stack = stackOf(b);
    const recipient = stack.recipient();
    const account = await b.account();
    const writer = await b.person({ account });
    await writer.arrive("ohbox");
    await writer.act("press", "rail-compose");
    await writer.act("type", "compose-to", { value: recipient });
    await writer.act("type", "compose-subject", { value: subject });
    await writer.act("write", "compose-body", { value: first });
    await writer.act("press", "compose-send");

    try {
      await writer.see("compose-undo-send", {}, 20_000);
    } catch {
      await expect.poll(async () => {
        const letters = await stack.received(recipient, subject);
        return letters.filter((letter) => letter.text.replace(/\r?\n$/, "") === first).length;
      }, { timeout: Math.max(1, deadline - Date.now()), message: "The original letter reaches the recipient when Undo is missing" }).toBe(1);
      throw new Error("Undo appears after the first Send");
    }
    await writer.act("press", "compose-undo-send");
    await writer.here("compose");
    expect(await writer.text("compose-body")).toBe(first);
    await writer.act("keyIn", "compose-body", { value: "ControlOrMeta+a" });
    await writer.act("write", "compose-body", { value: revised });
    expect(await writer.text("compose-body")).toBe(revised);
    await writer.act("press", "compose-send");

    await expect.poll(async () => {
      const letters = await stack.received(recipient, subject);
      return letters.map((letter) => ({ body: letter.text.replace(/\r?\n$/, ""), attachments: letter.attachments.length }));
    }, { timeout: Math.max(1, deadline - Date.now()), message: "Only the edited letter reaches the recipient" })
      .toEqual([{ body: revised, attachments: 0 }]);

    const other = await writer.tab();
    await other.arrive("drafts");
    await expect.poll(async () => {
      const names = await other.listedNow("list-drafts", "button");
      return names.filter((name) => name.includes(subject)).length;
    }, { timeout: Math.max(1, deadline - Date.now()), message: "Neither Send leaves a waiting draft in the other tab" }).toBe(0);
    expect(await stack.received(recipient, subject)).toHaveLength(1);
  });
});
