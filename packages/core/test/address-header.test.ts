import { expect, it } from "vitest";
import { peopleOfHeader } from "../src/address-header.js";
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
