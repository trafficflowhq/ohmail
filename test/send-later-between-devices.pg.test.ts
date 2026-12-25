/**
 * SEND LATER between two devices: written on one, appointment moved on the other, taken back or
 * left due — judged by what the server answered each device, never by a look-alike text. The real
 * API, the real engine and the real scheduling pass over PGlite (the shared bench in
 * `_send-later-devices.ts`); deliveries are counted at the outgoing transport with no SMTP. Three
 * plain stories, each run once; a failure prints the seed with its numbered steps.
 */
import { expect, it, vi } from "vitest";
import { scheduledSendsList } from "@ohmail/client-engine";
import type { Device } from "./_send-later-devices.js";
import {
  DAY, FIRST, LETTER, PLAIN, RECV, draftRows, makeBench, numbers,
} from "./_send-later-devices.js";

type Ending = "changed" | "won" | "lost";

it("a changed appointment leaves at the last accepted time with the last accepted words",
  async () => { await story(17, "changed"); }, 120_000);
it("a cancellation that won survives a lost answer and a restart",
  async () => { await story(18, "won"); }, 120_000);
it("a cancellation that lost never says cancelled and two passes deliver once",
  async () => { await story(17, "lost"); }, 120_000);

async function story(seed: number, ending: Ending): Promise<void> {
  const trace: string[] = [];
  try { await draw(seed, ending, trace); } catch (err) {
    throw new Error(
      `seed ${seed}, ending "${ending}", drawn steps:\n${trace.map((s, index) => `${index + 1}. ${s}`).join("\n")}`
      + `\n— ${(err as Error).stack ?? String(err)}`,
    );
  }
}

async function draw(seed: number, ending: Ending, trace: string[]): Promise<void> {
  const rnd = numbers(seed);
  const coin = (): boolean => rnd() < 0.5;
  const pick = <T,>(...xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const bench = await makeBench();
  const { clock, deliveries, mailboxId } = bench;
  const desktop = bench.device("desktop");
  const phone = bench.device("phone");
  await desktop.open();
  await phone.open();

  const rows = () => draftRows(bench.db);
  const letter = async () => (await rows()).find((d) => d.subject === LETTER)!;
  const plain = async () => (await rows()).find((d) => d.subject === PLAIN)!;
  const editWords = async (who: Device, body: string) =>
    await who.engine.mutate({
      kind: "draft_save", draftId: (await letter()).id, mailboxId, subject: LETTER, body, to: RECV, cc: [], bcc: [],
    });
  const editPlain = async (who: Device, body: string) =>
    await who.engine.mutate({
      kind: "draft_save", draftId: (await plain()).id, mailboxId, subject: PLAIN, body, to: RECV, cc: [], bcc: [],
    });
  /** The change of a time the engine can express: the appointment comes off, the letter is set again. */
  const changeTime = async (who: Device, sendAt: string, loseAnswer: boolean) => {
    const [seen] = scheduledSendsList(who.engine.read());
    const off = await who.engine.mutate({ kind: "draft_schedule_cancel", draftId: seen!.id });
    expect(off.status, "the appointment did not come off for the change").toBe("confirmed");
    if (loseAnswer) who.loseNextAnswer();
    const res = await who.engine.mutate({
      kind: "mail_send", draftId: seen!.id, inReplyTo: null, mailboxId,
      subject: LETTER, body: FIRST, to: RECV, sendAt,
    });
    expect(res.status, "the set-again was refused").not.toBe("rejected");
    expect((await letter()).sendAt?.toISOString(), "the changed time did not stand on the server").toBe(sendAt);
  };
  const refused = (who: Device): void => {
    expect(who.answers.some((a) => a.method === "PUT" && a.status === 409), "the refusal was not heard").toBe(true);
    expect(who.answers.some((a) => a.method === "DELETE" && a.status === 200), "a take-back was answered").toBe(false);
  };

  const pass = () => bench.pass();
  let door: Promise<unknown> | null = null;
  const step = async (label: string, work: () => Promise<void>): Promise<void> => {
    trace.push(label);
    try {
      await work();
    } catch (err) {
      throw new Error(`step ${trace.length} "${label}": ${(err as Error).stack ?? String(err)}`, { cause: err });
    }
  };
  const mirrorsEmpty = async (): Promise<void> => {
    await vi.waitFor(() => expect(scheduledSendsList(desktop.engine.read())).toHaveLength(0));
    await vi.waitFor(() => expect(scheduledSendsList(phone.engine.read())).toHaveLength(0));
  };

  try {
    await step("the desktop writes the letter and puts the first appointment on it", async () => {
      const res = await desktop.engine.mutate({
        kind: "mail_send", draftId: null, inReplyTo: null, mailboxId,
        subject: LETTER, body: FIRST, to: RECV, sendAt: new Date(clock.now().getTime() + DAY).toISOString(),
      });
      expect(res.status, "the schedule press did not confirm").toBe("confirmed");
    });
    await step("the desktop writes an ordinary draft", async () => {
      const res = await desktop.engine.mutate({
        kind: "draft_save", draftId: null, mailboxId, subject: PLAIN, body: "the daily words", to: RECV, cc: [], bcc: [],
      });
      expect(res.status, "the ordinary draft did not save").toBe("confirmed");
    });
    await step("the phone pulls", async () => {
      await phone.pull();
      const listed = scheduledSendsList(phone.engine.read());
      expect(listed, "the phone does not see the appointment").toHaveLength(1);
      expect(listed[0]!.sendAt).toBe(new Date(clock.now().getTime() + DAY).toISOString());
    });

    if (ending === "changed") {
      const secondAt = new Date(clock.now().getTime() + 2 * DAY).toISOString();
      const lostAnswer = coin();
      await step(lostAnswer
        ? "the phone changes the appointment to the second time and the answer is lost"
        : "the phone changes the appointment to the second time", async () => {
        await changeTime(phone, secondAt, lostAnswer);
      });
      await step("the desktop edits the words of the scheduled letter and is refused", async () => {
        const res = await editWords(desktop, "the second words");
        expect(res.status, "a frozen draft took an edit").not.toBe("confirmed");
        refused(desktop);
        expect((await letter()).body, "the refused edit changed the words").toBe(FIRST);
      });
      const away = pick(desktop, phone);
      const home = away === desktop ? phone : desktop;
      await step(`the ${away.name} goes offline`, async () => { away.offline.value = true; });
      await step(`the ${away.name} edits the plain draft again and the edit is held`, async () => {
        const res = await editPlain(away, "the third words");
        expect(res.status, "the held edit did not queue").toBe("queued");
      });
      await step(`the ${away.name} comes back and drains`, async () => {
        away.offline.value = false;
        await away.drain();
      });
      await step(`the ${home.name} pulls and follows what it reads`, async () => {
        await desktop.drain();
        await phone.drain();
        const [seen] = scheduledSendsList(home.engine.read());
        expect(seen!.sendAt, "the untouched device did not follow the new time").toBe(secondAt);
      });
      await step("the desktop takes the plain draft back — a success with nothing to take back", async () => {
        const res = await desktop.engine.mutate({ kind: "draft_schedule_cancel", draftId: (await plain()).id });
        expect(res.status, "the plain take-back did not answer a success").toBe("confirmed");
      });
      const rebooted = pick(desktop, phone);
      await step(`the ${rebooted.name} restarts over its store`, async () => {
        await rebooted.restart();
        await rebooted.pull();
      });
      await step("a day passes and the pass runs — the old appointment is past, its place taken", async () => {
        clock.advance(DAY + 3_600_000);
        await pass();
        expect(deliveries, "the replaced appointment left at the old time").toHaveLength(0);
      });
      await step("another day passes and the pass runs — the letter leaves once", async () => {
        clock.advance(DAY + 3_600_000);
        await pass();
        expect(deliveries, "the due appointment did not leave").toHaveLength(1);
        expect(deliveries[0]!.subject).toBe(LETTER);
        expect(deliveries[0]!.text, "the letter left with words nobody accepted").toBe(FIRST);
      });
      await step("both engines drain and the pass runs again — still one delivery", async () => {
        await desktop.drain();
        await phone.drain();
        await pass();
        expect(deliveries, "the drained pass delivered again").toHaveLength(1);
        expect((await letter()).sendAt, "the delivered appointment still stands").toBeNull();
        await mirrorsEmpty();
      });
    } else if (ending === "won") {
      const secondAt = new Date(clock.now().getTime() + 2 * DAY).toISOString();
      const lostChange = coin();
      await step(lostChange
        ? "the phone changes the appointment to the second time and the answer is lost"
        : "the phone changes the appointment to the second time", async () => { await changeTime(phone, secondAt, lostChange); });
      await step("the desktop edits the words of the scheduled letter and is refused", async () => {
        const res = await editWords(desktop, "the second words");
        expect(res.status, "a frozen draft took an edit").not.toBe("confirmed");
        refused(desktop);
        expect((await letter()).body, "the refused edit changed the words").toBe(FIRST);
      });
      await step("the phone takes the appointment back — the committed answer is lost", async () => {
        phone.loseNextAnswer();
        const res = await phone.engine.mutate({ kind: "draft_schedule_cancel", draftId: (await letter()).id });
        expect(res.status, "the lost take-back was not held for its replay").not.toBe("confirmed");
        expect(
          phone.answers.some((a) => a.method === "DELETE" && a.status === 200),
          "the server never answered the take-back with a yes",
        ).toBe(true);
        const row = await letter();
        expect(row.status, "the committed take-back left the row scheduled").toBe("draft");
        expect(row.sendAt, "the committed take-back did not take the appointment off").toBeNull();
      });
      const away = pick(desktop, phone);
      await step(`the ${away.name} goes offline`, async () => { away.offline.value = true; });
      await step(`the ${away.name} edits the plain draft again and the edit is held`, async () => {
        const res = await editPlain(away, "the third words");
        expect(res.status, "the held edit did not queue").toBe("queued");
      });
      await step(`the ${away.name} comes back and drains`, async () => {
        away.offline.value = false;
        await away.drain();
      });
      await step("the phone restarts over its store", async () => {
        await phone.restart();
      });
      await step("the phone drains — the taken-back appointment replays as a success", async () => {
        phone.offline.value = false;
        await phone.drain();
        expect(phone.engine.pendingMutations(), "the replayed take-back is still owed").toHaveLength(0);
        expect(scheduledSendsList(phone.engine.read()), "the phone still shows the appointment").toHaveLength(0);
      });
      await step("a day passes and the pass runs — nothing leaves", async () => {
        clock.advance(DAY + 3_600_000);
        await pass();
        expect(deliveries, "the taken-back appointment left").toHaveLength(0);
      });
      await step("another day passes — the old appointment is past too, and the pass finds nothing", async () => {
        clock.advance(DAY + 3_600_000);
        await pass();
        expect(deliveries, "the past appointment left").toHaveLength(0);
        expect((await letter()).sendAt).toBeNull();
      });
      await step("both engines drain and the pass runs again — the cancelled letter never leaves", async () => {
        await desktop.drain();
        await phone.drain();
        await pass();
        expect(deliveries, "a taken-back appointment left").toHaveLength(0);
        const row = await letter();
        expect(row.status, "the cancelled appointment did not end as a draft").toBe("draft");
        expect(row.sendAt).toBeNull();
        await mirrorsEmpty();
      });
    } else {
      const secondAt = new Date(clock.now().getTime() + 2 * DAY).toISOString();
      const lostChange = coin();
      await step(lostChange
        ? "the phone changes the appointment to the second time and the answer is lost"
        : "the phone changes the appointment to the second time", async () => { await changeTime(phone, secondAt, lostChange); });
      await step("the desktop edits the words of the scheduled letter and is refused", async () => {
        const res = await editWords(desktop, "the second words");
        expect(res.status, "a frozen draft took an edit").not.toBe("confirmed");
        refused(desktop);
        expect((await letter()).body, "the refused edit changed the words").toBe(FIRST);
      });
      await step("the phone pulls and follows what it reads", async () => {
        await phone.drain();
        const row = await letter();
        expect(row.sendAt?.toISOString()).toBe(secondAt);
        const [seen] = scheduledSendsList(phone.engine.read());
        expect(seen!.sendAt, "the phone did not follow the new time").toBe(secondAt);
      });
      await step("a day passes and the pass runs — the old appointment is past, its place taken", async () => {
        clock.advance(DAY + 3_600_000);
        await pass();
        expect(deliveries, "the replaced appointment left at the old time").toHaveLength(0);
      });
      await step("another day passes; the pass claims the appointment and waits at the door", async () => {
        clock.advance(DAY + 3_600_000);
        bench.holdTheDoor.value = true;
        door = pass();
      });
      await step("the desktop takes the appointment back while it is leaving — and hears it is already leaving", async () => {
        await Promise.race([bench.atTheDoor(), door!]);
        const row = await letter();
        expect(row.status, "the claim window never opened").toBe("sending");
        const res = await desktop.engine.mutate({ kind: "draft_schedule_cancel", draftId: (await letter()).id });
        expect(res.status, "a losing take-back was reported as landed").not.toBe("confirmed");
        expect(
          desktop.answers.some((a) => a.method === "DELETE" && a.status === 409),
          "the server's no was not heard",
        ).toBe(true);
        expect(deliveries, "the claim never reached the door").toHaveLength(1);
      });
      await step("the door opens; the first pass finishes — one delivery", async () => {
        bench.openTheDoor();
        await door!;
        expect(deliveries).toHaveLength(1);
      });
      const holder = pick(desktop, phone);
      await step(`the ${holder.name} goes offline and edits the plain draft — held`, async () => {
        holder.offline.value = true;
        const res = await editPlain(holder, "the second words");
        expect(res.status, "the held edit did not queue").toBe("queued");
        holder.offline.value = false;
      });
      await step(`the ${holder.name} comes back, drains, and the second pass runs — no second delivery`, async () => {
        await holder.drain();
        await pass();
        expect(deliveries, "two passes delivered twice").toHaveLength(1);
      });
      const rebooted = pick(desktop, phone);
      await step(`the ${rebooted.name} restarts over its store and pulls`, async () => {
        await rebooted.restart();
        await rebooted.pull();
        expect(scheduledSendsList(rebooted.engine.read()), "the restarted device still shows the appointment").toHaveLength(0);
      });
      await step("both engines drain and the pass runs a third time — exactly one delivery", async () => {
        await desktop.drain();
        await phone.drain();
        await pass();
        expect(deliveries, "the third pass delivered again").toHaveLength(1);
        expect(deliveries[0]!.text).toBe(FIRST);
        await mirrorsEmpty();
      });
    }
  } finally {
    await bench.close();
  }
}