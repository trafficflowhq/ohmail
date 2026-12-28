import { describe, expect, it } from "vitest";
import { commitChange, planChange, UNMETERED_STORAGE_CAP, type PlanDeps } from "../src/pipeline.js";
import type { Change } from "../src/ports.js";
import type { Rule } from "../src/rules.js";
import { makeSignatureCheck } from "../src/adapters/dkim.js";
import { FakeRepo } from "./fakes.js";
import { fakeKeys, letter as plain, nodemailerSign, rsaKey } from "./fixtures/dkim-signed.js";

/**
 * A SENDER THE PERSON LET IN, WHOSE LETTER THE MAIL SERVER PUT INTO ITS SPAM FOLDER: their rule files
 * it, by itself. Every letter the rule does not speak for stays where the server put it.
 */
const SENDER = "support@lichtgrat.example";
const SERVER = "mx.provider.example";
const SINCE = new Date("2026-12-21T12:00:00Z");
const TODAY = new Date("2026-12-28T12:00:00Z");

function rule(over: Partial<Rule> = {}): Rule {
  return {
    id: "rule-news", kind: "sender", match: SENDER, destination: "ohmail/News", effect: "allow", priority: 0,
    provenance: "manual", enabled: true, subjectContains: null, bodyContains: null, ...over,
  };
}

let next = 0;
function junk(over: Partial<Change> = {}, letter: { from?: string; auth?: string; subject?: string; id?: string } = {}): Change {
  const from = letter.from ?? SENDER;
  const auth = letter.auth ?? "pass";
  const raw = Buffer.from([
    ...(auth === "none" ? [] : [`Authentication-Results: ${SERVER}; dmarc=${auth} header.from=${from.split("@")[1]}`]),
    `Message-ID: <${letter.id ?? `junk-allowed-${++next}`}@lichtgrat.example>`,
    `From: ${from}`, "To: owner@own.example", `Subject: ${letter.subject ?? "What is new"}`,
    "Content-Type: text/plain; charset=utf-8", "", "The winter issue is here.",
  ].join("\r\n"));
  return { type: "create", locator: { folder: "Junk", ref: `88:${++next}` }, raw, seen: false, junk: true, internalDate: TODAY, ...over };
}

function deps(repo: FakeRepo, over: Partial<PlanDeps> = {}): PlanDeps {
  return {
    repo, accountId: "acct-1", mailboxId: "mb-1", readerMode: false, trustedAuthservIds: new Set([SERVER]),
    specialFolders: { junkFolder: "Junk" }, junkLiftSince: SINCE, ...over,
  };
}

async function ingest(change: Change, repo: FakeRepo, over: Partial<PlanDeps> = {}) {
  const plan = await planChange(change, deps(repo, over));
  const done = await commitChange(plan, { storageCap: UNMETERED_STORAGE_CAP, repo, accountId: "acct-1", mailboxId: "mb-1" });
  return { ...done, state: await repo.getFolderState(done.messageId) };
}

function repoWith(...rules: Rule[]): FakeRepo {
  const repo = new FakeRepo();
  repo.rules.push(...rules);
  return repo;
}
const STAYS = { desiredFolder: "ohmail/Quarantine", observedFolder: "Junk", lastSetBy: "external", satisfiedBy: "Junk" };

describe("a letter in the server's spam folder from a sender the person let in", () => {
  it("is filed where the person's rule says, as a move of ours", async () => {
    const repo = repoWith(rule());
    const got = await ingest(junk(), repo);
    expect(got.action).toEqual({ type: "move", to: "ohmail/News" });
    expect(got.state).toMatchObject({ desiredFolder: "ohmail/News", observedFolder: "Junk", lastSetBy: "us" });
    expect(repo.changes.filter((c) => c.op === "move").map((c) => c.meta)).toEqual([{ from: "Junk", to: "ohmail/News" }]);
  });

  it.each<[string, Partial<Rule>, string]>([
    ["the whole domain", { kind: "domain", match: "lichtgrat.example" }, "ohmail/News"],
    ["the Ohbox", { destination: "INBOX" }, "INBOX"],
    ["Receipts", { destination: "ohmail/Receipts" }, "ohmail/Receipts"],
    ["a folder of the person's own", { destination: "Projects/Light" as Rule["destination"] }, "Projects/Light"],
    ["a subject that matches", { subjectContains: "what is new" }, "ohmail/News"],
    ["a press in the Screener", { provenance: "promoted", personDecided: true }, "ohmail/News"],
  ])("follows a rule for %s", async (_what, over, to) => {
    expect((await ingest(junk(), repoWith(rule(over)))).state).toMatchObject({ desiredFolder: to, lastSetBy: "us" });
  });

  it("is refined as the account asked, once the person let the sender in", async () => {
    const repo = repoWith(rule({ destination: "INBOX", provenance: "promoted", personDecided: true }));
    const change = junk();
    change.raw = Buffer.from(change.raw!.toString().replace("Subject:", "List-Id: <issue.lichtgrat.example>\r\nList-Unsubscribe: <https://lichtgrat.example/u>\r\nSubject:"));
    expect((await ingest(change, repo, { ohboxPolicy: "people_only" })).state).toMatchObject({ desiredFolder: "ohmail/News" });
  });

  it.each<[string, Partial<Rule>[]]>([
    ["no rule", []],
    ["a rule ohmail wrote", [{ provenance: "promoted" }]],
    ["a rule an automatic decision wrote", [{ byOhmail: true }]],
    ["a rule made from sent mail", [{ provenance: "seeded-from-sent" }]],
    ["a rule that is switched off", [{ enabled: false }]],
    ["a rule that screens out", [{ destination: "ohmail/Screened", effect: "deny" }]],
    ["a rule that says Spam", [{ destination: "ohmail/Quarantine", effect: "deny" }]],
    ["a rule to the Screener", [{ destination: "ohmail/Screener", effect: "deny" }]],
    ["another subject", [{ subjectContains: "invoice" }]],
    ["a header, which names nobody", [{ kind: "header", match: "to" }]],
    ["a no beside the yes", [{}, { id: "rule-no", destination: "ohmail/Quarantine", effect: "deny" }]],
    ["the server's spam folder itself", [{ destination: "Junk" as Rule["destination"] }]],
  ])("stays with %s", async (_what, overs) => {
    const repo = repoWith(...overs.map((over) => rule(over)));
    const got = await ingest(junk(), repo);
    expect(got.state).toEqual(STAYS);
    expect(got.action).toEqual({ type: "none" });
  });

  it.each(["fail", "none"])("stays when the sender's authentication says %s", async (auth) => {
    expect((await ingest(junk({}, { auth }), repoWith(rule()))).state).toEqual(STAYS);
  });

  it("stays for everybody at a public mail provider", async () => {
    const repo = repoWith(rule({ kind: "domain", match: "gmail.com" }));
    expect((await ingest(junk({}, { from: ["anybody", "gmail.com"].join("@") }), repo)).state).toEqual(STAYS);
  });

  it.each<[string, Partial<Change>, Partial<PlanDeps>]>([
    ["older than the bound", { internalDate: new Date(SINCE.getTime() - 1) }, {}],
    ["of an unknown age", { internalDate: undefined }, {}],
    ["already read elsewhere when it is first met", { seen: true }, {}],
    ["met by a device that only reads the mailbox", {}, { readerMode: true }],
    ["in a mailbox ohmail files nothing in", {}, { junkLiftSince: undefined }],
  ])("stays when it is %s", async (_what, change, over) => {
    expect((await ingest(junk(change), repoWith(rule()), over)).state).toEqual(STAYS);
  });

  it("stays when the person or the server puts it into spam later: one try, no more", async () => {
    const repo = repoWith(rule());
    const first = await ingest(junk({}, { id: "once" }), repo);
    await repo.updateLocator(first.messageId, { folder: "ohmail/News", ref: "4:1" });
    await repo.upsertFolderState(first.messageId, { desiredFolder: "ohmail/News", observedFolder: "ohmail/News", lastSetBy: "us" });
    await repo.forgetInstanceAt("mb-1", { folder: "ohmail/News", ref: "4:1" });

    const again = await ingest(junk({}, { id: "once" }), repo);
    expect(again.messageId).toBe(first.messageId);
    expect(again.action).toEqual({ type: "none" });
    expect(again.state).toEqual(STAYS);
  });
});

describe("a letter whose provider says nothing about its sender", () => {
  const KEY = rsaKey();
  const OTHER = rsaKey();
  const TABLE = { "s1._domainkey.lichtgrat.example": KEY.record, "s1._domainkey.sender-service.example": OTHER.record };
  const written = (from = `Lichtgrat <${SENDER}>`) => plain({ from, messageId: `<signed-${++next}@lichtgrat.example>` });
  const signed = () => nodemailerSign(written(), "lichtgrat.example", "s1", KEY);
  const arrives = (raw: string, over: Partial<Change> = {}) => junk({ raw: Buffer.from(raw, "latin1"), ...over });
  async function read(raw: string, rules: Rule[], over: Partial<Change> = {}, remainingMs = 4_000) {
    const keys = fakeKeys(TABLE);
    const signatures = {
      ...makeSignatureCheck({ keys, now: () => TODAY }), listLetters: false, needsAction: false, budget: { remainingMs },
    };
    const got = await ingest(arrives(raw, over), repoWith(...rules), { signatures });
    return { ...got, asked: keys.calls };
  }

  it("comes home when the sender's own signature confirms it", async () => {
    const got = await read(await signed(), [rule()]);
    expect(got.asked).toEqual(["s1._domainkey.lichtgrat.example"]);
    expect(got.state).toMatchObject({ desiredFolder: "ohmail/News", lastSetBy: "us" });
  });

  it.each<[string, () => string | Promise<string>, number]>([
    ["unsigned", () => written(), 0],
    ["signed by the mailing service alone", () => nodemailerSign(written(), "sender-service.example", "s1", OTHER), 0],
    ["changed after it was signed", async () => (await signed()).replace("Thank you", "Pay here"), 0],
    ["signed with a key that is not the sender's", () => nodemailerSign(written(), "lichtgrat.example", "s1", OTHER), 1],
    ["forged over another letter's signature", async () =>
      (await nodemailerSign(written("Lichtgrat <other@lichtgrat.example>"), "lichtgrat.example", "s1", KEY))
        .replace("other@lichtgrat.example", SENDER), 1],
  ])("stays when it is %s", async (_what, made, lookups) => {
    const got = await read(await made(), [rule()]);
    expect(got.state).toEqual(STAYS);
    expect(got.asked).toHaveLength(lookups);
  });

  it("stays when the visit's lookup time is spent", async () => {
    const got = await read(await signed(), [rule()], {}, 0);
    expect(got.state).toEqual(STAYS);
    expect(got.asked).toEqual([]);
  });

  it("a failed report stands over a good signature, and asks for no key", async () => {
    const raw = `Authentication-Results: ${SERVER}; dmarc=fail header.from=lichtgrat.example\r\n${await signed()}`;
    const got = await read(raw, [rule()]);
    expect(got.state).toEqual(STAYS);
    expect(got.asked).toEqual([]);
  });

  it.each<[string, Rule[], Partial<Change>]>([
    ["nobody's rule names the sender", [], {}],
    ["ohmail wrote the rule", [rule({ provenance: "promoted" })], {}],
    ["the rule says Spam", [rule({ destination: "ohmail/Quarantine", effect: "deny" })], {}],
    ["the letter is older than the bound", [rule()], { internalDate: new Date(SINCE.getTime() - 1) }],
    ["the letter was read elsewhere", [rule()], { seen: true }],
  ])("asks for no key when %s", async (_what, rules, over) => {
    const got = await read(await signed(), rules, over);
    expect(got.asked).toEqual([]);
    expect(got.state).toEqual(STAYS);
  });
});
