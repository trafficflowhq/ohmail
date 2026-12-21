import { describe, it, expect } from "vitest";
import { planChange, commitChange, UNMETERED_STORAGE_CAP } from "../src/pipeline.js";
import {
  compoundWords, searchBodyOf, searchDocumentOf, SEARCH_BODY_MAX_CHARS, SEARCH_COMPOUND_MAX_CHARS, SEARCH_COMPOUND_MAX_WORDS,
  SEARCH_HEAD_PART_MAX_CHARS, SEARCH_TERMS_MAX_CHARS,
} from "../src/message-search.js";
import { htmlToPlainText, htmlWords } from "../src/html-text.js";
import { bodyBytesOf } from "@trafficflow/db";
import { FakeRepo } from "./fakes.js";
import { normalizeMime } from "../src/mime.js";
import type { Change } from "../src/ports.js";

/**
 * THE INGEST HALF OF THE SEARCH DOCUMENT (mail 0125): the pipeline writes it from the PARSED
 * message in the commit, whatever the storage cap decided, and the metering is untouched.
 */

function eml(o: { id: string; subject: string; text?: string; html?: string; to?: string; related?: boolean }): Buffer {
  const head = [
    `Message-ID: <${o.id}>`, "From: Anna Weber <anna@club.example>", `To: ${o.to ?? "Claims Desk <claims@axa.example>"}`,
    `Subject: ${o.subject}`,
  ];
  if (o.related) {
    return Buffer.from([...head, 'Content-Type: multipart/related; boundary="R"', "", "--R", "Content-Type: text/html; charset=utf-8", "",
      o.html ?? "", "--R", "Content-Type: image/png", "Content-ID: <pic@x>", "Content-Transfer-Encoding: base64", "", "iVBORw0KGgo=",
      "--R--", ""].join("\r\n"));
  }
  if (o.html !== undefined && o.text === undefined) {
    return Buffer.from([...head, "Content-Type: text/html; charset=utf-8", "", o.html].join("\r\n"));
  }
  return Buffer.from([...head, "Content-Type: text/plain; charset=utf-8", "", o.text ?? ""].join("\r\n"));
}

async function ingest(repo: FakeRepo, raw: Buffer, storageCap: number | typeof UNMETERED_STORAGE_CAP): Promise<string> {
  const change: Change = { type: "create", locator: { folder: "INBOX", ref: "1:1" }, raw, seen: true };
  const plan = await planChange(change, { repo, accountId: "acct-1", mailboxId: "mb-1", readerMode: false });
  const res = await commitChange(plan, { repo, accountId: "acct-1", mailboxId: "mb-1", storageCap });
  return (res as { messageId: string }).messageId;
}

describe("the pipeline writes the search document", () => {
  it("from the parsed message: subject, sender, recipients and the body words", async () => {
    const repo = new FakeRepo();
    const id = await ingest(repo, eml({ id: "a@x", subject: "Quarterly letter", text: "Please find the letter." }), UNMETERED_STORAGE_CAP);
    const doc = repo.searchDocs.get(id)!;
    expect(doc.subject).toBe("Quarterly letter");
    expect(doc.from?.address).toBe("anna@club.example");
    expect(doc.to.map((a) => a.address)).toEqual(["claims@axa.example"]);
    expect(doc.source).toBe("text");
    expect(doc.bodyText).toContain("Please find the letter.");
  });

  it("AT THE CAP: the body is withheld, the document still carries its words", async () => {
    const repo = new FakeRepo();
    repo.storedBytes.set("acct-1", 10);
    const id = await ingest(repo, eml({ id: "b@x", subject: "Over the cap", text: "the withheld words are findable" }), 1);
    expect(repo.withheld.has(id)).toBe(true);
    expect(repo.searchDocs.get(id)?.bodyText).toContain("the withheld words are findable");
  });

  it("an HTML-only message is indexed by its words, with no stylesheet among them", async () => {
    // The parser renders a text part from the html at ingest; a row stored before that (text
    // empty, html present) is the backfill's `html` source — `search-index-backfill.pg.test.ts`.
    const repo = new FakeRepo();
    const id = await ingest(repo, eml({ id: "c@x", subject: "Sale", html: "<html><head><style>.zorblatt{color:red}</style></head><body><p>quintessence sale</p></body></html>" }), UNMETERED_STORAGE_CAP);
    const doc = repo.searchDocs.get(id)!;
    expect(["text", "html"]).toContain(doc.source);
    expect(doc.bodyText).toContain("quintessence sale");
    expect(doc.bodyText).not.toContain("zorblatt");
  });
});

describe("a letter with pictures and no text part", () => {
  const html = '<html><head><style>.zorblatt{color:red}</style></head><body>'
    + '<div style="display:none">Preview filler</div><table><tr><td>Spring</td><td>sale</td></tr></table>'
    + '<div>Twenty percent</div><div>off <a href="https://shop.example/x">everything</a></div><img src="cid:pic@x"></body></html>';
  const raw = (): Buffer => eml({ id: "pics@x", subject: "Sale", html, related: true });

  it("stores the html's words as its text and snippet, and is found by them", async () => {
    const repo = new FakeRepo();
    const id = await ingest(repo, raw(), UNMETERED_STORAGE_CAP);
    expect(repo.bodies.get(id)?.text).toBe("Spring sale\n\nTwenty percent\noff everything");
    expect(repo.rows.get(id)?.input.snippet).toBe("Spring sale Twenty percent off everything");
    const doc = repo.searchDocs.get(id)!;
    expect(doc.bodyText).toBe("Spring sale\n\nTwenty percent\noff everything");
    expect(doc.bodyText).not.toMatch(/zorblatt|Preview|https:/);
  });

  it("a row stored before the words, under that build's key, is found again and not stored twice", async () => {
    const repo = new FakeRepo();
    // The key the code before this change computed for `raw()`.
    const before = "fp1:60b122cd2fad76849d2c5170ad4201417a6340419b13f44a57d7980cce6c7dad";
    const parsed = await normalizeMime(raw());
    await repo.insertMessage({
      accountId: "acct-1", mailboxId: "mb-1", dedupKey: before, nativeLocator: { folder: "INBOX", ref: "1:1" },
      canonical: parsed.canonical, subject: parsed.subject, fromAddress: parsed.from.address,
    } as unknown as Parameters<FakeRepo["insertMessage"]>[0]);
    const id = await ingest(repo, raw(), UNMETERED_STORAGE_CAP);
    expect(repo.rows.size).toBe(1);
    expect(repo.rows.get(id)?.stored.dedupKey).toBe(before);
  });
});

describe("the document's parts", () => {
  it("text first, then html, then nothing — and a render that throws is headers_only", () => {
    expect(searchBodyOf("words", "<p>other</p>").source).toBe("text");
    expect(searchBodyOf("   ", "<p>other</p>")).toEqual({ bodyText: "other", source: "html" });
    expect(searchBodyOf("", null)).toEqual({ bodyText: "", source: "headers_only" });
    expect(searchBodyOf("", "<style>x</style>")).toEqual({ bodyText: "", source: "headers_only" });
  });

  it("a stored html's words are what ingest stores now: no glued cells or lines, nothing hidden", () => {
    expect(searchBodyOf("", "<div>Line one</div><div>Line two</div>").bodyText).toBe("Line one\nLine two");
    expect(searchBodyOf("", "<table><tr><td>Hello</td><td>World</td></tr><tr><td>Second</td></tr></table>").bodyText)
      .toBe("Hello World\nSecond");
    expect(searchBodyOf("", '<p>shown</p><span style="color:red;display : none!important">hidden</span>').bodyText).toBe("shown");
  });

  it("bounds the body and the substring corpus, and lower-cases the corpus", () => {
    const { parts, terms } = searchDocumentOf({
      accountId: "a", subject: "MyAXA Portal", from: { name: "Anna", address: "anna@axa.example" },
      to: [], cc: [], attachmentNames: ["Policy.PDF"], bodyText: "x".repeat(SEARCH_BODY_MAX_CHARS + 10), source: "text",
    });
    expect(parts.body).toBe(`${"x".repeat(SEARCH_BODY_MAX_CHARS)}\nPolicy.PDF\nPolicy PDF`);
    expect(terms).toBe("myaxa portal anna anna@axa.example\u001fpolicy.pdf");
    expect(parts.people).toContain("axa example");
    const long = searchDocumentOf({
      accountId: "a", subject: "s".repeat(5000), from: null, to: [], cc: [], attachmentNames: [], bodyText: "", source: "headers_only",
    });
    expect(long.terms.length).toBe(SEARCH_TERMS_MAX_CHARS);
    // A long recipient list fills the header text's ceiling; the names keep their own.
    const crowd = searchDocumentOf({
      accountId: "a", subject: "Papers", from: null, cc: [], bodyText: "", source: "headers_only", attachmentNames: ["Harbour-Ledger-7731.pdf"],
      to: Array.from({ length: 60 }, (_, i) => ({ name: `Recipient Number ${i}`, address: `recipient.number.${i}@distribution.example` })),
    });
    const [head, names] = crowd.terms.split("\u001f");
    expect({ head: head!.length, names }).toEqual({ head: SEARCH_TERMS_MAX_CHARS, names: "harbour-ledger-7731.pdf" });
  });

  it("writes each file name whole and its parts as words of the text, after the body; the head holds no name", () => {
    const { parts, terms } = searchDocumentOf({
      accountId: "a", subject: "Papers", from: null, to: [], cc: [], bodyText: "See attached.", source: "text",
      attachmentNames: ["harbour-ledger-7731.pdf", "PDFReport_v2.docx", "scan0042.PDF", "README", "x7k2q9w4.bin"],
    });
    // The head is the subject and the people; the text the body, each name whole, then the names' parts.
    expect(parts).toEqual({
      subject: "Papers", people: "",
      body: "See attached.\nharbour-ledger-7731.pdf PDFReport_v2.docx scan0042.PDF README x7k2q9w4.bin\n"
        + "harbour ledger 7731 pdf PDFReport Report v2 docx scan0042 scan 0042 README x7k2q9w4 bin",
    });
    // The substring corpus: the header text, the mark, the names whole, each side read apart.
    expect(terms).toBe("papers\u001fharbour-ledger-7731.pdf pdfreport_v2.docx scan0042.pdf readme x7k2q9w4.bin");
  });

  it("a letter with no file name writes the corpus it wrote before, with no mark; a mark sent in a header or a name is a space", () => {
    const person = { name: "Anna Weber", address: "anna@club.example" };
    expect(searchDocumentOf({
      accountId: "a", subject: "Re: Q3 plan", from: person, to: [{ name: null, address: "claims@axa.example" }], cc: [],
      attachmentNames: [], bodyText: "See you.", source: "text",
    })).toEqual({
      parts: { subject: "Re: Q3 plan", people: "Anna Weber anna@club.example anna club example claims@axa.example claims axa example", body: "See you." },
      terms: "re: q3 plan anna weber anna@club.example claims@axa.example",
    });
    const sent = searchDocumentOf({
      accountId: "a", subject: "Q3\u001fplan", from: { name: "Anna\u001fWeber", address: "anna@club.example" }, to: [], cc: [],
      attachmentNames: ["odd\u001fname.pdf", "  "], bodyText: "", source: "headers_only",
    });
    expect(sent.terms.split("\u001f")).toEqual(["q3 plan anna weber anna@club.example", "odd name.pdf"]);
  });

  it("splits only what fits in a head part's ceiling, however many or long the names", () => {
    const many = Array.from({ length: 5000 }, (_, i) => `ledger-${i}.pdf`);
    const long = `${"q".repeat(SEARCH_HEAD_PART_MAX_CHARS)}-tailword.pdf`;
    const { parts } = searchDocumentOf({
      accountId: "a", subject: "", from: null, to: [], cc: [], bodyText: "", source: "headers_only",
      attachmentNames: [...many, long],
    });
    // No body, then the names whole up to the ceiling, then their parts.
    const [none, whole, written] = parts.body.split("\n");
    expect(none).toBe("");
    expect(whole).toBe([...many, long].join(" ").slice(0, SEARCH_HEAD_PART_MAX_CHARS));
    expect(written!.length).toBeLessThanOrEqual(SEARCH_HEAD_PART_MAX_CHARS);
    const words = written!.split(" ");
    expect(words.slice(0, 4)).toEqual(["ledger", "0", "pdf", "1"]);
    // Whole words only, in order, and only from the names inside the ceiling: about the first 1,100.
    expect(new Set(words).size).toBe(words.length);
    expect(Number(words.at(-1))).toBeGreaterThan(1000);
    expect(Number(words.at(-1))).toBeLessThan(1100);
    expect(words).not.toContain("tailword");
    // The same name over and over: whole up to the ceiling, its parts written once.
    const same = searchDocumentOf({
      accountId: "a", subject: "", from: null, to: [], cc: [], bodyText: "", source: "headers_only",
      attachmentNames: Array.from({ length: 10_000 }, () => "scan0042.PDF"),
    });
    const [, sameWhole, sameWritten] = same.parts.body.split("\n");
    expect(sameWhole!.length).toBe(SEARCH_HEAD_PART_MAX_CHARS);
    expect(sameWritten).toBe("scan0042 scan 0042 PDF");
  });

  it("is NOT metered: a body's stored bytes do not count the document", () => {
    expect(bodyBytesOf({ text: "abc", html: null })).toBe(3);
  });

  it("the moved renderer still renders the outbound grammar exactly", () => {
    expect(htmlToPlainText("<ul><li>one</li><li>two</li></ul>")).toBe("- one\n- two");
    expect(htmlToPlainText("<head><title>t</title></head><p>body</p>")).toBe("body");
  });
});

describe("the words inside an address, a host name or a dotted name", () => {
  it("writes each run's parts once, beside the run the parser keeps whole", () => {
    expect(compoundWords("Access was granted to ola.nordmann.ch@post.example today.")).toBe("ola nordmann ch post example");
    expect(compoundWords("Minutes from erika.mustermann")).toBe("erika mustermann");
    // A hyphen and an underscore stay inside a part: the parser splits there itself.
    expect(compoundWords("See www.harbour-ledger.example or write to ola_nordmann+news@post.example."))
      .toBe("www harbour-ledger example ola_nordmann news post example");
    expect(compoundWords("kari@fjord.example, again kari@fjord.example and KARI@FJORD.EXAMPLE")).toBe("kari fjord example");
  });

  it("takes a link's host name and leaves its path whole", () => {
    expect(compoundWords("Track it at https://parcels.lindqvist.example/track/label.pdf?id=8812 today.")).toBe("parcels lindqvist example");
    expect(compoundWords("Read docs/report.pdf first")).toBe("");
  });

  it("writes no sentence mark, number, initial, key or hash as a word", () => {
    expect(compoundWords("It ends here.Next one starts.")).toBe("here Next");
    expect(compoundWords("Pi is 3.14, e.g. see A.B. and 1.2.3")).toBe("");
    expect(compoundWords("From u.a8f3k2l9q0w1e2r3.mail.example")).toBe("mail example");
  });

  it("is bounded in characters and in distinct words, however many runs the text holds", () => {
    const many = Array.from({ length: 2000 }, (_, i) => `person${i}.family${i}@host${i}.example`).join(" ");
    const out = compoundWords(many);
    expect(out.length).toBeLessThanOrEqual(SEARCH_COMPOUND_MAX_CHARS);
    expect(new Set(out.split(" ")).size).toBeLessThanOrEqual(SEARCH_COMPOUND_MAX_WORDS);
    expect(out.startsWith("person0 family0 host0 example person1")).toBe(true);
  });

  it("splits a host on refill even when a longer file name contains it", () => {
    expect(compoundWords("luma.example", "luma.example.pdf")).toBe("luma example");
  });

  it("leaves out a run the text's file names hold", () => {
    expect(compoundWords("quince-invoice.pdf kari@fjord.example", "quince-invoice.pdf")).toBe("kari fjord example");
  });

  it("follows the subject, the body and a display name in the document; the whole run stays", () => {
    const { parts, terms } = searchDocumentOf({
      accountId: "a", subject: "Minutes from erika.mustermann", from: { name: "Fjord.Travel Desk", address: "desk@booking.example" },
      to: [{ name: "kari@fjord.example", address: "kari@fjord.example" }], cc: [], attachmentNames: ["quince-invoice.pdf"],
      bodyText: "Access was granted to ola.nordmann.ch@post.example today.", source: "text",
    });
    expect(parts).toEqual({
      subject: "Minutes from erika.mustermann\nerika mustermann",
      // A name with an `@` is an address, split as one already.
      people: "Fjord.Travel Desk Fjord Travel desk@booking.example desk booking example kari@fjord.example kari@fjord.example kari fjord example",
      body: "Access was granted to ola.nordmann.ch@post.example today.\nola nordmann ch post example\nquince-invoice.pdf\nquince invoice pdf",
    });
    // The substring corpus is the one it was.
    expect(terms).toBe("minutes from erika.mustermann fjord.travel desk desk@booking.example kari@fjord.example kari@fjord.example\u001fquince-invoice.pdf");
  });
});

describe("htmlWords, the words of an inbound html part", () => {
  it("breaks lines at blocks, keeps pre and quotes, and gives a link its text alone", () => {
    expect(htmlWords("<h1>Title</h1><p>One</p><p>Two<br>three</p><ul><li>a</li><li>b</li></ul>")).toBe("Title\n\nOne\n\nTwo\nthree\n\na\nb");
    expect(htmlWords("<pre>  x = 1\n  y = 2</pre>")).toBe("  x = 1\n  y = 2");
    expect(htmlWords("<p>Hi</p><blockquote><p>quoted</p></blockquote>")).toBe("Hi\n\n> quoted");
    expect(htmlWords('<a href="https://x.example/long">the post</a> <img alt="Logo" src="x.png">')).toBe("the post");
  });

  it("skips what the reader never draws, but draws a hidden attribute", () => {
    expect(htmlWords("<title>T</title><svg><text>vector</text></svg><select><option>opt</option></select><script>s()</script>ok")).toBe("ok");
    expect(htmlWords('<div style="display:none">a<div>b</div></div><p hidden>drawn</p>')).toBe("drawn");
  });

  it("drops preheader filler tokens but keeps joiners inside words", () => {
    expect(htmlWords("<p>Hi \u034f\u200c \u034f\u200c \u200b there</p>")).toBe("Hi there");
    expect(htmlWords("<p>\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \ud83d\udc68\u200d\ud83d\udcbb</p>"))
      .toBe("\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \ud83d\udc68\u200d\ud83d\udcbb");
    expect(htmlWords("<p>\u034f&zwnj;</p><div>\u00ad</div>")).toBe("");
  });

  it("reads a bounded head and returns a bounded text, never half a surrogate pair", () => {
    expect(htmlWords("<p>a</p>".repeat(100_000)).length).toBeLessThanOrEqual(65_536);
    const cut = htmlWords("x" + "\ud83d\ude00".repeat(40_000));
    expect(cut.length).toBe(65_535);
    expect(cut.endsWith("\ud83d\ude00")).toBe(true);
    expect(htmlWords("<p>head</p>" + " ".repeat(262_144) + "<p>tail</p>")).toBe("head");
    // A line keeps only the bound's worth of what it draws, filler included, before any work on it.
    expect(htmlWords("<p>" + "​ ".repeat(40_000) + "word</p>")).toBe("");
    // Deep quotes times many breaks would build each break's quote prefix: the output bound holds there too.
    expect(htmlWords("<blockquote>".repeat(10_000) + "<br>".repeat(30_000) + "x").length).toBeLessThanOrEqual(65_536);
  });

  it("hostile html at the read bound costs the bound, not quote depth times pre lines, at ingest and reindex", async () => {
    const hostile = "<blockquote>".repeat(5_000) + "<pre>" + "\n".repeat(200_000) + "x";
    const started = performance.now();
    expect(htmlWords(hostile).length).toBeLessThanOrEqual(65_536);
    expect(searchBodyOf("", hostile).bodyText.length).toBeLessThanOrEqual(65_536);
    const m = await normalizeMime(eml({ id: "deep@x", subject: "Deep", html: hostile, related: true }));
    expect(m.textBody.length).toBeLessThanOrEqual(65_536);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  // A trailing-space trim that backtracks cost 20-40 s per letter on one such line.
  it.each([
    ["spaces", "<pre>a" + " ".repeat(262_000) + "b</pre>", "a"],
    ["tabs", "<pre>a" + "\t".repeat(262_000) + "b</pre>", "a"],
    ["no-break space", "<pre>" + " ".repeat(262_000) + "&nbsp;</pre>", ""],
  ])("one pre line of %s at the read bound costs linear time, at ingest and reindex", async (_shape, html, words) => {
    const quick = async <T>(f: () => T | Promise<T>): Promise<T> => {
      const started = performance.now();
      const out = await f();
      expect(performance.now() - started).toBeLessThan(500);
      return out;
    };
    const raw = eml({ id: "run@x", subject: "Run", html, related: true });
    expect(await quick(() => htmlWords(html))).toBe(words);
    expect((await quick(() => searchBodyOf("", html))).bodyText).toBe(words);
    expect((await quick(() => normalizeMime(raw))).textBody.trim()).toBe(words);
    const repo = new FakeRepo();
    const id = await quick(() => ingest(repo, raw, UNMETERED_STORAGE_CAP));
    expect(repo.searchDocs.get(id)?.bodyText).toBe(words);
  });
});
