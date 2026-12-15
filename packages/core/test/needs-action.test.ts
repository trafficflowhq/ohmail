import { describe, expect, it, vi } from "vitest";
import {
  askNeedsAction, coerceNeedsAction, isNeedsActionExcluded, needsActionSenderKey, needsActionExclusionOf, needsActionKeysOf, needsActionFits, needsActionGate,
  needsActionLiftStands, needsActionMatter, needsActionPayload, type NeedsActionFacts,
} from "../src/needs-action.js";
import type { ClassifierPort } from "../src/classifier-port.js";

/**
 * NEEDS ACTION — the free gate in front of the model, the one question, and what an answer may say.
 * The model itself is a double here; what is held is that only a real sender's letter is ever sent,
 * that the question is the narrow one (marketing urgency named as a no), and that anything but a
 * clear yes with a reason lifts nothing.
 */

const letter = (over: Partial<NeedsActionFacts> = {}): NeedsActionFacts => ({
  fromAddress: "billing@mail.paperbird.example",
  authVerdict: "pass",
  senderCheck: "none",
  unconfirmedHold: false,
  noAi: false,
  folder: "ohmail/Receipts",
  placedByPerson: false,
  own: false,
  ...over,
});

const none = new Set<string>();

describe("the free gate", () => {
  it("asks about an authenticated letter in News, Receipts and Screened out", () => {
    for (const folder of ["ohmail/News", "ohmail/Receipts", "ohmail/Screened"]) {
      expect(needsActionGate(letter({ folder }), none), folder).toBeNull();
    }
  });

  it("never asks about a letter in Spam, whatever its sender's history", () => {
    expect(needsActionGate(letter({ folder: "ohmail/Quarantine" }), none)).toBe("not_outside");
  });

  it("never asks about a letter whose sender did not pass authentication", () => {
    for (const authVerdict of ["fail", "unauthenticated", "unavailable", null]) {
      expect(needsActionGate(letter({ authVerdict }), none), String(authVerdict)).toBe("not_authenticated");
    }
  });

  it("never asks about a letter the identity check flagged, or held for confirmation", () => {
    expect(needsActionGate(letter({ senderCheck: "impersonation" }), none)).toBe("impersonation");
    expect(needsActionGate(letter({ unconfirmedHold: true }), none)).toBe("impersonation");
  });

  it("leaves the Screener, the Ohbox, a person's own placement, own mail and protected mail alone", () => {
    expect(needsActionGate(letter({ folder: "ohmail/Screener" }), none)).toBe("waiting");
    expect(needsActionGate(letter({ folder: "INBOX" }), none)).toBe("not_outside");
    expect(needsActionGate(letter({ placedByPerson: true }), none)).toBe("placed");
    expect(needsActionGate(letter({ own: true }), none)).toBe("own");
    expect(needsActionGate(letter({ noAi: true }), none)).toBe("no_ai");
  });

  it("skips an excluded domain, whatever host of it wrote, and an excluded address", () => {
    expect(needsActionGate(letter(), new Set(["paperbird.example"]))).toBe("excluded");
    expect(needsActionGate(letter(), new Set(["billing@mail.paperbird.example"]))).toBe("excluded");
    expect(needsActionGate(letter(), new Set(["other.example", "news@mail.paperbird.example"]))).toBeNull();
  });
});

describe("repeat keys and Action exclusions", () => {
  it("normalizes tags for repeats and excludes the exact address for Not action", () => {
    expect(needsActionSenderKey("Billing@Mail.Paperbird.example")).toBe("billing@mail.paperbird.example");
    expect(needsActionSenderKey("billing+7f3a@mail.paperbird.example")).toBe("billing@mail.paperbird.example");
    expect(needsActionSenderKey("no host")).toBe("");
    const learned = new Set([needsActionExclusionOf("feed-errors@paperbird.example")!]);
    expect(needsActionGate(letter({ fromAddress: "feed-errors@paperbird.example" }), learned)).toBe("excluded");
    expect(needsActionGate(letter({ fromAddress: "billing@paperbird.example" }), learned)).toBeNull();
    const tagged = letter({ fromAddress: "feed-errors+day12@paperbird.example" });
    expect(needsActionGate(tagged, learned)).toBeNull();
    expect(needsActionGate(tagged, new Set([needsActionExclusionOf(tagged.fromAddress)!]))).toBe("excluded");
    // A typed host still covers every address under it.
    expect(needsActionGate(letter({ fromAddress: "billing@paperbird.example" }), new Set(["paperbird.example"]))).toBe("excluded");
  });

  it("never merges different owners under a public suffix the short list does not know", () => {
    const learned = new Set([needsActionSenderKey("info@service-public.gouv.fr")]);
    expect(needsActionGate(letter({ fromAddress: "tax@impots.gouv.fr" }), learned)).toBeNull();
    expect(needsActionGate(letter({ fromAddress: "info@service-public.gouv.fr" }), learned)).toBe("excluded");
  });

  it("spells an international host one way on both sides, so a learned one can be removed and picked", () => {
    const learned = needsActionSenderKey("info@b\u00fccher.example");
    expect(learned).toBe("info@xn--bcher-kva.example");
    expect(needsActionExclusionOf("info@b\u00fccher.example")).toBe(learned);
    expect(needsActionExclusionOf(learned)).toBe(learned);
    expect(needsActionExclusionOf("b\u00fccher.example")).toBe("xn--bcher-kva.example");
    expect(needsActionGate(letter({ fromAddress: "info@b\u00fccher.example" }), new Set([learned]))).toBe("excluded");
  });

  it("normalises what a person types into Excluded, and refuses what is neither", () => {
    expect(needsActionExclusionOf("  @Mail.Paperbird.example ")).toBe("mail.paperbird.example");
    expect(needsActionExclusionOf("www.paperbird.example")).toBe("paperbird.example");
    expect(needsActionExclusionOf("Billing@Paperbird.example")).toBe("billing@paperbird.example");
    // "www." is a host's prefix only: an address that starts with it keeps it, so the key added is the one
    // the gate reads and the one Settings removes.
    const typed = needsActionExclusionOf("www.name@Paperbird.example");
    expect(typed).toBe("www.name@paperbird.example");
    expect(isNeedsActionExcluded("www.name@paperbird.example", new Set([typed!]))).toBe(true);
    expect(needsActionExclusionOf("www.name@www.paperbird.example")).toBe("www.name@www.paperbird.example");
    // What a removal clears: the typed key, and for a host that starts with www. the stored spelling too (a
    // learned row holds the sender's full host).
    expect(needsActionKeysOf("www.Paperbird.example")).toEqual(["www.paperbird.example", "paperbird.example"]);
    expect(needsActionKeysOf("paperbird.example")).toEqual(["paperbird.example"]);
    expect(needsActionKeysOf("www.name@paperbird.example")).toEqual(["www.name@paperbird.example"]);
    expect(needsActionKeysOf("two words")).toEqual([]);
    for (const bad of ["", "paperbird", "two words.example", "a@b@c.example", "@", "paperbird.example:25", "a/b.example"]) {
      expect(needsActionExclusionOf(bad), bad).toBeNull();
    }
  });
});

describe("one matter", () => {
  it("is the sender and the subject as written: only case, spacing and a reply prefix are not a new matter", () => {
    const quota = needsActionMatter("alerts@api.paperbird.example", "Paperbird quota depleted");
    expect(needsActionMatter("Alerts+x9@API.paperbird.example", "Re: paperbird  QUOTA depleted")).toBe(quota);
    expect(needsActionMatter("alerts@api.paperbird.example", "AW: Fwd: Paperbird quota\tdepleted ")).toBe(quota);
    // Another number is another matter: two invoices, two incidents, two devices.
    const invoice = needsActionMatter("billing@paperbird.example", "Overdue invoice 14829");
    expect(needsActionMatter("billing@paperbird.example", "Overdue invoice 53202")).not.toBe(invoice);
    expect(needsActionMatter("security@paperbird.example", "Security alert for device 123"))
      .not.toBe(needsActionMatter("security@paperbird.example", "Security alert for device 987"));
    // Word order and wording are the matter too.
    expect(needsActionMatter("alerts@status.paperbird.example", "1 alert firing"))
      .not.toBe(needsActionMatter("alerts@status.paperbird.example", "2 alerts firing"));
    // Another sender is not a repeat.
    expect(needsActionMatter("billing@other.example", "Overdue invoice 14829")).not.toBe(invoice);
    // A subject with nothing in it says nothing about the matter.
    expect(needsActionMatter("billing@paperbird.example", "  Re:  ")).toBe("");
    expect(needsActionMatter("no host", "Your card on file expires")).toBe("");
  });
});

describe("where a lift stands", () => {
  it("only while the letter stays where it was lifted from", () => {
    expect(needsActionLiftStands("ohmail/News", "ohmail/News")).toBe(true);
    expect(needsActionLiftStands("ohmail/News", "ohmail/Reads")).toBe(true);
    for (const moved of ["Trash", "Junk", "Archive", "INBOX", "ohmail/Quarantine", "Projects/Paperbird"]) {
      expect(needsActionLiftStands("ohmail/News", moved), moved).toBe(false);
    }
    // A copy that never knew its place: only in the places the check reads.
    expect(needsActionLiftStands(null, "ohmail/Receipts")).toBe(true);
    expect(needsActionLiftStands(null, "Trash")).toBe(false);
  });
});

describe("the question's size", () => {
  it("is known before anything is spent: a stored subject too large to ask about does not fit", () => {
    const base = { fromAddress: "billing@paperbird.example", fromName: null, text: "t", headersDigest: "" };
    expect(needsActionFits({ ...base, subject: "Your card was declined" })).toBe(true);
    expect(needsActionFits({ ...base, subject: "\u4e2d".repeat(4096) })).toBe(false);
    expect(needsActionFits({ ...base, subject: '"'.repeat(4096) })).toBe(false);
  });
});

describe("evidence for Action", () => {
  const sender = "billing" + "@" + "example.invalid";
  const notice = {
    fromAddress: sender,
    fromName: "Billing",
    subject: "Payment failed",
    text: "Pay the outstanding amount by Friday or service stops.",
    headersDigest: "list-id,list-unsubscribe",
  };

  it("keeps sender checks ahead of any model judgment", () => {
    const facts = letter({ fromAddress: sender });
    expect(needsActionGate({ ...facts, authVerdict: "fail" }, none)).toBe("not_authenticated");
    expect(needsActionGate(facts, new Set([sender]))).toBe("excluded");
    expect(needsActionGate(facts, none)).toBeNull();
  });

  it("uses list labels as context and keeps the actual obligation in the question", async () => {
    const ask = vi
      .fn<NonNullable<ClassifierPort["rewriteScreener"]>>()
      .mockResolvedValue({ needsAction: true, reason: "Pay to keep service running", deadline: "" });
    const answer = await askNeedsAction(ask, notice, { beforeDispatch: async () => {} });
    expect(answer.needsAction).toBe(true);
    const { input, system } = ask.mock.calls[0]![0];
    expect(input).toMatchObject({ headersDigest: notice.headersDigest, snippet: notice.text });
    expect(system).toContain("Authentication confirms the sender");
    expect(system).toContain("list-id, list-unsubscribe");
    expect(system).toContain("never veto a personal obligation");
    expect(system).toContain("deadline or amount");
    expect(system).toContain("Do not invent");
  });

  it("contrasts required fixes with routine notices even when both sound urgent", async () => {
    const ask = vi
      .fn<NonNullable<ClassifierPort["rewriteScreener"]>>()
      .mockResolvedValue({ needsAction: false, reason: "", deadline: "" });
    await askNeedsAction(
      ask,
      { ...notice, subject: "Renew today", text: "Keep your discount." },
      {
        beforeDispatch: async () => {},
      },
    );
    const { system } = ask.mock.calls[0]![0];
    const routine = system.indexOf("Answer no for");
    expect(routine).toBeGreaterThan(0);
    expect(system.slice(0, routine)).toMatch(/^Yes: .*subscription.*declined/im);
    expect(system.slice(routine)).toMatch(/^No: .*renew.*automatically/im);
    const examples = system.split("\n").filter((line) => /^(Yes|No): /.test(line));
    expect(examples).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^No: .*sign-in.*password/),
        expect.stringMatching(/^No: .*plugin.*member/),
        expect.stringMatching(/^No: .*Renew.*Friday/),
        expect.stringMatching(/^Yes: .*subscription.*declined/i),
        expect.stringMatching(/^No: .*top-up/),
        expect.stringMatching(/^Yes: .*card.*expired/),
        expect.stringMatching(/^Yes: .*project.*overdue balance/),
        expect.stringMatching(/^Yes: .*declined/),
        expect.stringMatching(/^Yes: .*suspended.*unpaid/),
        expect.stringMatching(/^Yes: .*Friday.*stop/),
      ]),
    );
  });

  it.each([
    ["Yes", "Our debit for your annual plan failed.", /subscription.*declined/i],
    ["Yes", "The card for your active plan expires soon.", /card.*expir/i],
    ["Yes", "Your connection will be cut off for arrears.", /suspension.*non-payment/i],
    ["Yes", "Your project is offline because its billing card expired.", /card.*expired/i],
    ["Yes", "File your return tomorrow to avoid a fine.", /tax.*penalty/i],
    ["Yes", "Sign by Tuesday or lose the reservation.", /sign.*contract/i],
    ["Yes", "Duties must be paid before delivery.", /customs.*parcel/i],
    ["Yes", "Verify your identity to regain access.", /account.*locked/i],
    ["No", "Your plan renews automatically tomorrow.", /renew.*automatically/i],
    ["No", "We received your payment.", /receipt|already paid/i],
    ["No", "Ignore this reset link if you did not ask for it.", /password reset/i],
    ["No", "Last chance for a lower price.", /marketing urgency/i],
  ] as const)("sends a %s rule for %s", async (decision, text, kind) => {
    const ask = vi
      .fn<NonNullable<ClassifierPort["rewriteScreener"]>>()
      .mockResolvedValue({ needsAction: false, reason: "", deadline: "" });
    const message = { ...notice, subject: "Notice", text };
    await askNeedsAction(ask, message, { beforeDispatch: async () => {} });
    expect(ask).toHaveBeenCalledTimes(1);
    const { input, system } = ask.mock.calls[0]![0];
    expect(input).toEqual(needsActionPayload(message));
    const rules = system.split("\n").filter((line) => kind.test(line));
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) expect(rule).toMatch(new RegExp(`^${decision}: `));
  });
});

describe("the answer", () => {
  it("lifts only a clear yes with a reason, and keeps a real day as the deadline", () => {
    expect(coerceNeedsAction({ needsAction: true, reason: "Card declined, update it or the plan stops", deadline: "2026-12-20" }))
      .toEqual({ needsAction: true, reason: "Card declined, update it or the plan stops", deadline: "2026-12-20" });
    expect(coerceNeedsAction({ needsAction: true, reason: "", deadline: "" }).needsAction).toBe(false);
    expect(coerceNeedsAction({ needsAction: "yes", reason: "pay", deadline: "" }).needsAction).toBe(false);
    expect(coerceNeedsAction(null).needsAction).toBe(false);
    expect(coerceNeedsAction({ needsAction: true, reason: "Renew", deadline: "2026-02-30" }).deadline).toBeNull();
    expect(coerceNeedsAction({ needsAction: false, reason: "Nothing", deadline: "2026-12-20" }))
      .toEqual({ needsAction: false, reason: "", deadline: null });
  });

  it("asks the narrow question, names marketing urgency as a no, and sends no full body", async () => {
    const ask = vi.fn<NonNullable<ClassifierPort["rewriteScreener"]>>()
      .mockResolvedValue({ needsAction: false, reason: "", deadline: "" });
    const beforeDispatch = vi.fn(async () => {});
    const long = `Last chance to claim your discount. ${"More words here. ".repeat(200)}`;
    const answer = await askNeedsAction(ask, {
      fromAddress: "deals@shop.example", fromName: "Shop", subject: "Action required", text: long, headersDigest: "",
    }, { beforeDispatch });
    expect(answer.needsAction).toBe(false);
    expect(beforeDispatch).toHaveBeenCalledTimes(1);
    const request = ask.mock.calls[0]![0];
    expect(request.system).toContain("marketing urgency");
    expect(request.system).toContain("When unsure, answer no.");
    // The strict question: something already failed or is about to stop, and only the person can fix it.
    expect(request.system).toContain("has something of THIS");
    expect(request.system).toContain("already failed, or is it about to stop, so that only they can fix it?");
    expect(request.system).toContain("a payment was declined or failed or is past");
    expect(request.system).toContain("on a\nblocklist");
    expect(request.system).toContain("A domain transfer failed.");
    expect(request.system).toContain("running out of its disk, memory, I/O or bandwidth allowance");
    // What only asks to be looked at is a no: sign-in notices, member and key changes, renewal reminders.
    expect(request.system).toContain("\"was this you\" notice");
    expect(request.system).toContain("a member or user added, invited or joined");
    expect(request.system).toContain("A renewal or expiry reminder");
    expect(request.system).toContain("a tax form or a verification");
    expect(request.system).toContain("An alert from a monitoring tool the person set up");
    expect(request.system).toContain("not overdue, or that is paid automatically");
    expect(request.system).toContain("resets by itself");
    expect(request.system).toContain("name claims a company or authority that the sender's address does not belong to");
    // A payment service writes in the shop's name; its failed charge is still the person's.
    expect(request.system).toContain("A payment service sending in a shop's name is not such a claim.");
    expect(request.schema.required).toEqual(["needsAction", "reason", "deadline"]);
    expect(JSON.stringify(request.input).length).toBeLessThan(1200);
  });

  it("tells the model the day the letter arrived, so a relative deadline becomes a date", async () => {
    const ask = vi.fn<NonNullable<ClassifierPort["rewriteScreener"]>>()
      .mockResolvedValue({ needsAction: true, reason: "Renew the plan or it ends", deadline: "2026-12-26" });
    const arrivedAt = new Date(Date.UTC(2026, 11, 11, 9, 30));
    const answer = await askNeedsAction(ask, {
      fromAddress: "billing@paperbird.example", fromName: null, subject: "Your plan ends in 15 days", text: "Renew now.",
      headersDigest: "", arrivedAt,
    }, { beforeDispatch: async () => {} });
    expect(ask.mock.calls[0]![0].input.arrived).toBe("2026-12-11");
    expect(ask.mock.calls[0]![0].system).toContain("counting a relative date");
    expect(answer.deadline).toBe("2026-12-26");
    // No arrival known: no field, never a made-up day.
    expect(needsActionPayload({ fromAddress: "a@b.example", fromName: null, subject: "s", text: "t", headersDigest: "" }))
      .not.toHaveProperty("arrived");
  });

  it("hands the consent check to the transport so a retry re-checks before it sends again", async () => {
    let withdrawn = false;
    const sent: number[] = [];
    // A transport that fails its first attempt and retries, re-running the check before each dispatch.
    const ask = vi.fn<NonNullable<ClassifierPort["rewriteScreener"]>>(async (_request, options) => {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await options?.beforeDispatch?.();
        sent.push(attempt);
        if (attempt === 1) withdrawn = true; // switched off while the first attempt was out
      }
      return { needsAction: false, reason: "", deadline: "" };
    });
    const beforeDispatch = vi.fn(async () => { if (withdrawn) throw new Error("withdrawn"); });
    await expect(askNeedsAction(ask, {
      fromAddress: "a@b.example", fromName: null, subject: "s", text: "t", headersDigest: "",
    }, { beforeDispatch })).rejects.toThrow("withdrawn");
    expect(sent).toEqual([1]);
  });

  it("does not send when the consent check before dispatch refuses", async () => {
    const ask = vi.fn<NonNullable<ClassifierPort["rewriteScreener"]>>();
    await expect(askNeedsAction(ask, {
      fromAddress: "a@b.example", fromName: null, subject: "s", text: "t", headersDigest: "",
    }, { beforeDispatch: async () => { throw new Error("withdrawn"); } })).rejects.toThrow("withdrawn");
    expect(ask).not.toHaveBeenCalled();
  });
});
