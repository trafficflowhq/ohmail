import { describe, expect, it } from "vitest";
import {
  screenerLearningContext,
  type ScreenerLearningState,
} from "../src/screener-learning.js";
import { screenerIdentityKey } from "../src/screener-learning-state.js";

const base: ScreenerLearningState = {
  enabled: true,
  notice: false,
  text: "Invoices go to Receipts.",
  lessons: [],
  updatedAt: null,
  revision: 1,
  rewrittenRevision: 1,
};

const lesson = (sender: string, chosen = "ohmail/Receipts") => ({
  id: sender,
  decisionId: sender,
  messageRef: sender,
  at: Date.now(),
  kind: "independent" as const,
  suggested: null,
  previous: null,
  chosen,
  topic: "invoice",
  senderKey: screenerIdentityKey(sender),
  domainKey: screenerIdentityKey(sender.split("@")[1]!),
  authVerdict: "pass",
  senderName: "Billing",
});

describe("Screener learning depth", () => {
  it("does not carry one sender's invoice choice to another authenticated sender", () => {
    const state = { ...base, lessons: [lesson("spam@bad.example", "ohmail/Quarantine")] };
    expect(screenerLearningContext(state, {
      fromAddress: "billing@real.example",
      authVerdict: "pass",
      topic: "invoice",
    })).toEqual({});
  });

  it("requires three consistent senders before generalizing within a domain", () => {
    const state = {
      ...base,
      lessons: [
        lesson("a@billing.example"),
        lesson("b@billing.example"),
        lesson("c@billing.example"),
      ],
    };
    expect(screenerLearningContext(state, {
      fromAddress: "new@billing.example",
      authVerdict: "pass",
      topic: "invoice",
    })).toEqual({ learnedWords: "For similar invoice mail, the person chose ohmail/Receipts." });
  });

  it("requires agreement on the destination among different senders and takes only the exact sender's lesson", () => {
    const senders = ["one", "two", "three"].map(name => name + "@shop.example");
    const state = { ...base, text: "All invoices go to Spam.", lessons: senders.map((sender, i) =>
      lesson(sender, i === 0 ? "ohmail/Receipts" : "ohmail/Quarantine")) };
    const letter = { fromAddress: "four@shop.example", authVerdict: "pass", topic: "invoice" };
    expect(screenerLearningContext(state, letter)).toEqual({});
    const exact = screenerLearningContext(state, { ...letter, fromAddress: senders[0]! });
    expect(exact.learnedWords).toContain("Receipts");
    expect(exact.learnedWords).not.toMatch(/spam|quarantine/i);
  });

  it("does not use a legacy bare category lesson", () => {
    const state = { ...base, lessons: [{ ...lesson("legacy@example.test"), senderKey: undefined, domainKey: undefined }] };
    expect(screenerLearningContext(state, {
      fromAddress: "new@example.test",
      authVerdict: "pass",
      topic: "invoice",
    })).toEqual({});
  });
});
