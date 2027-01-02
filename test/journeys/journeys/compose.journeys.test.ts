import { expect } from "vitest";
import { EVERY_WEB, WEB, journey, journeysOf, signedIn, type Guard } from "../bench/web.js";
import type { Account, Bench, Person } from "../bench/seam.js";

import { say, wordsWithDot } from "../vocabulary/catalogue.js";
import { PEOPLE } from "../vocabulary/world.js";

const OFFLINE: Guard[] = ["new letter", "reply"].map<Guard>((surface) => ({
  title: `The first ${surface} accepts text offline after the Ohbox loads`,
  rows: [],
  surfaces: WEB,
  needs: [],
  // The browser deliberately refuses every request after we take it offline.
  tolerates: [/^console: Failed to load resource: net::ERR_INTERNET_DISCONNECTED$/],
}));

const WHILE_LOADING: Guard[] = OFFLINE.map((guard) => ({
  ...guard,
  title: guard.title + " with a Settings script response held",
}));

const DELIVERY: Guard[] = ["after a reload", "while the first save is answering"].map((when) => ({
  title: `Adding the recipient late ${when} sends from one draft and Write starts empty`,
  rows: [], surfaces: WEB, needs: [],
}));

const RECOVERY: Guard[] = [
  { title: "A closed tab offers its draft once and sending the restored draft leaves nothing in Drafts", rows: [], surfaces: WEB, needs: [] },
  { title: "Closing after the server accepted Send does not bring back the draft", rows: [], surfaces: WEB, needs: [] },
  { title: "An app update keeps the existing draft until it is sent", rows: [], surfaces: WEB, needs: [] },
  { title: "An offline send goes once after reconnect and clears the draft", rows: [], surfaces: WEB, needs: [],
    tolerates: [/^console: Failed to load resource: net::ERR_INTERNET_DISCONNECTED$/] },
  { title: "Send later keeps one scheduled message and clears the composer", rows: [], surfaces: WEB, needs: [] },
  { title: "Sending a saved reply leaves no reply draft", rows: [], surfaces: WEB, needs: [] },
  { title: "Discarded compose words do not come back after opening a new tab", rows: [], surfaces: WEB, needs: [] },
  { title: "Reload after losing the first save answer keeps one draft through Send", rows: [], surfaces: WEB, needs: [] },
  { title: "Send survives closing before the first save answers", rows: [], surfaces: WEB, needs: [] },
  { title: "Pressing Send seals the letter while the first save is answering", rows: [], surfaces: WEB, needs: [] },
  { title: "A fresh tab at Compose starts empty and Drafts holds the closed tab's letter", rows: [], surfaces: WEB, needs: [] },
  { title: "A waiting Send finishes when Drafts opens immediately in another tab", rows: [], surfaces: WEB, needs: [] },
];

const REPLY_BEFORE_OUTBOX: Guard = {
  title: "A reply sends once when its tab closes before the outbox commits",
  rows: [], surfaces: WEB, needs: [],
};
const LARGE_SEND = ["new letter", "reply", "planned letter"].map<Guard>((kind) => ({
  title: `A large attachment offers Open for a ${kind} marked not sent when the tab closes before the outbox commits`,
  rows: [], surfaces: WEB, needs: [],
}));
const RESTART = ["two windows", "an offline check", "a connection returning", "delivery elsewhere", "deletion", "another account",
  "an outbox commit", "no first save", "a close before paint", "delivery during the check", "deletion during the check",
  "a plan during the check", "an edit during the check", "delivery after the last read",
  "writing during recovery", "a slow body read", "an unreadable body", "delivery after the notice", "a reload before Open"] as const;
const LARGE_RESTART = RESTART.map<Guard>((when) => ({
  title: `A large attachment and a restart with ${when}`,
  rows: [], surfaces: WEB, needs: [],
  ...(when === "an unreadable body" ? { tolerates: [
    /^http response with a status of 503: GET$/,
    /^console: Failed to load resource: the server responded with a status of 503 .*$/,
  ] } : {}),
  ...(when === "an offline check" ? { tolerates: OFFLINE[0]!.tolerates } : {}),
  ...(when === "no first save" || when === "deletion during the check" ? { tolerates: [
    /^http response with a status of 404: GET$/,
    /^console: Failed to load resource: the server responded with a status of 404 \(Not Found\)$/,
  ] } : {}),
}));
const ORDINARY_SEND: Guard[] = ["saved draft", "fresh letter"].map((kind) => ({
  title: `A ${kind} sends when its tab closes before the outbox commits`,
  rows: [], surfaces: WEB, needs: [],
}));
const DISCARD_FROM_ANOTHER_TAB: Guard[] = [
  {
    title: "Discarding a saved draft in another tab clears its recovery copy",
    rows: [], surfaces: WEB, needs: [],
  },
  {
    title: "Discarding a saved draft in another tab keeps newer unsaved words",
    rows: [], surfaces: WEB, needs: [],
  },
];
const SEND_FROM_ANOTHER_TAB: Guard[] = [
  { title: "Sending a saved draft in another tab clears its recovery copy", rows: [], surfaces: WEB, needs: [] },
  { title: "Sending a saved draft in another tab keeps newer unsent words", rows: [], surfaces: WEB, needs: [] },
];
const SYNCED_SEND: Guard = {
  title: "Sync clears both tabs' copies of a sent draft when the retry fails", rows: [], surfaces: WEB, needs: [],
  tolerates: [
    /^http response with a status of 503: POST$/,
    /^console: Failed to load resource: the server responded with a status of 503 \(Service Unavailable\)$/,
  ],
};
const SYNCED_DISCARD: Guard[] = [
  { title: "A closed tab's saved draft leaves Drafts after it is discarded elsewhere", rows: [], surfaces: WEB, needs: [] },
  { title: "A draft opened from Drafts and closed leaves Drafts after it is discarded elsewhere", rows: [], surfaces: WEB, needs: [] },
];
const OPEN_DRAFTS: Guard = {
  title: "A synced discard takes the letter out of the open Drafts", rows: [], surfaces: WEB, needs: [],
};
const SEND_BEFORE_FIRST_WRITE: Guard = {
  title: "Send survives closure before the first autosave reaches browser storage", rows: [], surfaces: WEB, needs: [],
  // The first-save lookup returns 404 to say the key is vacant before the sealed Send creates its row.
  tolerates: [
    /^http response with a status of 404: GET$/,
    /^console: Failed to load resource: the server responded with a status of 404 \(Not Found\)$/,
  ],
};

type DraftChange = { id: string; entity?: { subject?: string; status?: string } };

async function draftChanges(b: Bench, a: Account) {
  const res = await b.ask(a, "GET", "/sync?since=0&types=draft&limit=100", { session: "fresh" });
  expect(res.status).toBe(200);
  return (res.body as { changes: { creates: DraftChange[]; updates: DraftChange[]; deletes: DraftChange[] } }).changes;
}

async function draftStates(b: Bench, a: Account, subject?: string): Promise<string[]> {
  const changes = await draftChanges(b, a);
  const latest = new Map([...changes.creates, ...changes.updates].map((row) => [row.id, row.entity]));
  for (const row of changes.deletes) latest.delete(row.id);
  return [...latest.values()].flatMap((row) => row?.status && (subject === undefined || row.subject === subject) ? [row.status] : []);
}

const SUBJECT = "Garden delivery";
const WORDS = "The seedlings are ready.";
const MARK = /The seedlings are ready/;
const scratchWords = async (p: Person) => Object.values(await p.kept(MARK)).flat();
const CORRECTION = "Please use the side entrance.";
const draftNamed = (p: Person): string => `${say("drafts.noRecipient", {}, p.lang)}: ${SUBJECT}`;
/** The letters Drafts lists under the subject; none when it draws no list. */
const inDrafts = async (p: Person): Promise<string[]> =>
  (await p.listedNow("list-drafts", "button")).filter((name) => name.includes(SUBJECT));

async function startLetter(b: Bench): Promise<{ account: Account; person: Person }> {
  const account = await b.account();
  await account.planter.mailboxId();
  const person = await b.person({ account, clock: "driven" });
  await person.arrive("ohbox");
  await person.act("press", "rail-compose");
  await person.act("type", "compose-subject", { value: SUBJECT });
  await person.act("write", "compose-body", { value: WORDS });
  return { account, person };
}

async function startReply(b: Bench): Promise<{ account: Account; person: Person }> {
  const account = await b.account();
  const [letter] = await account.planter.plant({ conversations: [
    { from: PEOPLE.ben, subject: "Garden question", text: "How are the seedlings?", pile: "ohbox" },
  ] });
  const person = await b.person({ account, clock: "driven" });
  await person.arrive("ohbox");
  await person.act("press", "conversation", { named: `${letter!.from}: ${letter!.subject}` });
  await person.act("press", "reply");
  await person.act("write", "reply-body", { value: WORDS });
  return { account, person };
}

async function openSavedLetter(b: Bench): Promise<{ account: Account; person: Person }> {
  const account = await b.account();
  const mailboxId = await account.planter.mailboxId();
  const seed = await b.ask(account, "POST", "/drafts", { session: "fresh", body: { mailboxId, subject: SUBJECT, body: WORDS } });
  expect(seed.status).toBe(201);
  const person = await b.person({ account });
  await person.arrive("drafts");
  await person.act("press", "conversation", { named: `${say("drafts.noRecipient", {}, person.lang)}: ${SUBJECT}` });
  await person.here("compose");
  expect(await person.text("compose-body")).toBe(WORDS);
  return { account, person };
}

/** The closed tab's newer words are one letter in Drafts, and open whole. Beside a sent letter they stay on this
 *  device, and the row reads them out. */
async function keepsCorrection(person: Person, onDevice: boolean): Promise<void> {
  const named = draftNamed(person) + (onDevice ? `, ${WORDS} ${CORRECTION}` : "");
  await person.arrive("drafts");
  // The kept letter is listed from this device first and from the account once it is saved there.
  await expect.poll(() => inDrafts(person), { timeout: 20_000 }).toEqual([named]);
  await person.act("press", "conversation", { named });
  await person.here("compose");
  await expect.poll(() => person.text("compose-body")).toBe(`${WORDS} ${CORRECTION}`);
}

async function sentWithoutDraft(b: Bench, account: Account, person: Person, subject?: string): Promise<void> {
  await expect.poll(() => draftStates(b, account, subject), { timeout: 20_000 }).toEqual(["sent"]);
  await person.arrive("drafts");
  await expect.poll(() => scratchWords(person), { timeout: 20_000 }).toEqual([]);
  await expect.poll(() => inDrafts(person)).toEqual([]);
}

/** A pressed send spends five seconds in the reader before it goes to the server. */
async function finishUndoWindow(person: Person): Promise<void> {
  await person.see("compose-undo-send");
  await person.later(5_000);
  await person.gone("compose-undo-send");
}

const addressLetter = (p: Person): Promise<void> => p.act("type", "compose-to", { value: "ben@lichtgrat.example" });

async function changeFromAnotherDevice(b: Bench, account: Account, when: typeof RESTART[number] | undefined) {
  const sender = await b.person({ account: await b.account(account), clock: "driven" });
  await sender.arrive("drafts");
  await expect.poll(() => inDrafts(sender)).toHaveLength(1);
  await sender.act("press", "conversation", { named: (await inDrafts(sender))[0]! });
  await sender.here("compose");
  await addressLetter(sender);
  if (when === "a plan during the check") {
    await sender.act("press", "compose-later");
    await sender.act("keyIn", "compose-later-menu", { value: "2" });
    await expect.poll(() => draftStates(b, account)).toEqual(["scheduled"]);
  } else if (when === "an edit during the check") {
    await sender.act("keyIn", "compose-body", { value: "ControlOrMeta+A" });
    await sender.act("write", "compose-body", { value: `${WORDS} ${CORRECTION}` });
    await sender.later(3_000);
    await expect.poll(async () => JSON.stringify(await draftChanges(b, account))).toContain(CORRECTION);
  } else {
    await sender.act("press", "compose-send");
    await finishUndoWindow(sender);
    await expect.poll(() => draftStates(b, account)).toEqual(["sent"]);
  }
}

async function closeDuringLargeSend(b: Bench, index: number) {
  const when = RESTART[index - LARGE_SEND.length];
  const reply = index === 1;
  const { account, person } = await (reply ? startReply(b) : startLetter(b));
  if (when !== "no first save") {
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account)).toEqual(["draft"]);
  }
  if (!reply) await addressLetter(person);
  const other = await person.tab();
  await person.attachFile("garden.bin", 5 * 1024 * 1024);
  if (when !== "an outbox commit") await person.holdMirrorWrites();
  if (index === 2) {
    await person.act("press", "compose-later");
    await person.act("keyIn", "compose-later-menu", { value: "2" });
  } else await person.act("press", reply ? "reply-send" : "compose-send");
  if (when === "an outbox commit") {
    await person.see("compose-undo-send");
    await expect.poll(() => person.storedWriting(WORDS)).toContain("outbox_entry:mail_send:");
  }
  await person.closeTab();
  return { account, person, other, reply, when };
}

async function checkUnsentNotice(
  b: Bench, index: number, from: number, start: Awaited<ReturnType<typeof closeDuringLargeSend>>,
  body: Awaited<ReturnType<Person["withholdDraftBody"]>> | null,
) {
  const { account, other, reply, when } = start;
  const failed = wordsWithDot(reply ? "reply.statusFailed" : "compose.statusFailed", other.lang);
  const claims = async () => Object.values(await other.kept(/"tooLarge":true/)).flat();
  await other.until(() => other.shows(failed), "the unsent notice", 10_000);
  await expect.poll(claims).toEqual([]);
  await other.see("open-unsent");
  expect(b.heard.slice(from).filter((r) => r.pattern === "/drafts/:id/send")).toHaveLength(0);
  if (when === "writing during recovery") {
    expect(await other.holds("compose-subject")).toBe("A different letter");
    await other.act("press", "open-unsent");
    await other.readsWithDot("compose.notSentOpenBlocked");
    expect(await other.text("compose-body")).toBe(CORRECTION);
    return;
  }
  expect(await other.offered(reply ? "reply-body" : "compose-body")).toBe(false);
  expect(await draftStates(b, account)).toEqual(["draft"]);
  if (when === "delivery after the notice") {
    await changeFromAnotherDevice(b, account, when);
    await other.signalReconnect();
    await other.until(async () => !await other.shows(failed), "the notice to leave after delivery");
    expect(await other.offered("open-unsent")).toBe(false);
    return;
  }
  if (when === "a reload before Open") {
    await other.reload();
    await other.here("ohbox");
    expect(await other.shows(failed)).toBe(false);
    await other.act("press", "rail-drafts");
    await other.see("list-drafts");
    await other.until(() => other.shows(failed), "the unsent line on the draft");
    expect(await other.offered("open-unsent")).toBe(false);
    return;
  }
  if (body) expect(body.reads()).toBe(0);
  await other.act("press", "open-unsent");
  if (body) {
    await expect.poll(body.reads).toBeGreaterThan(0);
    if (when === "an unreadable body") {
      await other.readsWithDot("drafts.bodyUnavailable");
      expect(await other.offered("compose-body")).toBe(false);
      await other.arrive("drafts");
      await other.until(() => other.shows(failed), "the refusal on the saved letter");
      return;
    }
    await other.later(9_000);
    body.release();
  }
  await other.see(reply ? "reply-body" : "compose-body");
  expect(await other.text(reply ? "reply-body" : "compose-body")).toBe(when === "an edit during the check" ? `${WORDS} ${CORRECTION}` : WORDS);
  if (index === 0) {
    await other.reload();
    await other.here("compose");
    expect(await other.shows(failed)).toBe(false);
  }
}

function holdDraftAnswer(b: Bench, path: "/drafts" | "/drafts/:id/send"): () => boolean {
  const from = b.heard.length;
  let held = false;
  b.faults.push((method, pattern) => {
    if (held || method !== "POST" || pattern !== path) return null;
    held = true;
    return "hold-answer";
  });
  return () => b.heard.slice(from).some((row) => row.method === "POST" && row.pattern === path && row.status < 300);
}

export const GUARDS: Guard[] = [
  { title: "A letter with a recipient, a subject and words can be sent", rows: [], surfaces: EVERY_WEB, needs: [] },
  { title: "The demo sends a letter and says so", rows: [], surfaces: ["W-d"], needs: [] },
  {
    title: "A letter whose formatting was removed and retyped plain is still sent",
rows: [], surfaces: ["W-d"], needs: [],
  },
  ...OFFLINE,
  ...WHILE_LOADING,
  ...DELIVERY,
  ...RECOVERY,
  ...LARGE_SEND,
  ...LARGE_RESTART,
  ...ORDINARY_SEND,
  REPLY_BEFORE_OUTBOX,
  ...DISCARD_FROM_ANOTHER_TAB,
  ...SEND_FROM_ANOTHER_TAB,
  SYNCED_SEND,
  ...SYNCED_DISCARD,
  OPEN_DRAFTS,
  SEND_BEFORE_FIRST_WRITE,
];

journeysOf("compose", () => {
  SYNCED_DISCARD.forEach((guard, index) => journey(guard, async (b) => {
    const { account, person } = index === 0 ? await startLetter(b) : await openSavedLetter(b);
    if (index === 0) await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    const { creates } = await draftChanges(b, account);
    const draft = creates.find((change) => change.entity?.subject === SUBJECT);
    expect(draft).toBeDefined();
    const next = await person.tab();
    await person.closeTab();
    await next.arrive("drafts");
    await next.see("conversation", { named: draftNamed(next) });
    const discarded = await b.ask(account, "DELETE", `/drafts/${draft!.id}`, { session: "fresh" });
    expect(discarded.status).toBe(204);
    await next.reload();
    await next.here("drafts");
    await expect.poll(() => next.storedWriting(WORDS), { timeout: 20_000 }).toEqual([]);
    await expect.poll(() => scratchWords(next), { timeout: 15_000 }).toEqual([]);
    await expect.poll(() => inDrafts(next)).toEqual([]);
  }));

  journey(OPEN_DRAFTS, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    const { creates } = await draftChanges(b, account);
    const draft = creates.find((change) => change.entity?.subject === SUBJECT)!;
    await expect.poll(() => person.storedWriting(WORDS, SUBJECT)).toContain("draft");
    const next = await person.tab();
    await person.closeTab();
    await next.arrive("drafts");
    await next.see("conversation", { named: draftNamed(next) });
    const discarded = await b.ask(account, "DELETE", `/drafts/${draft.id}`, { session: "fresh" });
    expect(discarded.status).toBe(204);
    await next.signalReconnect();
    await next.later(500);
    await expect.poll(() => next.storedWriting(WORDS, SUBJECT)).toEqual([]);
    await expect.poll(() => scratchWords(next)).toEqual([]);
    await expect.poll(() => inDrafts(next)).toEqual([]);
  });

  journey(SYNCED_SEND, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    const sender = await person.tab();
    await sender.arrive("drafts");
    await person.closeTab();
    await expect.poll(() => scratchWords(sender), { timeout: 15_000 }).toEqual([]);
    await sender.act("press", "conversation", { named: draftNamed(sender) });
    await sender.here("compose");
    await addressLetter(sender);
    let held = false;
    b.faults.push((method, pattern) => {
      if (method !== "POST" || pattern !== "/drafts/:id/send") return null;
      if (held) return "refuse";
      held = true;
      return "hold-answer";
    });
    const from = b.heard.length;
    const next = await sender.tab();
    await sender.act("press", "compose-send");
    await finishUndoWindow(sender);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["sent"]);
    await sender.closeTab();
    await next.arrive("compose");
    const answers = () => b.heard.slice(from).filter((r) => r.method === "POST" && r.pattern === "/drafts/:id/send");
    await expect.poll(() => answers().map(({ status }) => status), { timeout: 20_000 }).toContain(503);
    await expect.poll(() => next.storedWriting(WORDS, SUBJECT), { timeout: 20_000 }).toContain("sent-draft");
    await expect.poll(() => scratchWords(next), { timeout: 15_000 }).toEqual([]);
    expect(await next.holds("compose-subject")).toBe("");
    await next.arrive("drafts");
    await expect.poll(() => inDrafts(next)).toEqual([]);
    expect(answers().filter(({ status }) => status === 200)).toHaveLength(1);
    expect(b.heard.slice(from).filter((r) => r.status === 503).every((r) => r.pattern === "/drafts/:id/send")).toBe(true);
  });

  journey(SEND_BEFORE_FIRST_WRITE, async (b) => {
    const from = b.heard.length;
    const { account, person } = await startLetter(b);
    const other = await person.tab();
    await person.holdMirrorWrites();
    await person.later(3_000);
    await addressLetter(person);
    await person.act("press", "compose-send");
    await person.closeTab();
    expect(await draftStates(b, account, SUBJECT)).toEqual([]);
    expect(b.heard.slice(from).filter((r) => r.method === "POST" && r.pattern.startsWith("/drafts"))).toEqual([]);
    expect(await other.storedWriting(WORDS)).toContain("pressed-send");
    await other.arrive("drafts");
    await expect.poll(async () => {
      const requests = b.heard.slice(from).filter((r) => r.pattern.startsWith("/drafts"));
      return requests.some((r) => r.method === "POST" && r.pattern === "/drafts/:id/send" && r.status < 300)
        ? "delivered" : { requests, mirror: await other.storedWriting(WORDS) };
    }, { timeout: 20_000 }).toBe("delivered");
    await sentWithoutDraft(b, account, other, SUBJECT);
    await expect.poll(() => other.storedWriting(WORDS)).toEqual([]);
    const changes = await draftChanges(b, account);
    expect(new Set([...changes.creates, ...changes.updates, ...changes.deletes].map((row) => row.id)).size).toBe(1);
    expect(b.heard.slice(from).filter((r) => r.status === 404)).toEqual([
      { method: "GET", pattern: "/drafts/:id", status: 404 },
    ]);
    expect(b.problems().filter((problem) => problem.includes("status of 404")
      && !/ \(\/api\/drafts\/[0-9a-f-]{36}\)$/.test(problem))).toEqual([]);
    expect(b.heard.slice(from).filter((r) => r.method === "POST" && r.pattern === "/drafts/:id/send")).toHaveLength(1);
  });

  SEND_FROM_ANOTHER_TAB.forEach((guard, index) => journey(guard, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    const other = await person.tab();
    await other.arrive("drafts");
    if (index === 1) await person.act("write", "compose-body", { value: ` ${CORRECTION}` });
    await person.closeTab();
    // Drafts already holds a saved letter's words; only newer ones stay behind in the browser.
    if (index === 0) await expect.poll(() => scratchWords(other), { timeout: 15_000 }).toEqual([]);
    else expect(await scratchWords(other)).toContain("The seedlings are ready");
    await other.act("press", "conversation", { named: draftNamed(other) });
    await other.here("compose");
    // The row opens with what the account holds, not with another tab's unsaved words.
    await expect.poll(() => other.text("compose-body")).toBe(WORDS);
    await addressLetter(other);
    await other.act("press", "compose-send");
    await finishUndoWindow(other);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["sent"]);
    const next = await other.tab();
    if (index === 1) return keepsCorrection(next, true);
    await expect.poll(() => scratchWords(other), { timeout: 20_000 }).toEqual([]);
    await next.arrive("compose");
    expect(await next.holds("compose-subject")).toBe("");
    await next.arrive("drafts");
    await expect.poll(() => inDrafts(next)).toEqual([]);
    expect(await scratchWords(next)).toEqual([]);
  }));

  ORDINARY_SEND.forEach((guard, index) => journey(guard, async (b) => {
    const { account, person } = await startLetter(b);
    const from = b.heard.length;
    const other = await person.tab();
    if (index === 0) {
      await person.later(3_000);
      await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
      await expect.poll(() => other.storedWriting(WORDS)).toContain("draft");
    } else {
      expect(await draftStates(b, account, SUBJECT)).toEqual([]);
    }
    await addressLetter(person);
    await person.holdMirrorWrites();
    await person.act("press", "compose-send");
    await person.closeTab();
    // An open shell can recover the send as soon as the original tab closes.
    expect(await other.storedWriting(WORDS)).toContain("pressed-send");
    await other.arrive("drafts");
    await sentWithoutDraft(b, account, other, SUBJECT);
    await expect.poll(() => other.storedWriting(WORDS)).toEqual([]);
    expect(b.heard.slice(from).filter((r) => r.method === "POST" && r.pattern === "/drafts/:id/send")).toHaveLength(1);
  }));

  DISCARD_FROM_ANOTHER_TAB.forEach((guard, index) => journey(guard, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    const other = await person.tab();
    await other.arrive("drafts");
    if (index === 1) await person.act("write", "compose-body", { value: ` ${CORRECTION}` });
    await person.closeTab();
    if (index === 0) await expect.poll(() => scratchWords(other), { timeout: 15_000 }).toEqual([]);
    else expect(await scratchWords(other)).toContain("The seedlings are ready");
    await other.act("press", "conversation", { named: draftNamed(other) });
    await other.here("compose");
    // The row opens with what the account holds, not with another tab's unsaved words.
    await expect.poll(() => other.text("compose-body")).toBe(WORDS);
    await other.act("press", "compose-cancel");
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual([]);
    const next = await other.tab();
    if (index === 1) return keepsCorrection(next, false);
    await expect.poll(() => scratchWords(other)).toEqual([]);
    await next.arrive("drafts");
    await expect.poll(() => inDrafts(next)).toEqual([]);
    expect(await scratchWords(next)).toEqual([]);
  }));

  DELIVERY.forEach((guard, index) => journey(guard, async (b) => {
    const account = await b.account();
    await account.planter.mailboxId();
    const person = await b.person({ account, clock: "driven" });
    await person.arrive("ohbox");
    await person.act("press", "rail-compose");
    const subject = "Garden delivery";
    const words = "The seedlings are ready.";
    const createsFrom = b.heard.length;
    if (index === 1) b.faults.push((method, path) => method === "POST" && path === "/drafts" ? "hold" : null);
    await person.act("type", "compose-subject", { value: subject });
    await person.act("write", "compose-body", { value: words });
    await person.later(3_000);

    if (index === 0) {
      await expect.poll(() => draftStates(b, account, subject), { timeout: 20_000 }).toContain("draft");
      const second = await person.tab();
      await second.arrive("ohbox");
      await second.act("press", "rail-compose");
      expect(await second.holds("compose-subject")).toBe("");
      await person.reload();
      await person.here("compose");
      await expect.poll(() => person.holds("compose-subject")).toBe(subject);
    } else {
      await person.until(async () => b.held().includes("POST /drafts"), "the first save on the wire");
    }

    await person.act("type", "compose-to", { value: "ben@lichtgrat.example" });
    await person.act("press", "compose-send");
    await person.later(500);
    b.release();
    await expect.poll(() => draftStates(b, account, subject), { timeout: 20_000 }).toContain("sent");
    await person.later(4_000);
    await person.arrive("drafts");
    expect(await person.shows(subject)).toBe(false);
    expect(await draftStates(b, account, subject)).toEqual(["sent"]);
    expect(Object.values(await person.kept(/The seedlings are ready/)).flat()).toEqual([]);
    expect(b.heard.slice(createsFrom).filter((r) => r.method === "POST" && r.pattern === "/drafts")).toHaveLength(1);
    await person.act("press", "rail-compose");
    expect(await person.holds("compose-subject")).toBe("");
  }));

  journey(RECOVERY[0]!, async (b) => {
    const { account, person } = await startLetter(b);
    const tab = await person.tab();
    await person.closeTab();
    await tab.arrive("drafts");
    await expect.poll(() => inDrafts(tab), { timeout: 20_000 }).toEqual([draftNamed(tab)]);
    await tab.act("press", "conversation", { named: draftNamed(tab) });
    await tab.here("compose");
    await expect.poll(() => tab.text("compose-body")).toBe(WORDS);
    await addressLetter(tab);
    await tab.act("press", "compose-send");
    await sentWithoutDraft(b, account, tab, SUBJECT);
  });

  journey(RECOVERY[1]!, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    await addressLetter(person);
    const answered = holdDraftAnswer(b, "/drafts/:id/send");
    const tab = await person.tab();
    await person.act("press", "compose-send");
    await person.until(async () => answered(), "the send accepted by the server");
    await person.closeTab();
    await sentWithoutDraft(b, account, tab, SUBJECT);
    await tab.act("press", "rail-compose");
    expect(await tab.holds("compose-subject")).toBe("");
  });

  journey(RECOVERY[2]!, async (b) => {
    const { account, person } = await startLetter(b);
    await person.restartForNewBuild();
    await person.here("compose");
    await expect.poll(() => person.holds("compose-subject")).toBe(SUBJECT);
    await addressLetter(person);
    await person.act("press", "compose-send");
    await person.later(4_000);
    await sentWithoutDraft(b, account, person, SUBJECT);
  });

  journey(RECOVERY[3]!, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    await person.goOffline();
    await addressLetter(person);
    await person.act("press", "compose-send");
    await person.later(3_000);
    expect(await draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    await person.goOnline();
    await person.later(10_000);
    await sentWithoutDraft(b, account, person, SUBJECT);
  });

  journey(RECOVERY[4]!, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    await addressLetter(person);
    await person.act("press", "compose-later");
    await person.act("keyIn", "compose-later-menu", { value: "2" });
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["scheduled"]);
    await expect.poll(() => scratchWords(person), { timeout: 20_000 }).toEqual([]);
    await person.arrive("drafts");
    expect((await person.listed("list-scheduled", "button")).filter((name) => name.includes(SUBJECT))).toHaveLength(1);
    expect(await person.offered("list-drafts")).toBe(false);
    await person.act("press", "rail-compose");
    expect(await person.holds("compose-subject")).toBe("");
  });

  [...LARGE_SEND, ...LARGE_RESTART].forEach((guard, index) => journey(guard, async (b) => {
    const from = b.heard.length;
    const start = await closeDuringLargeSend(b, index);
    const { account, person, other, when } = start;
    const failed = wordsWithDot("compose.statusFailed", other.lang);
    if (when === "another account") {
      const second = await b.account();
      await second.planter.mailboxId();
      await b.signedInElsewhere(person, second);
      await other.arrive("ohbox");
      expect(await other.shows(WORDS)).toBe(false);
      expect(await other.shows(failed)).toBe(false);
      return;
    }
    if (when === "a close before paint") {
      const interrupted = await other.tab();
      await interrupted.leaveBeforePaint(failed);
    }
    const body = when === "a slow body read" || when === "an unreadable body"
      ? await other.withholdDraftBody(SUBJECT, when === "a slow body read") : null;
    const claims = async () => Object.values(await other.kept(/"tooLarge":true/)).flat();
    if (when === "delivery after the last read") {
      b.faults.push((method, path) => method === "GET" && path === "/drafts/:id" ? "delay-answer" : null);
      await other.front();
      await other.until(() => Promise.resolve(b.held().includes("answer GET /drafts/:id")), "the last answer");
      b.faults.pop();
      await changeFromAnotherDevice(b, account, when);
      b.release();
      await expect.poll(claims).toEqual([]);
      expect(await other.shows(failed)).toBe(false);
      expect(await other.offered("compose-body")).toBe(false);
      return;
    }
    const during = when?.endsWith("during the check");
    if (during) {
      b.faults.push((_, path) => path === "/drafts/:id/send-attempt" ? "hold" : null);
      await other.front();
      await other.until(() => Promise.resolve(b.held().includes("GET /drafts/:id/send-attempt")), "the send check");
    }
    if (when === "deletion" || when === "deletion during the check") {
      const [row] = (await draftChanges(b, account)).creates;
      expect((await b.ask(account, "DELETE", `/drafts/${row!.id}`, { session: "fresh" })).status).toBe(204);
    } else if (when === "delivery elsewhere" || during) {
      await changeFromAnotherDevice(b, account, when);
    }
    if (during) {
      b.faults.pop();
      b.release();
    }
    if (when === "two windows") {
      const second = await other.tab();
      await Promise.all([other.front(), second.front()]);
      const reports = () => Promise.all([other.shows(failed), second.shows(failed)]);
      await expect.poll(async () => (await reports()).filter(Boolean), { timeout: 10_000 }).toHaveLength(1);
      await expect.poll(claims).toEqual([]);
      expect((await reports()).filter(Boolean)).toHaveLength(1);
      return;
    }
    if (when === "a connection returning" || when === "writing during recovery")
      b.faults.push((_, path) => path === "/drafts/:id/send-attempt" ? "hold" : null);
    if (when === "an offline check") await other.disconnectAtSendCheck();
    else if (!during) await other.front();
    if (when === "an outbox commit") {
      await other.here("ohbox");
      await other.later(10_000);
      await expect.poll(() => draftStates(b, account), { timeout: 20_000 }).toEqual(["sent"]);
      expect(await other.shows(failed)).toBe(false);
      expect(b.heard.slice(from).filter((r) => r.pattern === "/drafts/:id/send")).toHaveLength(1);
      return;
    }
    if (when === "deletion" || when === "delivery elsewhere" || (during && when !== "an edit during the check")) {
      await other.here("ohbox");
      await expect.poll(claims).toEqual([]);
      expect(await other.shows(failed)).toBe(false);
      expect(await other.offered("compose-body")).toBe(false);
      return;
    }
    if (when === "an offline check") {
      await other.later(3_000);
      expect(await other.shows(failed)).toBe(false);
      expect(await claims()).toHaveLength(1);
      await other.goOnline();
      await other.signalReconnect();
    }
    if (when === "a connection returning" || when === "writing during recovery") {
      await other.until(() => Promise.resolve(b.held().includes("GET /drafts/:id/send-attempt")), "a check before opening");
      expect(await other.shows(failed)).toBe(false);
      expect(await claims()).toHaveLength(1);
      if (when === "writing during recovery") {
        await other.act("press", "rail-compose");
        await other.act("type", "compose-subject", { value: "A different letter" });
        await other.act("write", "compose-body", { value: CORRECTION });
        await other.later(3_000);
        await expect.poll(() => draftStates(b, account)).toEqual(["draft", "draft"]);
      }
      b.faults.pop();
      b.release();
    }
    if (when === "no first save") {
      await other.reads("frame.notice.sendFailed");
      expect(await other.offered("compose-body")).toBe(false);
      return;
    }
    await checkUnsentNotice(b, index, from, start, body);
  }));

  journey(REPLY_BEFORE_OUTBOX, async (b) => {
    const { account, person } = await startReply(b);
    const other = await person.tab();
    await person.holdMirrorWrites();
    await person.later(500);
    const from = b.heard.length;
    await person.act("press", "reply-send");
    await person.closeTab();
    await other.arrive("drafts");
    await sentWithoutDraft(b, account, other);
    expect(b.heard.slice(from).filter((r) => r.method === "POST" && r.pattern === "/drafts/:id/send")).toHaveLength(1);
  });

  journey(RECOVERY[5]!, async (b) => {
    const { account, person } = await startReply(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account)).toEqual(["draft"]);
    await person.act("press", "reply-send");
    await person.later(4_000);
    await sentWithoutDraft(b, account, person);
  });

  journey(RECOVERY[6]!, async (b) => {
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    await person.act("press", "compose-cancel");
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual([]);
    const other = await person.tab();
    await other.arrive("drafts");
    expect(await other.shows(SUBJECT)).toBe(false);
    expect(await scratchWords(other)).toEqual([]);
    await other.act("press", "rail-compose");
    expect(await other.holds("compose-subject")).toBe("");
  });

  journey(RECOVERY[7]!, async (b) => {
    const account = await b.account();
    await account.planter.mailboxId();
    const person = await b.person({ account, clock: "driven" });
    await person.arrive("ohbox");
    const answered = holdDraftAnswer(b, "/drafts");
    await person.act("press", "rail-compose");
    await person.act("type", "compose-subject", { value: SUBJECT });
    await person.act("write", "compose-body", { value: WORDS });
    await person.later(3_000);
    await person.until(async () => answered(), "the draft saved on the server");
    await expect.poll(() => draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    await person.reload();
    await person.here("compose");
    await expect.poll(() => person.holds("compose-subject")).toBe(SUBJECT);
    await addressLetter(person);
    await person.act("press", "compose-send");
    await person.later(4_000);
    await sentWithoutDraft(b, account, person, SUBJECT);
    const changes = await draftChanges(b, account);
    expect(new Set([...changes.creates, ...changes.updates, ...changes.deletes].map((row) => row.id)).size).toBe(1);
  });

  [RECOVERY[8]!, RECOVERY[11]!].forEach((guard, index) => journey(guard, async (b) => {
    const firstRequest = b.heard.length;
    const answered = holdDraftAnswer(b, "/drafts");
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await person.until(async () => answered(), "the first draft save accepted by the server");
    expect(await draftStates(b, account, SUBJECT)).toEqual(["draft"]);
    await addressLetter(person);
    const other = await person.tab();
    if (index === 0) await person.holdMirrorWrites();
    await person.act("press", "compose-send");
    await person.closeTab();
    if (index === 0) expect(await other.storedWriting(WORDS)).toContain("pressed-send");
    b.release();
    await other.arrive("drafts");
    const delivered = () => b.heard.slice(firstRequest).filter(({ method, pattern, status }) =>
      method === "POST" && pattern === "/drafts/:id/send" && status < 300);
    await expect.poll(async () => {
      const requests = b.heard.slice(firstRequest).filter(({ pattern }) => pattern.startsWith("/drafts"));
      return delivered().length === 1 ? "delivered" : { requests, mirror: await other.storedWriting(WORDS) };
    }, { timeout: 20_000 }).toBe("delivered");
    await sentWithoutDraft(b, account, other, SUBJECT);
    await expect.poll(() => other.storedWriting(WORDS)).toEqual([]);
    const changes = await draftChanges(b, account);
    expect(new Set([...changes.creates, ...changes.updates, ...changes.deletes].map((row) => row.id)).size).toBe(1);
  }));

  journey(RECOVERY[9]!, async (b) => {
    b.faults.push((method, path) => method === "POST" && path === "/drafts" ? "hold" : null);
    const { account, person } = await startLetter(b);
    await person.later(3_000);
    await person.until(async () => b.held().includes("POST /drafts"), "the first draft save waiting for its answer");
    await addressLetter(person);
    expect((await person.spoken("compose-subject")).editable).toBe(true);
    await person.act("press", "compose-send");
    await person.gone("compose-subject");
    await person.see("reader-subject", { named: SUBJECT });
    expect((await person.spoken("compose-outgoing")).editable).toBe(false);
    await person.act("keyIn", "compose-outgoing", { value: "x" });
    expect(await person.text("compose-outgoing")).toBe(WORDS);
    expect(await draftStates(b, account, SUBJECT)).toEqual([]);
    b.release();
    await sentWithoutDraft(b, account, person, SUBJECT);
  });

  journey(RECOVERY[10]!, async (b) => {
    const { person } = await startLetter(b);
    const other = await person.tab();
    await person.closeTab();
    await other.arrive("compose");
    expect(await other.holds("compose-subject")).toBe("");
    await other.arrive("drafts");
    await expect.poll(() => inDrafts(other), { timeout: 20_000 }).toEqual([draftNamed(other)]);
    await other.act("press", "conversation", { named: draftNamed(other) });
    await other.here("compose");
    await expect.poll(() => other.holds("compose-subject")).toBe(SUBJECT);
    await expect.poll(() => other.text("compose-body")).toBe(WORDS);
  });

  journey(GUARDS[0]!, async (b) => {
    const { person } = await signedIn(b);
    await person.arrive("compose");
    expect((await person.spoken("compose-send")).disabled).toBe(true);
    await person.act("type", "compose-to", { value: "ben@lichtgrat.example" });
    await person.act("type", "compose-subject", { value: "Friday" });
    await person.act("write", "compose-body", { value: "See you at the kiln." });
    await person.until(async () => !(await person.spoken("compose-send")).disabled, "Send to be offered");
  });
  journey(GUARDS[1]!, async (b) => {
    const person = await b.person({ clock: "driven" });
    await person.arrive("compose");
    await person.act("type", "compose-to", { value: "ben@lichtgrat.example" });
    await person.act("type", "compose-subject", { value: "Friday" });
    await person.act("write", "compose-body", { value: "See you at the kiln." });
    await person.act("press", "compose-send");
    await person.see("reader-subject", { named: "Friday" });
    expect(await person.text("compose-outgoing")).toBe("See you at the kiln.");
    await finishUndoWindow(person);
    const [sent] = say("write.status.sentAt", { time: "{time}" }, person.lang).split("{time}");
    await person.until(() => person.shows(sent!), "the letter to say it was sent");
  });
  journey(GUARDS[2]!, async (b) => {
    const person = await b.person({ clock: "driven" });
    await person.arrive("compose");
    await person.act("type", "compose-to", { value: "ben@lichtgrat.example" });
    await person.act("type", "compose-subject", { value: "Friday" });
    await person.act("press", "compose-bold");
    await person.act("write", "compose-body", { value: "Loud words." });
    await person.act("keyIn", "compose-body", { value: "ControlOrMeta+A" });
    await person.act("keyIn", "compose-body", { value: "Delete" });
    await person.act("write", "compose-body", { value: "Plain words." });
    await person.act("press", "compose-send");
    await person.see("reader-subject", { named: "Friday" });
    expect(await person.text("compose-outgoing")).toBe("Plain words.");
    await finishUndoWindow(person);
    const [sent] = say("write.status.sentAt", { time: "{time}" }, person.lang).split("{time}");
    await person.until(() => person.shows(sent!), "the letter to say it was sent");
  });

  [...OFFLINE, ...WHILE_LOADING].forEach((guard, index) => journey(guard, async (b) => {
    const reply = index % 2 === 1;
    const whileLoading = index >= OFFLINE.length;
    const account = await b.account();
    const [letter] = await account.planter.plant({ conversations: [{
      from: PEOPLE.ben, subject: "Kiln schedule", text: "The next firing is on Friday.", pile: "ohbox",
    }] });
    const named = `${letter!.from}: ${letter!.subject}`;
    const person = await b.person({ account, clock: "driven" });
    if (whileLoading) await person.holdSettingsScript();
    await person.arrive("ohbox");
    await person.see("conversation", { named });
    if (reply) {
      await person.act("press", "conversation", { named });
      await person.see("reply");
    }
    // The list arrives first; two seconds later the app fetches what a letter is written with.
    await person.later(2_000);
    if (whileLoading) {
      await person.goOfflineWhileOpeningSettings();
      await person.here("ohbox", 5_000);
    } else await person.goOffline();
    if (reply) await person.act("press", "reply");
    else await person.act("keyIn", "conversation", { named, value: "c" });
    const body = reply ? "reply-body" : "compose-body";
    const text = "These words were written offline.";
    await person.see(body, {}, 5_000);
    await person.act("write", body, { value: text });
    await person.later(30_000);
    expect(await person.text(body)).toBe(text);
  }));
});
