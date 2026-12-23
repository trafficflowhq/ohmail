import type { EngineMessage, RuleEntity as RuleDTO } from "@ohmail/wire";
import { contactScreening, screenContact } from "@ohmail/app-logic/press";
import { consentIndex, decidedDestination, rulesList } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { verbWorld, type VerbWorld } from "./verb-parity/world.js";

/**
 * "EVERYONE AT A DOMAIN" WITH "MOVE MAIL ALREADY HERE", from the sender's card to the worker's own pass. The sender
 * already had a decision, and an address outranks its domain, so the new rule filed nothing: the card counted seven
 * letters, moved none, and promised the next one a place it did not go to.
 */
const HOST = "mail.bigexchange.example";
const ADDRESS = `do-not-reply@${HOST}`;

async function letters(w: VerbWorld, from: string, count: number, folder: string): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++)
    ids.push(await w.seedMail({ fromAddress: from, folder, subject: `Notice ${i}` }));
  return ids;
}

/** The card as a shell opens it on a letter, its press, and the pass that files the mail already here. */
function cardOn(w: VerbWorld, seedId: string) {
  const said: Array<[string, unknown]> = [];
  const waiting: Array<() => void> = [];
  const input = {
    engine: w.engine,
    press: {
      fileAndRefresh: <T>(sent: Promise<T>) => sent,
      routing: { planOver: { current: null } },
      pressWatch: { watch: (watch: { done(state: "done"): void }) => waiting.push(() => watch.done("done")) },
    } as never,
    consent: {
      known: true,
      standalone: false,
      dormancyDays: 90,
      screeningBaselineAt: null,
      screeningScope: "all_time" as const,
      foldersEnabled: false,
    },
    demo: false,
    ownAddresses: [w.ownAddress],
    seedId,
    address: ADDRESS,
  };
  return {
    said,
    counts: () => contactScreening(input)!.sender.scopes.domain.places,
    lines: () => {
      const { lines, inside } = contactScreening(input)!.rulesFor("domain");
      return [
        ...lines.map((line) => [line.rules[0]!.destination, line.count]),
        ...(inside?.places ?? []).map((p) => [p.place, p.count]),
      ];
    },
    async press() {
      const before = said.length;
      screenContact({
        ...input,
        dest: "screened",
        scope: "domain",
        makeRule: true,
        applyRetro: true,
        name: "Bigexchange",
        place: "Screened out",
        t: ((key: string, values?: { count?: number }) => {
          said.push([key, values?.count]);
          return key;
        }) as never,
        toast: (() => {}) as never,
      });
      await expect.poll(() => said.length, { timeout: 5000 }).toBeGreaterThan(before);
      await w.pass.ruleRetro();
      await w.engine.syncOnce();
      for (const done of waiting.splice(0)) done();
    },
  };
}

const places = (w: VerbWorld, ids: readonly string[]) =>
  ids.map((id) => w.store.get<EngineMessage>("message", id)!.folder);

describe("everyone at a domain, with the mail already here", () => {
  it.each(["a rule for the address", "a decision in the Screener"])(
    "moves every letter the card counted over %s",
    async (prior) => {
      const w = await verbWorld();
      let ids: string[];
      if (prior === "a rule for the address") {
        await w.engine.mutate({
          kind: "rule_create",
          ruleKind: "sender",
          match: ADDRESS,
          destination: "ohmail/News",
        });
        ids = await letters(w, ADDRESS, 7, "ohmail/News");
      } else {
        ids = [];
        for (let i = 0; i < 7; i++)
          ids.push(await w.seedHeld({ fromAddress: ADDRESS, subject: `Notice ${i}` }));
        const decided = await w.engine.mutate({
          kind: "screener_decide",
          senderId: ids[0]!,
          decision: "yes",
          scope: "sender",
          dest: "reads",
          applyRetro: true,
        });
        expect(decided.status).toBe("confirmed");
        await w.engine.syncOnce();
      }
      const card = cardOn(w, ids[0]!);
      expect(card.counts()).toEqual([{ place: "reads", count: 7 }]);

      await card.press();

      expect(places(w, ids)).toEqual(ids.map(() => "ohmail/Screened"));
      expect(card.said.at(-1), "the number that came").toEqual(["screening.toastRuled", 7]);
      expect(card.lines(), "never 0 messages beside letters that lie there").toEqual([
        ["ohmail/Screened", 7],
      ]);
      const rules = consentIndex(rulesList(w.store as never));
      expect(decidedDestination(rules, ADDRESS), "the next letter").toBe("ohmail/Screened");
      expect(decidedDestination(rules, `somebody-new@${HOST}`)).toBe("ohmail/Screened");
    },
  );

  it("leaves another sender's own rule alone, and says how many stayed instead of promising their mail", async () => {
    const w = await verbWorld();
    const other = `billing@${HOST}`;
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: other,
      destination: "ohmail/Receipts",
    });
    const mine = await letters(w, ADDRESS, 3, "ohmail/News");
    const theirs = await letters(w, other, 2, "ohmail/Receipts");
    const card = cardOn(w, mine[0]!);

    await card.press();

    expect(places(w, [...mine, ...theirs])).toEqual([
      ...mine.map(() => "ohmail/Screened"),
      ...theirs.map(() => "ohmail/Receipts"),
    ]);
    expect(card.said.at(-1)).toEqual(["screening.verdictKeptMany", 3]);
    expect(card.lines()).toEqual([
      ["ohmail/Screened", 3],
      ["ohmail/Receipts", 2],
    ]);
    expect(w.store.list<RuleDTO>("rule").find((rule) => rule.match === other)?.destination).toBe(
      "ohmail/Receipts",
    );
  });
});
