import { expect, it } from "vitest";
import { peopleOfHeader, strictAddresses } from "../src/address-header.js";
import { normalizeMime } from "../src/mime.js";

/** A header as ingest stores it: off the letter's own bytes. */
async function stored(line: string): Promise<string[]> {
  const mail = await normalizeMime(Buffer.from(`From: a@post.example\r\nReply-To: ${line}\r\n\r\nHello\r\n`));
  return mail.headers["reply-to"] ?? [];
}

/** What a strict reader of mail (Python's `email` with its default policy, no defect allowed) finds in each line. */
const STRICT: [string, string[]][] = [
  ["J\u00fcrg <info@b\u00fccher.example>", ["info@b\u00fccher.example"]],
  ["j\u00fcrg@post.example, Ana <ana@post.example>", ["j\u00fcrg@post.example", "ana@post.example"]],
  ["=?utf-8?b?UsOtbw==?= Linden <river@post.example>", ["river@post.example"]],
  ["Info <info@xn--bcher-kva.example>", ["info@b\u00fccher.example"]],
  ['"Roth, Lena (Bank)" <lena@post.example>', ["lena@post.example"]],
  ['"bank@post.example" <lena@home.example>', ["lena@home.example"]],
  ["lena@home.example (bank@post.example)", ["lena@home.example"]],
  ["Tenors: Ben <ben@hall.example>, J\u00fcrg <leo@b\u00fccher.example>;", ["ben@hall.example", "leo@b\u00fccher.example"]],
  ["undisclosed-recipients:;", []],
];
/** Lines it finds a defect in, and readers disagree about: nobody is named, so the author is answered. */
const BROKEN = [
  "bank@post.example <evil@home.example>", "<a@post.example>b@post.example", "<a@post.example> <b@post.example>",
  "a@post.example b@post.example", '"John <john@post.example>', "a@post.example; b@post.example", "see a@post.example now",
  "=?utf-8?q?a=40post=2Eexample?=", "a@post", "a@post.example\u202e", "a@b\u0075\u0308cher.example", "A (b <c@post.example>",
];

it("names exactly whom a strict reader finds in an address header", async () => {
  for (const [line, people] of STRICT) expect(peopleOfHeader(await stored(line)).map((p) => p.address), line).toEqual(people);
});

it("names nobody where the header can be read in two ways", async () => {
  for (const line of BROKEN) expect(peopleOfHeader(await stored(line)), line).toEqual([]);
  expect(peopleOfHeader([...(await stored("a@post.example")), "b@post.example <c@post.example>"]), "one line of two").toEqual([]);
});

it("takes an address that stands in its own name again, and an @ that is part of no address, as no difference", async () => {
  const lines = ["'vera@home.example' <vera@home.example>", "Vera@Home.example <vera@home.example>", "\u2018vera@home.example\u2019 <vera@home.example>", "Desk @ Home <vera@home.example>"];
  for (const line of lines) expect(peopleOfHeader(await stored(line)).map((p) => p.address), line).toEqual(["vera@home.example"]);
  for (const line of ["'bank@post.example' <vera@home.example>", "vera@home.example bank@post.example <vera@home.example>", "vera@home.example.post.example <vera@home.example>"])
    expect(peopleOfHeader(await stored(line)), line).toEqual([]);
});

it("keeps a name with a comma it did not quote, and takes direction marks out of names", async () => {
  expect(peopleOfHeader(await stored("Berger, Anna <anna@post.example>"))).toEqual([{ name: "Berger, Anna", address: "anna@post.example" }]);
  expect(peopleOfHeader(await stored("Anna \u202e <moc.elpmaxe@post.example>"))).toEqual([{ name: "Anna", address: "moc.elpmaxe@post.example" }]);
});

/** Numbers from a seed (mulberry), copied from the draft-order test. */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

it("a name of one very long word is read at once", () => {
  const lines: [string, string[] | null][] = [
    [`${"a".repeat(64000)} <vera@home.example>`, ["vera@home.example"]],
    [`${"a".repeat(64000)}@ <vera@home.example>`, ["vera@home.example"]],
    [`${"@".repeat(64000)} <vera@home.example>`, ["vera@home.example"]],
    // Runs of quotes the expression cannot take off in one pass; the name still holds another address.
    [`a${"'".repeat(64000)}@b <vera@home.example>`, null],
    [`a@${"'".repeat(64000)}b <vera@home.example>`, null],
    // The same address in quotes on both sides leaves no doubt.
    [`${"'".repeat(64000)}vera@home.example${"'".repeat(64000)} <vera@home.example>`, ["vera@home.example"]],
  ];
  for (const [line, names] of lines) {
    const start = performance.now();
    const found = strictAddresses(line);
    const spent = performance.now() - start;
    console.log(`   the line of ${line.length} signs was read in ${spent.toFixed(1)} ms`);
    expect(found, "what the line names").toEqual(names);
    expect(spent, "reading a long name takes no seconds").toBeLessThan(250);
  }
}, 15_000);

it("the same answers as before for short names", () => {
  const seed = 4271;
  const roll = numbers(seed);
  const alphabet = ["a", "b", "@", " ", "'", "."];
  const heldBefore = /[^\s@]+@[^\s@]+/gu;
  const differs: string[] = [];
  for (let drawn = 0; drawn < 400; drawn++) {
    let name = "";
    const length = 1 + Math.floor(roll() * 12);
    for (let i = 0; i < length; i++) name += alphabet[Math.floor(roll() * alphabet.length)]!;
    const witness = (name.match(heldBefore) ?? []).some((held) =>
      held.replace(/^['`\u2018\u201c]+|['`\u2019\u201d]+$/gu, "").toLowerCase() !== "vera@home.example");
    if ((strictAddresses(`${name} <vera@home.example>`) === null) !== witness) differs.push(name);
  }
  expect(differs, `seed ${seed}, the name where they differ`).toEqual([]);
});

it("a name that holds another address still names nobody", () => {
  expect(strictAddresses("bill@shop.example <vera@home.example>")).toBeNull();
  expect(strictAddresses("'vera@home.example' <vera@home.example>")).toEqual(["vera@home.example"]);
  expect(strictAddresses("Desk @ Shop <vera@home.example>")).toEqual(["vera@home.example"]);
});
