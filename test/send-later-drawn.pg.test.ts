/**
 * A DRAWN order: fourteen steps, each drawn from what is possible at that moment — schedule the
 * letter on either device, take it back, set it again, edit its words while it is an ordinary
 * draft, edit the ordinary draft, cut a device, bring it back, lose the next answer after the
 * server has done the work, restart over the store, pull, flush, let six to thirty hours pass,
 * run the pass, run it while a take-back is on its way. Every run has actions from both devices,
 * a cut, a lost answer, a restart and a pass; what is missing is forced in the last steps. The
 * appointment book is written from the server's own yes — every request each device made is kept
 * with its status, its body and the row after it — and the end is judged by that book alone. A
 * failure prints the seed, the numbered steps, and what the server answered.
 */
import { expect, it } from "vitest";
import { SCHEDULED_SEND_EXPIRY_MS } from "../packages/services/src/schedule-send-pass.js";
import { scheduledSendsList } from "@ohmail/client-engine";
import type { Answer, Device, RowCtx } from "./_send-later-devices.js";
import {
  DAY, FIRST, LETTER, PLAIN, RECV, draftRows, makeBench, numbers,
} from "./_send-later-devices.js";

const [first, last] = (process.env.STORY_SEEDS ?? "").split("-").map(Number);
const seeds = last ? Array.from({ length: last - first! + 1 }, (_, i) => first! + i) : [17, 18, 7218];

it.each(seeds)("two devices, one appointment, a drawn order, seed %i",
  async (seed) => { await draw(seed); }, 120_000);

/** What the book knows of an appointment: its letter, its time, whether an accepted cancel took
 * it back before the claim, whether the server moved it when the same draft was set again, whether
 * the pass closed it as too late, and whether the pass claimed it. */
type Appt = {
  id: string; at: string; words: string;
  takenBack: boolean; superseded: boolean; expired: boolean; claimed: boolean;
};
type Cand = { label: string; run: () => Promise<void>; by?: Device };

const WORDS = ["the second words", "the third words", "the fourth words", "the fifth words"];

/** The draft a request touched: the id in its path, or the id a create answered with. A replayed
 * lost answer can leave the server holding more than one letter, so the row after an answer must
 * be the row that answer moved, never a look-alike. */
const touchedId = (ctx: RowCtx): string | null => {
  const inPath = /^\/drafts\/([^/]+)/.exec(ctx.path)?.[1];
  if (inPath) return inPath;
  const made = ctx.method === "POST" && ctx.path === "/drafts"
    ? (ctx.response as { id?: unknown } | null)?.id : undefined;
  return typeof made === "string" ? made : null;
};

async function draw(seed: number): Promise<void> {
  const rnd = numbers(seed);
  const pick = <T,>(...xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const bench = await makeBench(async (db, ctx) => {
    const rows = await draftRows(db);
    const row = rows.find((d) => d.id === touchedId(ctx)) ?? rows.find((d) => d.subject === LETTER);
    return row ? { status: row.status, sendAt: row.sendAt?.toISOString() ?? null, body: row.body } : null;
  });
  const { clock, deliveries, mailboxId } = bench;
  const desktop = bench.device("desktop");
  const phone = bench.device("phone");
  const devices = [desktop, phone];
  await desktop.open();
  await phone.open();

  const letterRow = async () => (await draftRows(bench.db)).find((d) => d.subject === LETTER);
  const plainRes = await desktop.engine.mutate({
    kind: "draft_save", draftId: null, mailboxId, subject: PLAIN, body: "the daily words", to: RECV, cc: [], bcc: [],
  });
  expect(plainRes.status, "the ordinary draft did not save").toBe("confirmed");
  const plainId = (await draftRows(bench.db)).find((d) => d.subject === PLAIN)!.id;

  const appointments: Appt[] = [];
  const acted = new Set<string>();
  let cuts = 0;
  let restarts = 0;
  let passes = 0;
  const noted = devices.map(() => 0);

  /** The book is written from the server's own yes: an accepted schedule stands — and moves any
   * appointment the same draft held, for the server keeps one appointment per row — an accepted
   * cancel takes one back; then the row itself says what became of each appointment: sent or in
   * the claim window is claimed, and a plain draft that was neither is one the pass closed as too
   * late — its own answer, never delivered. */
  const reconcile = async (): Promise<void> => {
    devices.forEach((dev, i) => {
      let n = noted[i]!;
      for (; n < dev.answers.length; n += 1) {
        const a = dev.answers[n]!;
        if (!a.path.endsWith("/schedule")) continue;
        const ok = a.status >= 200 && a.status < 300;
        const id = a.path.split("/")[2]!;
        if (a.method === "POST" && ok) {
          const prior = appointments.find((x) => x.id === id && !x.takenBack && !x.superseded && !x.claimed);
          if (prior) prior.superseded = true;
          const req = a.request as { sendAt?: string } | null;
          appointments.push({
            id, at: new Date(req!.sendAt!).toISOString(), words: a.row?.body ?? "",
            takenBack: false, superseded: false, expired: false, claimed: false,
          });
        } else if (a.method === "DELETE" && ok) {
          const live = appointments.find((x) => x.id === id && !x.takenBack && !x.superseded && !x.claimed);
          if (live) live.takenBack = true;
        }
      }
      noted[i] = n;
    });
    const rows = await draftRows(bench.db);
    for (const a of appointments) {
      if (a.superseded) continue;
      const row = rows.find((d) => d.id === a.id);
      if (!row) continue;
      if (!a.takenBack && (row.status === "sent" || (row.status === "draft" && row.sendAt !== null))) a.claimed = true;
      else if (row.status === "draft" && row.sendAt === null && !a.takenBack && !a.claimed && !a.expired) {
        expect(clock.now().getTime() - Date.parse(a.at), "an appointment was closed before its day was over")
          .toBeGreaterThan(SCHEDULED_SEND_EXPIRY_MS);
        a.expired = true;
      }
    }
  };

  const futureAt = (days: number): string => new Date(clock.now().getTime() + days * DAY).toISOString();
  const scheduleAt = async (dev: Device, id: string | null, at: string): Promise<void> => {
    const row = id ? await letterRow() : null;
    const res = await dev.engine.mutate({
      kind: "mail_send", draftId: id, inReplyTo: null, mailboxId,
      subject: LETTER, body: row?.body ?? FIRST, to: RECV, sendAt: at,
    });
    expect(res.status, "the schedule press was refused").not.toBe("rejected");
  };
  /** The version the device was shown — the mirror's own, as the app's saves carry it. */
  const shownRevision = (dev: Device, id: string): string | undefined =>
    dev.engine.read().get<{ contentRevision?: string }>("draft", id)?.contentRevision ?? undefined;
  const editWords = async (dev: Device, body: string): Promise<void> => {
    const row = await letterRow();
    const rev = row ? shownRevision(dev, row.id) : undefined;
    await dev.engine.mutate({
      kind: "draft_save", draftId: row!.id, mailboxId, subject: LETTER, body, to: RECV, cc: [], bcc: [],
      ...(rev ? { ifContentRevision: rev } : {}),
    });
  };
  const editPlain = async (dev: Device, body: string): Promise<void> => {
    const rev = shownRevision(dev, plainId);
    await dev.engine.mutate({
      kind: "draft_save", draftId: plainId, mailboxId, subject: PLAIN, body, to: RECV, cc: [], bcc: [],
      ...(rev ? { ifContentRevision: rev } : {}),
    });
  };
  const takeBack = async (dev: Device, id: string): Promise<void> => {
    await dev.engine.mutate({ kind: "draft_schedule_cancel", draftId: id });
  };
  const runPass = async (): Promise<void> => { passes += 1; await bench.pass(); };
  /** The pass runs while a take-back is on its way: the cancel is held at the device, the pass
   * claims and waits at the door, the cancel arrives into the claim window. */
  const raceWithPass = async (dev: Device, id: string): Promise<void> => {
    await dev.pull(); // a device cannot take back what it has not seen — bring it up to date first
    const row = await letterRow();
    const due = row?.sendAt != null && new Date(row.sendAt) <= clock.now();
    bench.holdTheDoor.value = true;
    let releaseCancel = (): void => undefined;
    const cancelGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
    dev.holdNextWrite(cancelGate);
    passes += 1;
    const cancelP = dev.engine.mutate({ kind: "draft_schedule_cancel", draftId: id });
    const passP = bench.pass();
    if (due) {
      await Promise.race([bench.atTheDoor(), passP]);
      const seen = await letterRow();
      expect(seen?.status, "the pass never claimed the appointment").toBe("sending");
      releaseCancel();
      await cancelP;
    } else {
      await passP;
      releaseCancel();
      await cancelP;
    }
    bench.openTheDoor();
    await passP;
  };
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 8; round += 1) {
      for (const dev of devices) await dev.flush();
      for (const dev of devices) await dev.pull();
      if (devices.every((dev) => dev.engine.pendingMutations().length === 0)) return;
    }
  };

  const trace: Array<{ label: string; answers: string[] }> = [];
  const answerLine = (a: Answer): string => {
    const said = a.status >= 400 ? ` — ${(a.response as { message?: string } | null)?.message ?? "no words"}` : "";
    const row = a.row ? ` [row ${a.row.status}, sendAt ${a.row.sendAt ?? "none"}]` : "";
    const req = a.request as { subject?: string; body?: string; sendAt?: string } | null;
    const ask = req?.subject !== undefined ? ` asking "${req.subject}" with ${JSON.stringify(req.body ?? null)}`
      : req?.sendAt !== undefined ? ` asking sendAt ${req.sendAt}` : "";
    return `${a.device} ${a.method} ${a.path} answered ${a.status}${a.lost ? ", the answer lost on the way back" : ""}${row}${ask}${said}`;
  };
  const since = (marks: number[]): string[] => devices.flatMap((dev, i) => dev.answers.slice(marks[i]!).map(answerLine));
  const report = (): string => trace
    .map((t, i) => `${i + 1}. ${t.label}${t.answers.length ? `\n${t.answers.map((l) => `     ${l}`).join("\n")}` : ""}`)
    .join("\n");
  const step = async (label: string, run: () => Promise<void>, by?: Device): Promise<void> => {
    const marks = devices.map((dev) => dev.answers.length);
    const entry = { label, answers: [] as string[] };
    trace.push(entry);
    if (by) acted.add(by.name);
    try {
      await run();
    } finally {
      entry.answers = since(marks);
    }
  };

  try {
    for (let i = 0; i < 14; i += 1) {
      const cands = await candidates();
      const cand = cands[Math.floor(rnd() * cands.length)]!;
      await step(cand.label, cand.run, cand.by);
      await reconcile();
    }
    if (appointments.length === 0) {
      const dev = pick(...devices);
      dev.offline.value = false;
      await step(`forced: the ${dev.name} writes the letter and sets the appointment`, () =>
        scheduleAt(dev, null, futureAt(1 + Math.floor(rnd() * 3))), dev);
      await reconcile();
    }
    if (acted.size < 2) {
      const idle = devices.find((dev) => !acted.has(dev.name))!;
      idle.offline.value = false;
      await step(`forced: the ${idle.name} pulls`, () => idle.pull(), idle);
    }
    if (cuts === 0) {
      const dev = pick(...devices);
      await step(`forced: the ${dev.name} goes offline`, async () => { cuts += 1; dev.offline.value = true; }, dev);
      await step(`forced: the ${dev.name} comes back`, () => { dev.offline.value = false; }, dev);
    }
    if (!devices.some((dev) => dev.answers.some((a) => a.lost))) {
      const dev = devices.find((d) => !d.offline.value) ?? desktop;
      dev.offline.value = false;
      await step(`forced: the ${dev.name} loses the answer to its next pull`, async () => {
        dev.loseNextAnswer();
        await dev.pull();
      }, dev);
    }
    if (restarts === 0) {
      const dev = pick(...devices);
      await step(`forced: the ${dev.name} restarts over its store`, async () => {
        restarts += 1;
        await dev.restart();
      }, dev);
    }
    if (passes === 0) await step("forced: the pass runs", runPass);

    await step("the end: both devices come back and drain until nothing waits", async () => {
      for (const dev of devices) dev.offline.value = false;
      await settle();
    });
    await reconcile();
    await step("the pass runs twice", async () => { await runPass(); await runPass(); });
    await reconcile();
    /* Advance past the times of the appointments that still stand one at a time, and run the pass
       at each: an appointment the pass meets more than a day past its time is expired and closed,
       never delivered (the pass's own rule), so no later appointment may drag the clock past an
       earlier one's window. The pass claims due rows in (sendAt, id) order, so the deliveries
       come in that order too. */
    const standing = appointments
      .filter((a) => !a.takenBack && !a.superseded && !a.expired && !a.claimed)
      .sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || (x.id < y.id ? -1 : 1));
    for (const a of standing) {
      await step(`the time of the appointment at ${a.at} passes`, () => {
        const target = Math.max(clock.now().getTime(), Date.parse(a.at) + 3_600_000);
        clock.advance(target - clock.now().getTime());
      });
      await step("the pass runs twice", async () => { await runPass(); await runPass(); });
      await reconcile();
    }
    if (standing.length === 0) {
      await step("every appointment's time passes", () => {
        const latest = appointments.reduce((max, x) => Math.max(max, Date.parse(x.at)), clock.now().getTime());
        clock.advance(latest + 3_600_000 - clock.now().getTime());
      });
      await step("the pass runs twice more", async () => { await runPass(); await runPass(); });
    }
    await step("both devices drain once more", settle);
    await reconcile();

    // What left: every appointment that stands left once with the words the server last accepted
    // before the claim; one taken back in time never left; nothing else left.
    const live = appointments.filter((a) => !a.takenBack && !a.superseded && !a.expired);
    expect(deliveries, "the deliveries do not match the appointments that stand").toHaveLength(live.length);
    const byTime = [...live].sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || (x.id < y.id ? -1 : 1));
    for (let i = 0; i < byTime.length; i += 1) {
      const a = byTime[i]!;
      expect(a.claimed, "an appointment that stands was never claimed").toBe(true);
      expect(deliveries[i]!.text, "a standing appointment did not leave with its words").toBe(a.words);
    }
    expect(deliveries.every((d) => d.subject === LETTER), "something else was delivered").toBe(true);
    for (const a of appointments.filter((x) => x.takenBack)) {
      expect(a.claimed, "an appointment taken back in time was still claimed").toBe(false);
    }
    for (const a of appointments.filter((x) => x.superseded || x.expired)) {
      expect(a.claimed, "an appointment the server moved or closed was still claimed").toBe(false);
    }
    // No device shows an appointment that does not stand on the server.
    const kept = (await draftRows(bench.db)).filter((d) => d.status === "scheduled");
    for (const dev of devices) {
      const listed = scheduledSendsList(dev.engine.read());
      expect(listed.map((x) => `${x.id}@${x.sendAt}`).sort(), `${dev.name} shows an appointment the server does not hold`)
        .toEqual(kept.map((d) => `${d.id}@${d.sendAt?.toISOString()}`).sort());
    }
    // No device waits on something it was told is done.
    for (const dev of devices) {
      expect(dev.engine.pendingMutations(), `${dev.name} still waits on an answer`).toHaveLength(0);
    }
    // The words of every draft are those of the last accepted edit of THAT draft — from the
    // server's own yes — so a keepAsNew draft keeps the words it was created with, and no draft
    // holds words nobody asked for. What a device shows is what the server holds: no words
    // stand nowhere.
    const accepted = new Map<string, string>();
    const allAnswers = [...desktop.answers, ...phone.answers].sort((a, b) => a.seq - b.seq);
    for (const a of allAnswers) {
      if (!(a.status >= 200 && a.status < 300) || (a.method !== "PUT" && a.method !== "POST") || !a.path.includes("/drafts")) continue;
      const req = a.request as { body?: unknown } | null;
      if (typeof req?.body !== "string") continue;
      const putId = a.method === "PUT" ? /^\/drafts\/([^/]+)$/.exec(a.path)?.[1] : undefined;
      const createId = a.method === "POST" && /^\/drafts$/.test(a.path) ? (a.response as { id?: unknown } | null)?.id : undefined;
      const id = typeof putId === "string" ? putId : typeof createId === "string" ? createId : null;
      // A create asked for again under its key writes nothing: the words that stand are newer than its own.
      if (id && !(id === createId && accepted.has(id))) accepted.set(id, req.body);
    }
    for (const row of await draftRows(bench.db)) {
      expect(row.body, `the words of "${row.subject}" are not the last accepted edit of that draft`).toBe(accepted.get(row.id));
    }
    for (const dev of devices) {
      for (const row of await draftRows(bench.db)) {
        const seen = dev.engine.read().get<{ body?: string | null }>("draft", row.id);
        if (seen && typeof seen.body === "string") {
          expect(seen.body, `${dev.name} shows words the server does not hold`).toBe(row.body);
        }
      }
    }
  } catch (err) {
    throw new Error(`seed ${seed}, the drawn steps:\n${report()}\n— ${(err as Error).stack ?? String(err)}`);
  } finally {
    await bench.close();
  }

  /** What is possible at this moment: every step the state of the letter and the devices allows. */
  async function candidates(): Promise<Cand[]> {
    const row = await letterRow();
    const cands: Cand[] = [];
    for (const dev of devices) {
      if (!dev.offline.value) {
        cands.push({ label: `the ${dev.name} pulls`, by: dev, run: () => dev.pull() });
        cands.push({
          label: `the ${dev.name} loses the answer to its next pull`, by: dev,
          run: async () => { dev.loseNextAnswer(); await dev.pull(); },
        });
        cands.push({
          label: `the ${dev.name} loses the answer to its next edit of the ordinary draft`, by: dev,
          run: async () => { dev.loseNextAnswer(); await editPlain(dev, pick(...WORDS)); },
        });
        cands.push({
          label: `the ${dev.name} restarts over its store`, by: dev,
          run: async () => { restarts += 1; await dev.restart(); },
        });
        cands.push({ label: `the ${dev.name} edits the ordinary draft`, by: dev, run: () => editPlain(dev, pick(...WORDS)) });
        cands.push({ label: `the ${dev.name} goes offline`, by: dev, run: () => { cuts += 1; dev.offline.value = true; } });
        if (!row) {
          const days = 1 + Math.floor(rnd() * 3);
          cands.push({
            label: `the ${dev.name} writes the letter and sets the appointment ${days} ${days === 1 ? "day" : "days"} out`,
            by: dev, run: () => scheduleAt(dev, null, futureAt(days)),
          });
        } else if (row.status === "draft") {
          const days = 1 + Math.floor(rnd() * 3);
          cands.push({
            label: `the ${dev.name} sets the appointment again, ${days} ${days === 1 ? "day" : "days"} out`,
            by: dev, run: () => scheduleAt(dev, row.id, futureAt(days)),
          });
          cands.push({ label: `the ${dev.name} edits the letter's words`, by: dev, run: () => editWords(dev, pick(...WORDS)) });
        } else if (row.status === "scheduled") {
          cands.push({ label: `the ${dev.name} takes the appointment back`, by: dev, run: () => takeBack(dev, row.id) });
          cands.push({
            label: `the pass runs while the ${dev.name}'s take-back is on its way`, by: dev,
            run: () => raceWithPass(dev, row.id),
          });
        }
      }
      if (dev.offline.value) {
        cands.push({ label: `the ${dev.name} comes back`, by: dev, run: () => { dev.offline.value = false; } });
        cands.push({
          label: `the ${dev.name} comes back and pulls`, by: dev,
          run: async () => { dev.offline.value = false; await dev.pull(); },
        });
      }
      cands.push({ label: `the ${dev.name} flushes what it holds`, by: dev, run: () => dev.flush() });
    }
    const hours = 6 + Math.floor(rnd() * 25);
    cands.push({ label: `${hours} hours pass`, run: () => { clock.advance(hours * 3_600_000); } });
    cands.push({ label: "the pass runs", run: runPass });
    return cands;
  }
}