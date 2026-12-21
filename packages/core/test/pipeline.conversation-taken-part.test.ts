import { describe, expect, it } from "vitest";
import { commitChange, planChange, UNMETERED_STORAGE_CAP, type PlanDeps } from "../src/pipeline.js";
import type { Change } from "../src/ports.js";
import type { Rule } from "../src/rules.js";
import { FakeRepo, FakeRouting } from "./fakes.js";

/**
 * A CONVERSATION THE PERSON TOOK PART IN IS NEVER SCREENED (owner, 21 Dec 2026: "he's already in my
 * ohbox and I have a running thread. solve this at the core"). Somebody wrote four times and the person
 * answered three times, all before the consent point moved (the Sent review answered again); no rule and
 * no contact stood, and their next reply in that same conversation waited in the Screener. A letter the
 * person wrote counts whenever it was written; a reply that names only its author's own earlier letter is
 * asked about the conversation it joins, with its provider's pass. Every refusal stands. Every name and
 * address here is invented.
 */

const ME = "pia.moser@own.invalid";
const MARA = "mara.lindqvist@orchard.invalid";
const STRANGER = "someone@elsewhere.invalid";
const PROVIDER: ReadonlySet<string> = new Set(["mx.own.invalid"]);
const day = (month: number, date: number): Date => new Date(Date.UTC(2026, month, date, 9));
/** Where the consent point stands since the Sent review was answered again. */
const CUT = day(11, 20);
const TODAY = day(11, 21);

type Auth = "pass" | "fail" | "none";

function eml(o: {
  from: string; to: string; messageId: string; inReplyTo?: string; references?: readonly string[]; auth?: Auth;
}): Buffer {
  const domain = o.from.slice(o.from.indexOf("@") + 1);
  const auth = o.auth ?? "none";
  return Buffer.from([
    ...(auth === "none" ? [] : [
      `Authentication-Results: mx.own.invalid; dkim=${auth} header.d=${domain}; dmarc=${auth} header.from=${domain}`,
    ]),
    `Message-ID: <${o.messageId}>`,
    `From: ${o.from}`,
    `To: ${o.to}`,
    "Subject: Re: the orchard lease",
    ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}>`] : []),
    ...(o.references && o.references.length > 0 ? [`References: ${o.references.map((r) => `<${r}>`).join(" ")}`] : []),
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Thanks, the second page reads well now.",
  ].join("\r\n"));
}

let uid = 10;
const sent = (raw: Buffer, at: Date): Change =>
  ({ type: "create", locator: { folder: "Sent", ref: `1:${uid++}` }, raw, seen: true, ownAuthored: true, internalDate: at });
const inbox = (raw: Buffer, at: Date): Change =>
  ({ type: "create", locator: { folder: "INBOX", ref: `2:${uid++}` }, raw, seen: false, internalDate: at });
/** A letter that reached the Ohbox by an older path and taught nothing: kept where it arrived. */
const kept = (raw: Buffer, at: Date): Change => ({ ...inbox(raw, at), passive: true });

function world() {
  const repo = new FakeRepo();
  repo.own = new Set([ME]);
  // The reply arm's post-consent reading: everything the person wrote below lies before it.
  repo.correspondenceSince = CUT;
  return { repo, routing: new FakeRouting() };
}

async function ingest(w: ReturnType<typeof world>, change: Change, extra: Partial<PlanDeps> = {}) {
  const plan = await planChange(change, {
    repo: w.repo, accountId: "acct-1", mailboxId: "mb-1", readerMode: false, routing: w.routing,
    trustedAuthservIds: PROVIDER, screeningCutoff: CUT, correspondenceSince: CUT, ...extra,
  });
  await commitChange(plan, {
    repo: w.repo, routing: w.routing, accountId: "acct-1", mailboxId: "mb-1", storageCap: UNMETERED_STORAGE_CAP,
  });
  return plan;
}

/** The running conversation: four letters from Mara, three answers from the person, before the consent point. */
async function runningConversation(w: ReturnType<typeof world>): Promise<string[]> {
  const chain: string[] = [];
  const theirs = ["m1@orchard.invalid", "m2@orchard.invalid", "m3@orchard.invalid", "m4@orchard.invalid"];
  const mine = ["s1@own.invalid", "s2@own.invalid", "s3@own.invalid"];
  const dates = [day(10, 16), day(10, 17), day(10, 24), day(10, 25), day(11, 2), day(11, 3), day(11, 10)];
  for (let i = 0; i < 7; i++) {
    const ours = i % 2 === 1;
    const id = ours ? mine[(i - 1) / 2]! : theirs[i / 2]!;
    const raw = eml({
      from: ours ? ME : MARA, to: ours ? MARA : ME, messageId: id, auth: ours ? "none" : "pass",
      ...(chain.length > 0 ? { inReplyTo: chain.at(-1)!, references: [...chain] } : {}),
    });
    await ingest(w, ours ? sent(raw, dates[i]!) : kept(raw, dates[i]!));
    chain.push(id);
  }
  return chain;
}

describe("a reply in a conversation the person took part in", () => {
  it("the report: Mara's next reply in the running conversation reaches the Ohbox, and she is known from then on", async () => {
    const w = world();
    const chain = await runningConversation(w);
    expect(w.repo.senders.has(MARA), "premise: no contact stood").toBe(false);
    expect(w.repo.rules, "premise: no rule stood").toEqual([]);

    const plan = await ingest(w, inbox(eml({
      from: MARA, to: ME, messageId: "m5@orchard.invalid", inReplyTo: chain.at(-1)!, references: chain, auth: "pass",
    }), TODAY));
    expect(plan.new!.desired, "never screened").toBe("INBOX");
    expect(plan.new!.correspondentAdmission).toMatchObject({ via: "replied", named: true });
    expect(w.repo.senders.has(MARA), "a lasting decision: the person wrote to her").toBe(true);
    expect(w.repo.audits.some((a) => a.action === "screener.correspondent_admitted")).toBe(true);

    // A new conversation from her later is no first contact either.
    const fresh = await ingest(w, inbox(eml({ from: MARA, to: ME, messageId: "m6@orchard.invalid", auth: "pass" }), TODAY));
    expect(fresh.new!.desired).toBe("INBOX");
  });

  it("a reply naming only her own earlier letter is asked about its conversation: with her provider's pass it is admitted", async () => {
    const w = world();
    const chain = await runningConversation(w);
    const plan = await ingest(w, inbox(eml({
      from: MARA, to: ME, messageId: "m5@orchard.invalid", inReplyTo: chain.at(-1)!, references: [chain.at(-1)!], auth: "pass",
    }), TODAY));
    expect(plan.new!.desired).toBe("INBOX");
    expect(plan.new!.correspondentAdmission).toMatchObject({ named: true });
    expect(w.repo.senders.has(MARA)).toBe(true);
  });

  it("CONTROL: the same reply without the provider's pass waits — the conversation route needs a verified author", async () => {
    const w = world();
    const chain = await runningConversation(w);
    const plan = await ingest(w, inbox(eml({
      from: MARA, to: ME, messageId: "m5@orchard.invalid", inReplyTo: chain.at(-1)!, references: [chain.at(-1)!], auth: "none",
    }), TODAY));
    expect(plan.new!.desired).toBe("ohmail/Screener");
    expect(w.repo.senders.has(MARA)).toBe(false);
  });

  it("CONTROL: a forged From that fails its provider's check waits, though it names the person's own reply", async () => {
    const w = world();
    const chain = await runningConversation(w);
    const plan = await ingest(w, inbox(eml({
      from: MARA, to: ME, messageId: "forged@orchard.invalid", inReplyTo: "s3@own.invalid", references: chain, auth: "fail",
    }), TODAY));
    expect(plan.new!.desired).toBe("ohmail/Screener");
    expect(w.repo.senders.has(MARA)).toBe(false);
  });

  it("CONTROL: somebody the person never wrote to, replying to Mara's letter alone, waits", async () => {
    const w = world();
    const chain = await runningConversation(w);
    const plan = await ingest(w, inbox(eml({
      from: STRANGER, to: ME, messageId: "x1@elsewhere.invalid", inReplyTo: chain.at(-1)!, references: [chain.at(-1)!], auth: "pass",
    }), TODAY));
    expect(plan.new!.desired).toBe("ohmail/Screener");
    expect(plan.new!.correspondentAdmission).toBeUndefined();
    expect(w.repo.senders.has(STRANGER)).toBe(false);
  });

  it("CONTROL: an answer to an older letter of the person's from an address it does not name waits — old ids travel", async () => {
    const w = world();
    const chain = await runningConversation(w);
    const plan = await ingest(w, inbox(eml({
      from: STRANGER, to: ME, messageId: "x2@elsewhere.invalid", inReplyTo: "s3@own.invalid", references: chain, auth: "pass",
    }), TODAY));
    expect(plan.new!.desired).toBe("ohmail/Screener");
    expect(plan.new!.correspondentAdmission).toBeUndefined();
    expect(w.repo.senders.has(STRANGER)).toBe(false);
  });

  it("CONTROL: a forged letter from the person's own address, its pass lent by shared SPF, is no writing of theirs", async () => {
    const w = world();
    // The forgery: From the person, Cc the stranger, verified — but never in any Sent folder.
    await ingest(w, inbox(eml({
      from: ME, to: ME, messageId: "f1@own.invalid", auth: "pass",
    }), day(11, 18)));
    w.repo.rows.forEach((r) => {
      if (r.stored.messageIdHeader === "f1@own.invalid") r.input.cc = [{ name: null, address: STRANGER }];
    });
    const plan = await ingest(w, inbox(eml({
      from: STRANGER, to: ME, messageId: "x3@elsewhere.invalid", inReplyTo: "f1@own.invalid", references: ["f1@own.invalid"], auth: "pass",
    }), TODAY));
    expect(plan.new!.desired).toBe("ohmail/Screener");
    expect(w.repo.senders.has(STRANGER), "nothing taught").toBe(false);
  });

  it("CONTROL: a reply-looking letter naming nothing the person wrote or holds waits", async () => {
    const w = world();
    await runningConversation(w);
    const plan = await ingest(w, inbox(eml({
      from: MARA, to: ME, messageId: "m9@orchard.invalid", inReplyTo: "unknown@orchard.invalid", auth: "pass",
    }), TODAY));
    expect(plan.new!.desired).toBe("ohmail/Screener");
  });

  it("CONTROL: the person's own rule still decides — a screened-out correspondent stays screened out", async () => {
    const w = world();
    const chain = await runningConversation(w);
    const rule: Rule = {
      id: "r-1", kind: "sender", match: MARA, destination: "ohmail/Quarantine", effect: "deny",
      priority: 5, provenance: "manual", enabled: true, subjectContains: null, bodyContains: null,
    };
    w.repo.rules = [rule];
    const plan = await ingest(w, inbox(eml({
      from: MARA, to: ME, messageId: "m5@orchard.invalid", inReplyTo: chain.at(-1)!, references: chain, auth: "pass",
    }), TODAY));
    expect(plan.new!.desired).toBe("ohmail/Quarantine");
    expect(w.repo.senders.has(MARA)).toBe(false);
  });
});
