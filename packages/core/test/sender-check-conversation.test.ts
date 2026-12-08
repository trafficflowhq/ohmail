import { describe, expect, it } from "vitest";
import { CAP_CONFIDENCE, capSuggestion, senderCheckAll, senderFacts } from "../src/sender-check.js";

/**
 * A REPLY THE GATE WOULD ADMIT IS NO CAMPAIGN (owner, 7 Dec 2026). Three people replied to "Cosmiq
 * Universe" from two domains; the check read the same subject from two unrelated senders and capped all
 * three at Spam 90%. A letter replying into a conversation the person accepted, as the gate's thread arm
 * would admit it (the caller's per-letter evidence), neither counts towards a campaign nor is counted as
 * one, and its advice is admitted as a correspondent's is. Shared references alone are the senders' own
 * words: they neither raise a campaign (one conversation counts once) nor exempt from one.
 */
const SPAM = { destination: "ohmail/Quarantine" as const, confidence: 1, rationale: "spam, clearly", spam: true };
const reply = (from: string, extra: Record<string, unknown> = {}) => ({
  fromAddress: from, subject: "Re: Cosmiq Universe", snippet: "Count me in for the next session.", ...extra,
});
const admitted = { acceptedConversation: { via: "screened_in" as const } };

describe("the campaign check over a conversation", () => {
  it("replies the gate would admit are no campaign, nor counted towards one", () => {
    const signals = senderCheckAll([
      reply("diana@achermann.example", admitted),
      reply("martina@franck.example", admitted),
      reply("kai@elsewhere.example"),
    ]);
    expect(signals.map((s) => s.campaign)).toEqual([undefined, undefined, undefined]);
  });

  it("shared references alone raise no campaign: one conversation counts once", () => {
    const signals = senderCheckAll([
      reply("a@one.example", { conversation: "thread-1" }),
      reply("b@two.example", { conversation: "thread-1" }),
      reply("c@three.example", { conversation: "thread-1" }),
    ]);
    expect(signals.map((s) => s.campaign)).toEqual([undefined, undefined, undefined]);
  });

  it("CONTROL: shared references exempt nothing beside strangers writing on their own", () => {
    const signals = senderCheckAll([
      reply("a@one.example", { conversation: "thread-1" }),
      reply("b@two.example", { conversation: "thread-1" }),
      reply("d@four.example"),
    ]);
    for (const s of signals) {
      expect(s.campaign).toEqual({ count: 2 });
      expect(s.reasonCode).toBe("campaign");
    }
    expect(capSuggestion({ ...SPAM, destination: "INBOX", spam: false }, signals[0]!).destination).toBe("ohmail/Quarantine");
  });

  it("CONTROL: strangers writing on their own are still a campaign", () => {
    const signals = senderCheckAll([reply("a@one.example"), reply("b@two.example"), reply("c@three.example")]);
    for (const s of signals) expect(s.campaign).toEqual({ count: 3 });
  });

  it("a reply the gate would admit is admitted over a spam verdict, as a correspondent is", () => {
    const [s] = senderCheckAll([reply("diana@achermann.example", admitted)]);
    expect(s!.reasonCode).toBe("conversation");
    expect(capSuggestion(SPAM, s!)).toEqual({
      destination: "INBOX", confidence: CAP_CONFIDENCE, rationale: "", spam: false, reasonCode: "conversation",
    });
  });

  it("CONTROL: a failed authentication outranks the conversation", () => {
    const [s] = senderCheckAll([reply("diana@achermann.example", { authVerdict: "fail", ...admitted })]);
    expect(capSuggestion(SPAM, s!).destination).toBe("ohmail/Quarantine");
  });

  it("the model is told the conversation as a fact, kept or accepted", () => {
    const [accepted] = senderCheckAll([reply("diana@achermann.example", { acceptedConversation: { via: "wrote" } })]);
    expect(senderFacts(accepted!)).toContain("replies to a conversation this account accepted into its Ohbox");
    expect(senderFacts(accepted!)).toContain("the sender takes part in that conversation");
    const [kept] = senderCheckAll([reply("diana@achermann.example", { acceptedConversation: { via: "kept" } })]);
    expect(senderFacts(kept!)).toContain("replies to a conversation this account kept in its Ohbox");
  });
});
