import { expect, it } from "vitest";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";

const reports = new Set([
  "composeEarlierWent",
  "routingReplayedTo",
  "routingReplayed",
  "routingReplayExpired",
  "deleteReplayExpired",
  "deleteReplayGone",
  "deleteNoTrash",
  "deleteFailed",
  "pressQueuedForOrganizer",
  "pressQueuedForOrganizerUnknown",
  "liveAlsoUnsubscribing",
  "sentCopyMissing",
  "sentCopyWaiting",
  "sentCopyWaitingUntil",
  "liveDecidedClaims",
  "liveDecided",
  "liveDecideFailed",
  "liveSaveFailed",
  "liveRuleFailedMoved",
  "liveReleaseFailed",
  "liveReleased",
  "liveReleasedRuled",
  "liveReleasedAddress",
  "liveReleaseRuleStands",
  "livePileFailed",
]);
function phoneExamples(key: string, say: (...args: (string | number)[]) => string): string[] {
  if (key === "liveAlsoUnsubscribing") {
    return ["sends", "may", "sent", "maysent"].map((state) => say("Spam.", state));
  }
  if (key.startsWith("sentCopy")) {
    return ["", "too_big", "full", "unreachable", "refused"].map((reason) => say(reason, "Sent.", "Friday"));
  }
  return [1, 6].map((n) => {
    if (/^(routing|delete)Replay/.test(key)) return say(n, "Ohbox");
    if (key.startsWith("liveVerdict")) return say(n, "Ohbox", n, "News", "Team", "Topic");
    if (key.startsWith("liveReleased")) return say(n, "News", "Team");
    if (key === "toastRuledMoved") return say("Ohbox", n, "Ada");
    if (key === "toastMovingToTrashMany") return say(n);
    if (key === "toastReadPartial") return say(n, 9);
    return say("Ohbox", "Ada");
  });
}

function collect(deck: object) {
  const result = new Map<string, string[]>();
  for (const [key, value] of Object.entries(deck)) {
    if (reports.has(key) || /toast|^liveVerdict/i.test(key)) {
      result.set(key, typeof value === "function" ? phoneExamples(key, value) : [value]);
    }
  }
  return result;
}

it("keeps both phone translations within the toast width", () => {
  const a = collect(EN);
  const b = collect(DE);
  expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
  for (const deck of [a, b]) {
    for (const [key, words] of deck) {
      for (const word of words) {
        expect(word.trim(), key).not.toBe("");
        expect(word.length, key).toBeLessThanOrEqual(80);
        expect(word, key).not.toMatch(/\bohmail\b/i);
      }
    }
  }
});

it("explains a missing or refused copy after one delivery outcome", () => {
  expect(EN.sentCopyMissing("full", "Sent.")).toBe("Sent. No copy saved. Free up space.");
  expect(EN.sentCopyMissing("refused", "Sent.")).toBe("Sent. Copy refused. Don’t resend.");
  expect(EN.sentCopyMissing("", "Sent.")).toBe("Sent. No copy saved. Don’t resend.");
  expect(EN.sentCopyWaiting("refused", "Sent.")).toBe("Sent. Copy refused. Retrying later.");
});
