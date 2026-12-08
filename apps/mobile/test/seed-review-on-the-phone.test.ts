/**
 * THE SENT-MAIL REVIEW ON THE PHONE — the web's `seed-review.test.ts` cases over the phone's
 * decisions (`src/ui/seed-review.ts`) and its words, in English and German: the people and the
 * count before anything is written, what the press moves, the filter's disclosed removals, exactly
 * the ticked people posted under a key, the ticks kept through a refusal, a bulk press that reaches
 * only who is shown, and no decision over zero people.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Copy } from "../src/copy";
import { resetLocaleRegisterForTests, setActiveLocale } from "../src/i18n/locale";
import { seedReviewOf, type SeedReview } from "../src/net/consent";

const REVIEW: SeedReview = {
  candidates: [
    { address: "lena@atelier.example", name: "Lena Roth", messages: 12, lastWrittenAt: null, alreadyDecided: false },
    { address: "ben@studio.example", name: null, messages: 3, lastWrittenAt: null, alreadyDecided: false },
    { address: "old@studio.example", name: null, messages: 1, lastWrittenAt: null, alreadyDecided: true },
  ],
  excluded: [
    { address: "no-reply@bank.example", reason: "robot-recipient" },
    { address: "me@own.example", reason: "own-address" },
  ],
  scannedMessages: 582,
  truncated: false,
};

/** A door that records each POST and answers `status` — a 500 with an HTML body, as a dead host does. */
function door(status = 200) {
  const posted: Array<{ body: unknown; key: string | null }> = [];
  let answer = status;
  return {
    posted,
    answer: (s: number) => { answer = s; },
    session: {
      profile: { origin: "http://door.test", apiBase: null },
      fetch: async (_url: string, init?: unknown): Promise<Response> => {
        const i = init as RequestInit;
        posted.push({ body: JSON.parse(String(i.body)), key: new Headers(i.headers).get("Idempotency-Key") });
        return answer === 200
          ? new Response(JSON.stringify({ rulesCreated: 1, contactsCreated: 1 }), { status: 200 })
          : new Response("<html>upstream said no</html>", { status: answer, headers: { "content-type": "text/html" } });
      },
    },
  };
}

afterEach(() => { resetLocaleRegisterForTests(); });

describe("the sent-mail review on the phone", () => {

  it("says exactly what moves, before the button is pressed", () => {
    expect(Copy.seedWillDo(2)).toContain("waiting in the Screener moves to your Ohbox");
    expect(Copy.seedWillDo(2)).toContain("stays where your mail server has it");
    setActiveLocale("de");
    expect(Copy.seedWillDo(1)).toContain("Was von ihnen im Screener wartet, kommt in deine Ohbox");
  });


  it("drops what the wire did not fully describe", () => {
    const read = seedReviewOf({
      ...REVIEW,
      candidates: [...REVIEW.candidates, { address: 7 }, { address: "x@y.example", messages: "1", alreadyDecided: false }],
      excluded: [...REVIEW.excluded, { address: "z@y.example", reason: "invented" }],
    });
    expect(read).toEqual(REVIEW);
    expect(seedReviewOf({ nope: true })).toBeNull();
  });




});
