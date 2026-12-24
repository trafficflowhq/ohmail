import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { simpleParser } from "mailparser";
import { messageFingerprint } from "../src/identity.js";
import { MAX_HTML_TO_TEXT_CHARS, arrivedDamaged, normalizeMime } from "../src/mime.js";
import { parseBounded, startParseBudget } from "../src/mime-parse.js";

/**
 * WHAT THE BYTES OF ONE TEXT PART SAY ABOUT THEIR OWN READING. The parser believes the declared
 * charset (UTF-8 when there is none), so a part whose label lies or is missing shows replacement
 * signs where its bytes hold real words. Such a part asks for a second reading of its own bytes;
 * only a verified improvement replaces what the first reading showed, and a letter whose text
 * cannot be read says so.
 */
const require_ = createRequire(import.meta.url);
const { MailParser } = require_("mailparser") as { MailParser: { prototype: Record<string, (...a: unknown[]) => unknown> } };
const proto = MailParser.prototype as Record<string, (...a: unknown[]) => unknown>;
const originalHeaders = proto.processHeaders!;

/** One letter from its lines; a `\xe9` in a line is that byte on the wire. No date: the identity reads none. */
const letter = (lines: string[], end = "\r\n"): Buffer => Buffer.from([
  "Message-ID: <pears@example.test>", "From: Ada <ada@example.test>", "To: ben@example.test",
  "MIME-Version: 1.0", ...lines,
].join("\r\n") + end, "latin1");
const utf8 = (s: string): string => Buffer.from(s).toString("latin1");
const base64 = (s: string): string => Buffer.from(s).toString("base64");

const read = async (raw: Buffer) => {
  const m = await normalizeMime(raw);
  return { ...m, damaged: arrivedDamaged(m.headers) };
};

/** The same letter through the plain parser alone: what a field looked like before any second reading. */
const ordinary = async (raw: Buffer) => {
  const budget = startParseBudget();
  try {
    return await parseBounded(raw, { keepCidLinks: true, maxHtmlLengthToParse: MAX_HTML_TO_TEXT_CHARS }, budget);
  } finally {
    budget.clear();
  }
};

/** One reading of the letter beside how many parses it bought, counted at the one header call no child part makes. */
const countParses = async (raw: Buffer): Promise<[Awaited<ReturnType<typeof read>>, number]> => {
  let calls = 0;
  proto.processHeaders = function (this: unknown, ...args: unknown[]): unknown {
    const lines = args[0] as Array<{ key: string }>;
    if (lines.some((l) => l.key === "message-id")) calls++;
    return originalHeaders.apply(this, args);
  };
  try {
    return [await read(raw), calls];
  } finally {
    proto.processHeaders = originalHeaders;
  }
};

describe("valid words mistaken for another alphabet", () => {
  const voil = "voil\xe0\xa0\xbb";
  // An encoded word carries the bytes the label names: from the latin1 string, not from UTF-8 of it.
  const word = (label: string, bytes: string): string => `=?${label}?b?${Buffer.from(bytes, "latin1").toString("base64")}?=`;

  it("an encoded word, a long encoded filename and a labelled part all keep today's reading", async () => {
    const raw = letter([
      `Subject: ${word("iso-8859-1", voil)}`,
      `From: ${word("iso-8859-1", voil)} <ada@example.test>`,
      'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain; charset=iso-8859-1", "", voil,
      "--b", "Content-Type: application/pdf", "Content-Transfer-Encoding: base64",
      "Content-Disposition: attachment; filename*=iso-8859-1''voil%e0%a0%bb.pdf", "", "JVBERi0=",
      "--b--", "",
    ]);
    const m = await read(raw);
    const plain = await simpleParser(raw, { keepCidLinks: true });
    // The fields the parser already reads right are the fields a second reading must leave alone.
    expect(m.subject).toBe(plain.subject ?? "");
    expect(m.from.name).toBe(plain.from?.value?.[0]?.name ?? null);
    expect(m.attachments[0]?.filename).toBe(plain.attachments[0]?.filename ?? null);
    expect(m.subject).toBe("voil\u00e0\u00a0\u00bb");
    expect(m.from.name).toBe("voil\u00e0\u00a0\u00bb");
    expect(m.textBody.trim()).toBe("voil\u00e0\u00a0\u00bb");
    expect(m.attachments[0]?.filename).toBe("voil\u00e0\u00a0\u00bb.pdf");
    expect(m.damaged).toBe(false);
    expect(m.firstReading).toBeUndefined();
  });

  it("an encoded-word filename keeps its suffix", async () => {
    const raw = letter([
      "Subject: scan", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: application/pdf", "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${word("iso-8859-1", voil + ".pdf")}"`, "", "JVBERi0=",
      "--b--", "",
    ]);
    const m = await read(raw);
    expect(m.attachments[0]?.filename).toBe("voil\u00e0\u00a0\u00bb.pdf");
    expect(m.damaged).toBe(false);
    expect(m.firstReading).toBeUndefined();
  });

  const reads: [string, string, string, string][] = [
    ["windows-1252", "MANH\xc3\x96TARDE", "MANH\u00c3\u2013TARDE\n", "windows-1252"],
    ["iso-8859-1", "AMANH\xc3\xa0! IRM\xc3", "AMANH\u00c3\u00a0! IRM\u00c3\n", "iso-8859-1"],
    ["iso-8859-1", "NESCAF\xc9\xae", "NESCAF\u00c9\u00ae\n", "iso-8859-1"],
    ["shift_jis", "\xc3\xa9", "\uff83\uff69\n", "shift_jis"],
  ];
  it.each(reads)("a label that reads right keeps its reading under %s", async (_, bytes, text, label) => {
    const m = await read(letter(["Subject: Trip", `Content-Type: text/plain; charset=${label}`, "", bytes]));
    expect(m.textBody).toBe(text);
    expect(m.damaged).toBe(false);
    expect(m.firstReading).toBeUndefined();
  });

  it("a sender's own replacement signs stay, and nothing is said of them", async () => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/plain; charset=utf-8", "",
      utf8("\ufffd\ufffd\ufffd\ufffd") + utf8("\x85")]));
    expect(m.textBody).toBe("\ufffd\ufffd\ufffd\ufffd\u0085\n");
    expect(m.damaged).toBe(false);
    expect(m.firstReading).toBeUndefined();
  });
});

describe("one broken leaf rewrites a good neighbour", () => {
  it("a broken utf-8 line beside a file keeps the file and its numbering", async () => {
    const raw = letter([
      "Subject: Trip", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain; charset=utf-8", "", "Caf\xe9 au lait",
      "--b", "Content-Type: application/pdf", "Content-Transfer-Encoding: base64",
      "Content-Disposition: attachment; filename*=iso-8859-1''voil%e0%a0%bb.pdf", "", "JVBERi0=",
      "--b--", "",
    ]);
    const m = await read(raw);
    expect(m.textBody).toBe("Caf\u00e9 au lait");
    expect(m.subject).toBe("Trip");
    expect(m.from.name).toBe("Ada");
    expect(m.from.address).toBe("ada@example.test");
    expect(m.to.map((a) => a.address)).toEqual(["ben@example.test"]);
    const a = m.attachments[0]!;
    expect(a.filename).toBe("voil\u00e0\u00a0\u00bb.pdf");
    expect(a.partId).toBe("2");
    expect(a.sizeBytes).toBe(5);
    expect(a.contentSha256).toBe("38523c087796e5d5dd1cf9bad1fb026781a838dd9dd2cf8af58b9f6502a46778");
    expect(m.damaged).toBe(false);
  });

  it("a letter labelled iso-8859-1 twice keeps both its readings, the html the parser's own", async () => {
    const raw = letter([
      "Subject: Trip", 'Content-Type: multipart/alternative; boundary="b"', "",
      "--b", "Content-Type: text/plain; charset=iso-8859-1", "", "Gr\xfc\xdfe aus Z\xfcrich",
      "--b", "Content-Type: text/html; charset=iso-8859-1", "", `<p>${utf8("Gr\u00fc\u00dfe \u2013 18 \u20ac")}</p>`,
      "--b--",
    ]);
    const m = await read(raw);
    const plain = await ordinary(raw);
    expect(m.textBody.trim()).toBe("Gr\u00fc\u00dfe aus Z\u00fcrich");
    expect(m.htmlBody).toBe(plain.html ?? null);
    expect(m.damaged).toBe(false);
    expect(m.firstReading).toBeUndefined();
  });

  it("a valid utf-8 part beside a broken one each reads right", async () => {
    const m = await read(letter([
      "Subject: Trip", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain; charset=utf-8", "", utf8("Gr\u00fc\u00dfe aus Z\u00fcrich"),
      "--b", "Content-Type: text/plain", "", "Caf\xe9 au lait",
      "--b--",
    ]));
    expect(m.textBody).toBe("Gr\u00fc\u00dfe aus Z\u00fcrich\nCaf\u00e9 au lait");
    expect(m.damaged).toBe(false);
  });

  it("a list's footer under a utf-8 text reads, and the head stays as it arrived", async () => {
    const raw = letter([
      "Subject: =?utf-8?Q?Caf=e9_=e0_B=e2le?=",
      "Cc: Zo\xeb <zoe@example.test>, =?iso-8859-1?Q?Ren=c3=a9?= <rene@example.test>",
      "Content-Type: text/plain; charset=utf-8", "", utf8("Sch\u00f6ne Gr\u00fc\u00dfe"), "-- ", "Gesendet \xfcber die Liste",
    ]);
    const m = await read(raw);
    const plain = await ordinary(raw);
    expect(m.subject).toBe(plain.subject);
    const cc = plain.cc === undefined ? [] : Array.isArray(plain.cc) ? plain.cc : [plain.cc];
    expect(m.cc.map((a) => a.name)).toEqual(cc.flatMap((o) => o.value.map((v) => v.name)));
    // The raw lines, exactly as they arrived: no corrected header is invented.
    expect(m.headers["cc"]).toEqual(["Zo\xeb <zoe@example.test>, =?iso-8859-1?Q?Ren=c3=a9?= <rene@example.test>"]);
    expect(m.textBody).toBe("Sch\u00f6ne Gr\u00fc\u00dfe\n-- \nGesendet \u00fcber die Liste\n");
    expect(m.damaged).toBe(false);
  });
});

describe("a decoder hole stays in a recoverable line", () => {
  const holes: [string, string][] = [
    ["no label", "text/plain"],
    ["us-ascii", "text/plain; charset=us-ascii"],
    ["utf-8", "text/plain; charset=utf-8"],
    ["a charset nobody knows", "text/plain; charset=x-shop-default"],
  ];
  it.each(holes)("windows-1252 under %s", async (_, type) => {
    const m = await read(letter(["Subject: Trip", `Content-Type: ${type}`, "", "Merci pour votre Caf\xe9 \xe0 B\xe2le \x96 18 \x80"]));
    expect(m.textBody.trim()).toBe("Merci pour votre Caf\u00e9 \u00e0 B\u00e2le \u2013 18 \u20ac");
    expect(m.damaged).toBe(false);
  });

  it("the charset the html itself names, where the header names none", async () => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/html", "",
      '<meta http-equiv="Content-Type" content="text/html; charset=windows-1251"><p>\xcf\xf0\xe8\xe2\xe5\xf2</p>']));
    expect(m.htmlBody).toContain("<p>\u041f\u0440\u0438\u0432\u0435\u0442</p>");
    expect(m.damaged).toBe(false);
    expect(m.firstReading).toBeDefined();
  });

  it("a stored letter keeps the identity its first reading gave it", async () => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/plain", "", "Merci pour votre Caf\xe9 \xe0 B\xe2le \x96 18 \x80"]));
    expect(m.textBody.trim()).toBe("Merci pour votre Caf\u00e9 \u00e0 B\u00e2le \u2013 18 \u20ac");
    // The key a stored row of this letter carries, computed before a letter was ever read a second time.
    expect(m.canonical.bodyHash).toBe("449c11afa1f9936fe15966ad5f5e446975ceba1d6c366763ae0d5c5dd02e1c78");
    expect(messageFingerprint({ ...m, date: null })).toBe("51c72789e2f289eea4d907c2ef4661fc2867eae70e5bdf7390c160e89cd8dc3b");
    expect(m.firstReading).toBeDefined();
  });

  it("a hole no reading fills stays, and the letter says so", async () => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/plain", "", "Caf\xe9 \xe0 B\xe2le"]));
    // One byte is another letter in another table, and two words do not say which language it is.
    expect(m.textBody).toBe("Caf\ufffd \ufffd B\ufffdle\n");
    expect(m.damaged).toBe(true);
  });
});

describe("a hint hides unreadable text", () => {
  const unreadable = "\xf3\xc9\xce\xc9\xca \xc2\xc5\xd2\xc5\xc7";
  const gaps = "\ufffd\ufffd\ufffd\ufffd\ufffd \ufffd\ufffd\ufffd\ufffd\ufffd\n";
  const hints: [string, string[]][] = [
    ["no hint", []],
    ["a header hint", ["X-Hint: charset=windows-1252"]],
  ];
  it.each(hints)("%s changes nothing, and the gaps stay with a note", async (_, hint) => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/plain; charset=utf-8", ...hint, "", unreadable]));
    expect(m.textBody).toBe(gaps);
    expect(m.damaged).toBe(true);
    expect(m.firstReading).toBeUndefined();
  });

  it("six unreadable bytes with no label stay unreadable, with a note", async () => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/plain", "", "\xf0\xd2\xc9\xd7\xc5\xd4"]));
    expect(m.textBody).toBe("\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\n");
    expect(m.damaged).toBe(true);
  });

  it("one recovered line beside one unreadable part is recovered and noted", async () => {
    const m = await read(letter([
      "Subject: Trip", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain; charset=utf-8", "", "Caf\xe9 au lait",
      "--b", "Content-Type: text/plain", "", "\xf0\xd2\xc9\xd7\xc5\xd4",
      "--b--",
    ]));
    expect(m.textBody).toBe("Caf\u00e9 au lait\n\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd");
    expect(m.damaged).toBe(true);
  });

  it("a sender's own replacement signs among broken bytes are kept, not filled", async () => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/plain", "",
      "Pears" + utf8("\ufffd\ufffd\ufffd\ufffd") + "\nGr\xfc\xdfe"]));
    expect(m.textBody).toBe("Pears\ufffd\ufffd\ufffd\ufffd\nGr\u00fc\u00dfe\n");
    expect(m.damaged).toBe(false);
    // Beside broken bytes in one line nobody can tell them apart: the line keeps its gaps, and the note stands.
    const mixed = await read(letter(["Subject: Trip", "Content-Type: text/plain", "",
      "Pears" + utf8("\ufffd") + " aus Z\xfcrich"]));
    expect(mixed.textBody).toBe("Pears\ufffd aus Z\ufffdrich\n");
    expect(mixed.damaged).toBe(true);
  });
});

describe("a real cut is confused with a final accent", () => {
  const text = "Pears, plums and K\u00e4se from Z\u00fchrich";
  const lines = ["Subject: Pears", 'Content-Type: multipart/mixed; boundary="b"', "", "--b",
    "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", ""];

  it("base64 that stops in the middle shows the whole characters and says so", async () => {
    const cut = await read(letter([...lines, base64(text).slice(0, 26)], ""));
    expect(cut.textBody).toBe("Pears, plums and K");
    expect(cut.damaged).toBe(true);
  });

  it("the same payload whole, over a closing delimiter, stays intact and quiet", async () => {
    const whole = await read(letter([...lines, base64(text), "--b--"]));
    expect(whole.textBody).toBe(text);
    expect(whole.damaged).toBe(false);
    expect(whole.firstReading).toBeUndefined();
  });
});

describe("a damaged byte rereads a large PDF", () => {
  const padLine = "P".repeat(76);
  const withPad = (padLines: number): Buffer => letter([
    "Subject: Pears", 'Content-Type: multipart/mixed; boundary="b"', "",
    "--b", "Content-Type: text/plain; charset=utf-8", "", "Caf\xe9 au lait",
    "--b", "Content-Type: application/pdf", "",
    ...Array.from({ length: padLines }, () => padLine),
    "--b--",
  ]);
  const overTheLimit = withPad(14_000);
  const underTheLimit = withPad(4);

  it("the two letters straddle the recovery limit", () => {
    expect(underTheLimit.length < 1024 * 1024).toBe(true);
    expect(overTheLimit.length > 1024 * 1024).toBe(true);
  });

  it("over the limit: one parse, the gaps as they arrived", async () => {
    const [m, calls] = await countParses(overTheLimit);
    expect(calls).toBe(1);
    expect(m.textBody).toBe("Caf\ufffd au lait");
  });

  it("under the limit: a second parse repairs the line", async () => {
    const [m, calls] = await countParses(underTheLimit);
    expect(calls).toBe(2);
    expect(m.textBody).toBe("Caf\u00e9 au lait");
  });
});

describe("what each letter keeps and what it gives up", () => {
  const sentence = "Gr\xfc\xdfe aus Z\xfcrich, wir k\xf6nnen am Montag";

  it("a no-label latin1 sentence reads by its bytes and says nothing", async () => {
    const m = await read(letter(["Subject: Trip", "Content-Type: text/plain", "", sentence]));
    expect(m.textBody).toBe("Gr\u00fc\u00dfe aus Z\u00fcrich, wir k\u00f6nnen am Montag\n");
    expect(m.damaged).toBe(false);
  });

  it("an iso-8859-1 label reads right today and buys no second parse", async () => {
    const raw = letter(["Subject: Trip", "Content-Type: text/plain; charset=iso-8859-1", "", sentence]);
    const [m, calls] = await countParses(raw);
    const plain = await ordinary(raw);
    expect(m.textBody).toBe(plain.text);
    expect(calls).toBe(1);
    expect(m.damaged).toBe(false);
  });

  it("a right utf-8 label keeps exactly today's reading", async () => {
    const raw = letter(["Subject: Trip", "Content-Type: text/plain; charset=utf-8", "", utf8(sentence)]);
    const m = await read(raw);
    const plain = await ordinary(raw);
    expect(m.textBody).toBe(plain.text);
    expect(m.damaged).toBe(false);
  });

  it("a koi8-r sentence under no label keeps its gaps, invents no latin letters, and says so", async () => {
    const raw = letter(["Subject: Trip", "Content-Type: text/plain", "", "\xf0\xd2\xc9\xd7\xc5\xd4,\xcd\xc9\xd2"]);
    const m = await read(raw);
    const plain = await ordinary(raw);
    expect(m.textBody).toBe(plain.text);
    expect(m.textBody).not.toMatch(/[A-Za-z]{3}/);
    expect(m.damaged).toBe(true);
    expect(m.firstReading).toBeUndefined();
  });

  it("a gbk sentence under no label keeps its gaps, invents no letters, and says so", async () => {
    const raw = letter(["Subject: Trip", "Content-Type: text/plain", "", "\xc4\xe3\xba\xc3\xa3\xac\xca\xc0\xbd\xe7"]);
    const m = await read(raw);
    const plain = await ordinary(raw);
    expect(m.textBody).toBe(plain.text);
    expect(m.textBody).not.toMatch(/[A-Za-z]{3}/);
    expect(m.damaged).toBe(true);
  });

  it("a raw latin1 sender name is not rewritten", async () => {
    const raw = Buffer.from([
      "Message-ID: <pears@example.test>", "From: Ada \xe9 <ada@example.test>", "To: ben@example.test",
      "MIME-Version: 1.0", "Content-Type: text/plain", "", "hello",
    ].join("\r\n") + "\r\n", "latin1");
    const m = await read(raw);
    expect(m.from.name).toBe("Ada \ufffd");
    expect(m.from.address).toBe("ada@example.test");
    expect(m.textBody).toBe("hello\n");
    expect(m.damaged).toBe(false);
    expect(m.firstReading).toBeUndefined();
  });

  it("a file named with umlauts beside broken text keeps its name, size and hash", async () => {
    const m = await read(letter([
      "Subject: Trip", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain; charset=utf-8", "", "Caf\xe9 au lait",
      "--b", "Content-Type: application/pdf", "Content-Transfer-Encoding: base64",
      "Content-Disposition: attachment; filename*=iso-8859-1''voil%e0%a0%bb.pdf", "", "JVBERi0=",
      "--b--", "",
    ]));
    expect(m.attachments[0]?.filename).toBe("voil\u00e0\u00a0\u00bb.pdf");
    expect(m.attachments[0]?.sizeBytes).toBe(5);
    expect(m.attachments[0]?.contentSha256).toBe("38523c087796e5d5dd1cf9bad1fb026781a838dd9dd2cf8af58b9f6502a46778");
  });
});

describe("an accent stands beside plain letters, or nothing is guessed", () => {
  const unlabelled = (text: string): Buffer =>
    Buffer.from(`From: Ada <ada@example.test>\r\nMessage-ID: <pears@example.test>\r\nSubject: Pears\r\n\r\n${text}\r\n`, "latin1");
  const shifted = (text: string, first: number, last: number, to: number): string =>
    [...text].map((c) => {
      const at = c.codePointAt(0)!;
      return at >= first && at <= last ? String.fromCharCode(at - first + to) : c;
    }).join("");
  const cyrillic = (text: string): string => shifted(text, 0x410, 0x44f, 0xc0);
  const greek = (text: string): string => shifted(text, 0x391, 0x3ce, 0xc1);

  it.each([
    ["short words beside a latin name", cyrillic("iPhone \u043d\u0430 \u0434\u043e\r\n\u041f\u0440\u0438\u0432\u0435\u0442")],
    ["short words alone", cyrillic("Order \u0434\u043e 5 \u043d\u0430")],
    ["greek", greek("Total \u03b3\u03b9\u03b1 \u03c4\u03bf")],
  ])("another alphabet keeps its gaps and never shows invented letters: %s", async (_, text) => {
    const m = await normalizeMime(unlabelled(text));
    expect(m.textBody).toContain("\ufffd");
    expect(m.textBody).not.toMatch(/[\u00c0-\u024f]/);
    expect(arrivedDamaged(m.headers)).toBe(true);
    expect(m.firstReading).toBeUndefined();
  });

  it.each([
    ["a greeting alone on its line", "Gr\xfc\xdfe\r\nZ\xfcrich", "Gr\u00fc\u00dfe\nZ\u00fcrich"],
    ["a short word alone on its line", "f\xfcr\r\nDanke f\xfcr alles", "f\u00fcr\nDanke f\u00fcr alles"],
    ["one letter that is a word", "Merci, il est l\xe0 pour vous, \xe0 midi", "Merci, il est l\u00e0 pour vous, \u00e0 midi"],
    ["italian", "Grazie, il caff\xe8 \xe8 per te, che bont\xe0", "Grazie, il caff\u00e8 \u00e8 per te, che bont\u00e0"],
    ["signs a letter holds", "Nach \xa7 5 bei 20 \xb0C, geht\xb4s? \xabJa\xbb \xa9 Ada", "Nach \u00a7 5 bei 20 \u00b0C, geht\u00b4s? \u00abJa\u00bb \u00a9 Ada"],
    ["signs between words", "Preis 5 \x80, \x84Birne\x93", "Preis 5 \u20ac, \u201eBirne\u201c"],
  ])("a western letter is read whole: %s", async (_, text, read) => {
    const m = await normalizeMime(unlabelled(text));
    expect(m.textBody.trim()).toBe(read);
    expect(arrivedDamaged(m.headers)).toBe(false);
  });

  it.each([
    ["a room in polish is no price", "Please use room \xa3120", "Please use room \ufffd120"],
    ["a currency in polish is no small three", "Cena wynosi 30 z\xb3.", "Cena wynosi 30 z\ufffd."],
    ["turkish", "Yar\xfdn toplant\xfd var.", "Yar\ufffdn toplant\ufffd var."],
    ["one letter of another alphabet under a plain line", "Hello\r\n\xdf", "Hello\n\ufffd"],
    ["polish above a french quote", "Dzi\xeakuj\xea bardzo.\r\n> Merci pour votre aide.", "Dzi\ufffdkuj\ufffd bardzo.\n> Merci pour votre aide."],
    ["cyrillic above a spanish quote", "PDF \xe8 ZIP\r\n> Gracias por esta carta.", "PDF \ufffd ZIP\n> Gracias por esta carta."],
    ["two halves of a chinese character", "\xb6\x7d\xb7\x7c abc", "\ufffd}\ufffd| abc"],
    ["one chinese character after a latin word", "Re: \xa6n", "Re: \ufffdn"],
    ["polish", "Dzi\xeakuj\xea bardzo", "Dzi\ufffdkuj\ufffd bardzo"],
  ])("a byte that is another letter elsewhere stays a gap with the note: %s", async (_, text, kept) => {
    const m = await normalizeMime(unlabelled(text));
    expect(m.textBody.trim()).toBe(kept);
    expect(arrivedDamaged(m.headers)).toBe(true);
  });

  it("only a real declaration names a charset, and never over characters that already read", async () => {
    const html = (first: string): Buffer => Buffer.from(
      `From: Ada <ada@example.test>\r\nMessage-ID: <pears@example.test>\r\nContent-Type: text/html\r\n\r\n${first}<p>Pay 20 \xe2\x82\xac</p>\r\n<p>Caf\xe9 au lait</p>\r\n`, "latin1");
    for (const first of ["<meta data-charset=windows-1251>", '<meta name="note" content="charset=windows-1251">', "<meta charset=windows-1251>"]) {
      const m = await normalizeMime(html(first));
      expect(m.htmlBody, first).toContain("Pay 20 \u20ac");
      expect(m.htmlBody, first).toContain("Caf\u00e9 au lait");
    }
  });

  it("whole base64 without its padding loses no letter", async () => {
    const bare = Buffer.from("Caf\xe9", "latin1").toString("base64").replace(/=+$/, "");
    const m = await normalizeMime(Buffer.from([
      "From: Ada <ada@example.test>", "Message-ID: <pears@example.test>", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain", "Content-Transfer-Encoding: base64", "", bare, "--b--", "",
    ].join("\r\n"), "latin1"));
    expect(m.textBody.trim()).toBe("Caf\u00e9");
  });

  it.each([
    ["quotation marks without end", "\xab\xbb".repeat(400_000)],
    ["one long word of accents", "abc " + "\xe9".repeat(800_000)],
    ["accents beside plain letters", "a\xe9".repeat(400_000)],
    ["a short line again and again", "abc\xe9\r\n".repeat(130_000)],
  ])("no line holds up the other letters: %s", async (_, text) => {
    const start = performance.now();
    await normalizeMime(unlabelled(text));
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 20_000);
});
