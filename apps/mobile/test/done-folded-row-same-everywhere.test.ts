import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { conversationKeyOf, ohboxRows, rowDoneIds } from "@ohmail/client-engine";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { liveActions } from "../src/state/live";
import { Copy } from "../src/copy";
import { dto, listen, mailServer, ruleDto } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

/**
 * DONE ON A FOLDED RESURFACED ROW IS ONE ANSWER ON EVERY DEVICE (2026-12-07). The web and the desktop
 * release a Resurfaced row's pinned members (`rowDoneIds`, what `row-verbs.ts#doneRow` hands the
 * bulk Done); the phone's row hands the same set. An ordinary letter that waits unread beside the
 * pin is not read by Done, so the conversation lands in the same section everywhere: New for you
 * while that letter waits, the top of Earlier once nothing does. A row that also carries a booked
 * member says the top-of-Earlier sentence on every device, because its pin is placed there.
 *
 * Against the loopback server, whose read models the server's spend: a deliberate read spends a
 * resurfaced pin and places the letter by the read's instant (`spendResurface`).
 */

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  })(),
};
const SENDER = { name: "Test Sender", address: "sender@fake.test" };

async function foldedRow(sibling: { unread: boolean; state: string | null }) {
  const fake = mailServer();
  const origin = await listen(fake.server);
  fake.addRule(ruleDto("r-allow", "sender", SENDER.address, "INBOX"));
  // An ordinary read letter, newer than the conversation: Earlier's top before the press.
  fake.addMessage(dto("other", { date: "2026-08-19T07:00:00Z", unread: false, from: SENDER }));
  fake.addMessage({
    ...dto("pin", { date: "2026-08-18T10:00:00Z", unread: false, triage: { state: "resurfaced" }, from: SENDER }),
    threadId: "t1",
  });
  fake.addMessage({
    ...dto("sib", {
      date: "2026-08-17T10:00:00Z", unread: sibling.unread, from: SENDER,
      triage: sibling.state ? { state: sibling.state } : null,
    }),
    threadId: "t1",
  });
  const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
  if (boot.kind !== "ready") throw new Error("boot refused");
  await boot.verifyIdentity();
  await boot.engine.start();
  const toasts: string[] = [];
  const actions = liveActions({ engine: boot.engine, toast: (m) => toasts.push(sayArg(m)), uuid: deps.uuid, zone: "UTC" });
  const [row] = ohboxRows(boot.engine.read()).resurfaced;
  if (!row) throw new Error("the conversation is not under Resurfaced");
  return { fake, boot, actions, toasts, row };
}

const readIds = (fake: ReturnType<typeof mailServer>): string[] =>
  fake.seen.filter((r) => r.method === "PATCH" && r.url === "/messages")
    .flatMap((r) => (JSON.parse(r.body) as { ids: string[] }).ids).sort();

function sectionOf(rows: ReturnType<typeof ohboxRows>, key: string): string | null {
  for (const section of ["resurfaced", "new", "earlier", "older"] as const) {
    if (rows[section].some((r) => r.key === key)) return section;
  }
  return null;
}

describe("Done on a folded Resurfaced row, phone against web and desktop", () => {
  it("an older unread letter beside the pin stays unread: the phone reads what the web reads, and the row goes to New", async () => {
    const { fake, boot, actions, row } = await foldedRow({ unread: true, state: null });
    try {
      const key = row.key;
      // What the web's and the desktop's row Done release.
      const web = [...rowDoneIds(row)].sort();
      expect(web).toEqual(["pin"]);

      expect(await actions.resurfaceDone(row.face.id, row.members.map((m) => m.id))).toBe(true);
      expect(readIds(fake), "the phone read a letter the web leaves waiting").toEqual(web);

      await boot.engine.syncOnce();
      const sib = boot.engine.read().get<EngineMessage>("message", "sib")!;
      expect(sib.unread, "Done read the ordinary letter waiting beside the pin").toBe(true);
      expect(sectionOf(ohboxRows(boot.engine.read()), key), "the conversation's section after Done").toBe("new");
    } finally {
      boot.store.close();
      fake.server.close();
    }
  });

  it("with nothing waiting beside it, the row lands at the top of Earlier on the phone too", async () => {
    const { fake, boot, actions, row, toasts } = await foldedRow({ unread: false, state: null });
    try {
      expect(await actions.resurfaceDone(row.face.id, row.members.map((m) => m.id))).toBe(true);
      expect(readIds(fake)).toEqual([...rowDoneIds(row)].sort());
      expect(toasts.at(-1)).toBe(Copy.toastResurfaceDoneTop);
      await boot.engine.syncOnce();
      const rows = ohboxRows(boot.engine.read());
      expect(rows.earlier[0]?.key, "the released conversation is not first under Earlier").toBe(conversationKeyOf(row.face));
    } finally {
      boot.store.close();
      fake.server.close();
    }
  });

  it("a row with a booked member beside the pin: the same set as the web, the top-of-Earlier sentence, first under Earlier", async () => {
    const { fake, boot, actions, row, toasts } = await foldedRow({ unread: true, state: "bubbled_up" });
    try {
      const web = [...rowDoneIds(row)].sort();
      expect(web).toEqual(["pin", "sib"]);
      expect(await actions.resurfaceDone(row.face.id, row.members.map((m) => m.id))).toBe(true);
      expect(readIds(fake)).toEqual(web);
      // The web's release says the top of Earlier whenever a resurfaced member is in the set.
      expect(toasts.at(-1), "the phone named the booked member's arrival day").toBe(Copy.toastResurfaceDoneTop);
      await boot.engine.syncOnce();
      const rows = ohboxRows(boot.engine.read());
      expect(rows.resurfaced).toEqual([]);
      expect(rows.earlier[0]?.key).toBe(row.key);
    } finally {
      boot.store.close();
      fake.server.close();
    }
  });
});
