import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { messageFingerprint, verifiesLegacyIdentity } from "../src/identity.js";
import { DAMAGED, arrivedDamaged, normalizeMime } from "../src/mime.js";
import { effectForDestination, evaluateRules, type Rule } from "../src/rules.js";

/** One letter from its lines; a `\x81` in a line is that byte on the wire. No Date: the identity reads none. */
const letter = (lines: string[], end = "\r\n"): Buffer => Buffer.from([
  "Message-ID: <pears@example.test>", "From: Ada <ada@example.test>", "To: ben@example.test",
  "MIME-Version: 1.0", ...lines,
].join("\r\n") + end, "latin1");

const read = async (raw: Buffer) => {
  const m = await normalizeMime(raw);
  return { ...m, damaged: arrivedDamaged(m.headers) };
};

describe("lost delimiter hides the pears", () => {
  const parts = [
    "Content-Type: text/plain; charset=utf-8", "", "Pears and plums",
    "--b", "Content-Type: text/html; charset=utf-8", "", "<p>Pears and plums</p>",
  ];

  const cases: [string, string, string[]][] = [
    ["names no delimiter", "multipart/alternative", ["", "--b", ...parts, "--b--"]],
    ["names one that never comes", 'multipart/alternative; boundary="c"', ["", "--b", ...parts, "--b--"]],
    ["has no part at all", "multipart/mixed", ["", "Pears and plums"]],
  ];
  it.each(cases)("a multipart that %s keeps its words and says so", async (_, type, body) => {
    const m = await read(letter(["Subject: Pears", `Content-Type: ${type}`, ...body]));
    expect(m.textBody.trim()).toBe("Pears and plums");
    expect(m.damaged).toBe(true);
  });

  it("html that stops inside a link is damage; the whole letter beside it is not", async () => {
    const cut = await read(letter(["Subject: Pears", "Content-Type: text/html", "", '<p>Pears</p><a href="https://example.te']));
    expect([cut.textBody.trim(), cut.damaged]).toEqual(["Pears", true]);
    const whole = await read(letter(["Subject: Pears", "Content-Type: text/html", "", '<p>Pears</p><a href="https://example.test">x</a>']));
    expect(whole.damaged).toBe(false);
  });

  it("says nothing of an empty letter, of an empty multipart, or of a part left open at a clean end", async () => {
    const quiet = [
      ["Content-Type: text/plain", "", ""],
      ['Content-Type: multipart/mixed; boundary="b"', "", "--b--"],
      ['Content-Type: multipart/mixed; boundary="b"', "", "--b", "Content-Type: text/html", "", "<html><body><p>Pears"],
    ];
    for (const lines of quiet) {
      expect((await read(letter(["Subject: Pears", ...lines]))).damaged, lines.join("|")).toBe(false);
    }
  });

  it("a sender's own damaged fields are not the fact, and the map keeps its null prototype", async () => {
    for (const forged of [
      ["X-Note:: damaged", ":damaged: 1"],
      ["Damaged: 1"],
      ["X-Note:: damaged", "Damaged: 1", ":damaged: 1"],
    ]) {
      const m = await read(letter(["Subject: Pears", ...forged, "Content-Type: text/plain", "", "Pears"]));
      expect(Object.getPrototypeOf(m.headers), forged.join("|")).toBeNull();
      expect(Object.hasOwn(m.headers, DAMAGED), forged.join("|")).toBe(false);
      expect(m.damaged, forged.join("|")).toBe(false);
    }
  });

  it("an inherited marker is not an own one", () => {
    expect(arrivedDamaged(Object.create({ [DAMAGED]: ["1"] }))).toBe(false);
    expect(arrivedDamaged(null)).toBe(false);
    expect(arrivedDamaged(undefined)).toBe(false);
  });

  it("a multipart with a preamble and a file keeps its body and file, without a note", async () => {
    const m = await read(letter([
      "Subject: Pears", 'Content-Type: multipart/mixed; boundary="b"', "",
      "This is a multipart message in MIME format.",
      "--b", "Content-Type: text/plain; charset=utf-8", "", "Pears and plums",
      "--b", "Content-Type: application/octet-stream", 'Content-Disposition: attachment; filename="list.bin"', "", "data",
      "--b--",
    ]));
    expect(m.textBody.trim()).toBe("Pears and plums");
    expect(m.attachments.map((a) => a.filename)).toEqual(["list.bin"]);
    expect(m.damaged).toBe(false);
  });
});

describe("recovery changes the stored key", () => {
  it("keeps the first reading's identity while showing its words", async () => {
    const m = await normalizeMime(letter(["Subject: Pears", "Content-Type: multipart/mixed", "", "Pears"]));
    const first = m.firstReading;
    expect(first, "the recovery must name what it replaced").toBeDefined();
    expect(first!.textBody).toBe("");
    expect(m.textBody.trim()).toBe("Pears");
    // The envelope is the first reading's: no address, name, subject or file comes from the candidate.
    expect(m.canonical).toEqual(first!.canonical);
    expect(m.subject).toBe(first!.subject);
    expect(m.from).toEqual(first!.from);
    expect(m.to).toEqual(first!.to);
    expect(m.cc).toEqual(first!.cc);
    expect(messageFingerprint({ ...m, date: new Date(0) })).toBe(messageFingerprint({ ...first!, date: new Date(0) }));
    const stored = {
      messageIdHeader: first!.canonical.messageIdHeader,
      bodyHash: first!.canonical.bodyHash,
      subject: first!.subject,
      fromAddress: first!.from.address,
    };
    expect(verifiesLegacyIdentity(stored, m)).toBe(true);
    expect(verifiesLegacyIdentity({ ...stored, fromAddress: "stranger@example.test" }, m)).toBe(false);
    expect(verifiesLegacyIdentity({ ...stored, subject: "Another" }, m)).toBe(false);
  });
});

describe("a big file buys another parse", () => {
  // The count seam and its restoration follow mime-parse-settles.test.ts: the prototype carries a
  // synthetic top-level header no child ever holds, so only the root's header calls are counted.
  const require_ = createRequire(import.meta.url);
  const { MailParser } = require_("mailparser") as { MailParser: { prototype: Record<string, unknown> } };
  const proto = MailParser.prototype as Record<string, (...a: unknown[]) => unknown>;
  const originalHeaders = proto.processHeaders!;
  const MARKER = "x-root-marker";

  const counted = (looseLines: number): Buffer => Buffer.from([
    "Message-ID: <counted@example.test>", "From: Ada <ada@example.test>", "Subject: counted",
    "X-Root-Marker: 1", "Content-Type: multipart/mixed", "",
    ...Array.from({ length: looseLines }, () => "Pears and plums"),
    "",
  ].join("\r\n"), "latin1");

  it("a small loose multipart is parsed twice and its words come back", async () => {
    let calls = 0;
    proto.processHeaders = function (...args: unknown[]): unknown {
      const lines = args[0] as Array<{ key: string }>;
      if (lines.some((l) => l.key === MARKER)) calls++;
      return originalHeaders.apply(this, args);
    };
    try {
      const m = await normalizeMime(counted(4));
      expect(calls).toBe(2);
      // The four loose lines, joined: words only, never the raw MIME around them.
      expect(m.textBody.trim()).toBe(["Pears and plums", "Pears and plums", "Pears and plums", "Pears and plums"].join("\n"));
      expect(m.firstReading).toBeDefined();
      expect(arrivedDamaged(m.headers)).toBe(true);
    } finally {
      proto.processHeaders = originalHeaders;
    }
  });

  it("a loose multipart over the recovery limit buys no second parse, and no raw MIME comes back", async () => {
    let calls = 0;
    proto.processHeaders = function (...args: unknown[]): unknown {
      const lines = args[0] as Array<{ key: string }>;
      if (lines.some((l) => l.key === MARKER)) calls++;
      return originalHeaders.apply(this, args);
    };
    try {
      // 65 thousand lines is over a megabyte of loose text: past both the recovery limit and the keep.
      const m = await normalizeMime(counted(65_000));
      expect(calls).toBe(1);
      expect(m.textBody).toBe("");
      expect(m.firstReading).toBeUndefined();
      expect(arrivedDamaged(m.headers)).toBe(true);
    } finally {
      proto.processHeaders = originalHeaders;
    }
  });

  it("a second root call that throws leaves the first message with its note", async () => {
    let calls = 0;
    proto.processHeaders = function (...args: unknown[]): unknown {
      const lines = args[0] as Array<{ key: string }>;
      if (lines.some((l) => l.key === MARKER)) {
        calls++;
        if (calls === 2) throw new TypeError("injected: the second root call threw");
      }
      return originalHeaders.apply(this, args);
    };
    try {
      const m = await normalizeMime(counted(4));
      expect(calls).toBe(2);
      expect(m.textBody).toBe("");
      expect(m.firstReading).toBeUndefined();
      expect(arrivedDamaged(m.headers)).toBe(true);
    } finally {
      proto.processHeaders = originalHeaders;
    }
  });
});

describe("words, not a dump", () => {
  // The count seam and its restoration follow mime-parse-settles.test.ts: the prototype's header
  // step is counted by the letter's own Message-ID, which stands in no child's headers.
  const require_ = createRequire(import.meta.url);
  const { MailParser } = require_("mailparser") as { MailParser: { prototype: Record<string, unknown> } };
  const proto = MailParser.prototype as Record<string, (...a: unknown[]) => unknown>;
  const originalHeaders = proto.processHeaders!;

  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ" + "abcdefghijklmnopqrstuvwxyz0123456789+/";
  const dump = (length: number): string => {
    const chars = Array.from({ length }, (_, i) => alphabet[i % alphabet.length]);
    const lines: string[] = [];
    for (let start = 0; start < chars.length; start += 76) lines.push(chars.slice(start, start + 76).join(""));
    return lines.join("\r\n");
  };

  it("a base64 dump is a file's dump, not words", async () => {
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", dump(3000)]));
    expect(m.textBody).toBe("");
    expect(m.damaged).toBe(true);
  });

  it("the same dump under a part's header lines stays a file's dump", async () => {
    const m = await read(letter([
      'Content-Type: multipart/mixed; boundary="x"', "",
      "Content-Type: application/pdf", "Content-Transfer-Encoding: base64", "", dump(3000),
    ]));
    expect(m.textBody).toBe("");
    expect(m.attachments).toEqual([]);
    expect(m.damaged).toBe(true);
  });

  it("html source is not words", async () => {
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", "<html><body><p>Hello <b>Ben</b></p></body></html>"]));
    expect(m.textBody).toBe("");
    expect(m.htmlBody).toBeNull();
    expect(m.damaged).toBe(true);
  });

  it("binary bytes are not words", async () => {
    const bytes = Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 91) % 256));
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", bytes.toString("latin1")]));
    expect(m.textBody).toBe("");
    expect(m.damaged).toBe(true);
  });

  it("the usual sentence over a closing delimiter is an ordinary empty letter", async () => {
    let parses = 0;
    proto.processHeaders = function (...args: unknown[]): unknown {
      const lines = args[0] as Array<{ key: string }>;
      if (lines.some((l) => l.key === "message-id")) parses++;
      return originalHeaders.apply(this, args);
    };
    try {
      const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "",
        "This is a multi-part message in MIME format.", "", "--x--"]));
      expect(m.textBody).toBe("");
      expect(m.damaged).toBe(false);
      expect(parses).toBe(1);
    } finally {
      proto.processHeaders = originalHeaders;
    }
  });

  it("the sentence stands out and the words beside it are kept", async () => {
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "",
      "This is a multi-part message in MIME format.", "", "Pears and plums"]));
    expect(m.textBody.trim()).toBe("Pears and plums");
    expect(m.damaged).toBe(true);
  });

  it("latin1 words keep their gaps", async () => {
    const words = "Gr\xfc\xdfe aus Z\xfc" + "rich und viele gute W\xfcnsche";
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", words]));
    // The bytes are latin1; read as utf8 they leave a gap for every byte utf8 cannot read.
    expect(m.textBody).toBe("Gr\ufffd\ufffd" + "e aus Z\ufffd" + "rich und viele gute W\ufffd" + "nsche");
    expect(m.damaged).toBe(true);
  });

  it("a good multipart with the sentence above its parts is ordinary", async () => {
    let parses = 0;
    proto.processHeaders = function (...args: unknown[]): unknown {
      const lines = args[0] as Array<{ key: string }>;
      if (lines.some((l) => l.key === "message-id")) parses++;
      return originalHeaders.apply(this, args);
    };
    try {
      const m = await read(letter([
        'Content-Type: multipart/mixed; boundary="x"', "",
        "This is a multi-part message in MIME format.",
        "--x", "Content-Type: text/plain; charset=utf-8", "", "Hello Ben",
        "--x--",
      ]));
      expect(m.textBody.trim()).toBe("Hello Ben");
      expect(m.damaged).toBe(false);
      expect(parses).toBe(1);
    } finally {
      proto.processHeaders = originalHeaders;
    }
  });
});

describe("a second parse reads by one delimiter or by none", () => {
  // A rule that claims the sender's mail only when its body says "Go ahead": with no body the term
  // is satisfied by nothing (fail-closed), so the rule must not match.
  const goAheadRule: Rule = {
    id: "r", kind: "sender", match: "ada@example.test", destination: "INBOX",
    effect: effectForDestination("INBOX"), priority: 0, provenance: "manual", enabled: true,
    subjectContains: null, bodyContains: "Go ahead",
  };
  const rulesSeeNoBodyWords = (msg: Awaited<ReturnType<typeof read>>): void => {
    const decision = evaluateRules({
      msg, rules: [goAheadRule], ownAddresses: new Set<string>(),
      knownSenders: { addresses: new Set<string>(), inferred: new Set<string>(), lists: new Map() },
      auth: "unauthenticated", ohboxPolicy: "people_and_replied", identity: null,
    });
    expect(decision.matchedRuleId).toBeNull();
  };

  it("two delimiters that each open a part leave the body empty and say so", async () => {
    const m = await read(letter([
      'Content-Type: multipart/mixed; boundary="x"', "",
      "--b", "Content-Type: text/plain", "", "Go ahead.", "--b--",
      "--c", "Content-Type: text/plain", "", "Cancelled.", "--c--",
    ]));
    expect(m.textBody).toBe("");
    expect(m.damaged).toBe(true);
    rulesSeeNoBodyWords(m);
  });

  it("a preamble with words of its own and two delimiters leave the body empty", async () => {
    const m = await read(letter([
      'Content-Type: multipart/mixed; boundary="x"', "",
      "Cancelled. Old notice below.",
      "--b", "Content-Type: text/plain", "", "Go ahead.", "--b--",
      "--c", "Content-Type: text/plain", "", "Cancelled.", "--c--",
    ]));
    expect(m.textBody).toBe("");
    expect(m.damaged).toBe(true);
    rulesSeeNoBodyWords(m);
  });

  it("a letter whose header names x and whose parts use b and close is read as today", async () => {
    const m = await read(letter([
      'Content-Type: multipart/mixed; boundary="x"', "",
      "--b", "Content-Type: text/plain; charset=utf-8", "", "Go ahead.", "--b--",
    ]));
    expect(m.textBody.trim()).toBe("Go ahead.");
  });
});

describe("the sender's own lines are not delimiters", () => {
  it("an option line that begins with two dashes is kept", async () => {
    const m = await read(letter([
      'Content-Type: multipart/mixed; boundary="x"', "",
      "Use the following option:", "--dry-run", "Then start.",
    ]));
    expect(m.textBody.trim()).toBe(["Use the following option:", "--dry-run", "Then start."].join("\n"));
    expect(m.damaged).toBe(true);
  });

  it("the declared closing line goes and the option beside it stays", async () => {
    const m = await read(letter([
      'Content-Type: multipart/mixed; boundary="x"', "",
      "Use the following option:", "--dry-run", "Then start.", "--x--",
    ]));
    expect(m.textBody.trim()).toBe(["Use the following option:", "--dry-run", "Then start."].join("\n"));
    expect(m.damaged).toBe(true);
  });
});

describe("a line of open tags does not slow the parse down", () => {
  it("the parse of sixteen thousand stays near four thousand and under two hundred milliseconds", async () => {
    const medianOfFive = async (times: number): Promise<number> => {
      const raw = letter(['Content-Type: multipart/mixed; boundary="x"', "", "<p ".repeat(times)]);
      const samples: number[] = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        await normalizeMime(raw);
        samples.push(performance.now() - start);
      }
      return samples.sort((a, b) => a - b)[2]!;
    };
    const small = await medianOfFive(4000);
    const large = await medianOfFive(16000);
    expect(large).toBeLessThanOrEqual(8 * small);
    expect(small).toBeLessThan(200);
    expect(large).toBeLessThan(200);
  }, 60_000);
});

describe("a file and a tag and a gap are not words", () => {
  it("a run of undecodable bytes is one gap, not a thousand solid characters", async () => {
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", "\xff".repeat(1000)]));
    expect(m.textBody).toBe("");
    expect(m.damaged).toBe(true);
  });

  it("a heading and an image tag are html, not words", async () => {
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", '<h1>News</h1><img src="cid:abc">']));
    expect(m.textBody).toBe("");
    expect(m.damaged).toBe(true);
  });

  it("a file's opening bytes in base64 are a file, not words", async () => {
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", "JVBERi0xLjQKJeLjz9MKMSAwIG9iago="]));
    expect(m.textBody).toBe("");
    expect(m.damaged).toBe(true);
  });

  it("a less-than sign and an address in angle brackets stay readable", async () => {
    const m = await read(letter(['Content-Type: multipart/mixed; boundary="x"', "", "Is 3 < 4, Ada <ada@example.test>?"]));
    expect(m.textBody.trim()).toBe("Is 3 < 4, Ada <ada@example.test>?");
    expect(m.damaged).toBe(true);
  });
});

describe("what stands around the parts is judged when the letter is whole", () => {
  const head = 'From: Ada <ada@example.test>\r\nMessage-ID: <around@example.test>\r\nSubject: Pears\r\nContent-Type: multipart/mixed; boundary="x"\r\n\r\n';

  it("a large ordinary letter with the usual sentence above its parts, or words of its program, has no note", async () => {
    const file = "QUJD".repeat(19) + "\r\n";
    const long = "Your program does not show parts.\r\n".repeat(2000);
    for (const above of ["This is a multi-part message in MIME format.", "Your program does not show parts.", long]) {
      const raw = `${head}${above}\r\n--x\r\nContent-Type: text/plain\r\n\r\nHello Ben\r\n--x\r\n`
        + 'Content-Type: application/octet-stream; name="plan.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n'
        + file.repeat(16_000) + "--x--\r\n";
      const letter = await normalizeMime(raw);
      expect(letter.textBody.trim()).toBe("Hello Ben");
      expect(letter.attachments).toHaveLength(1);
      expect(arrivedDamaged(letter.headers), above.slice(0, 60)).toBe(false);
    }
  });

  it("words after the one part's end keep the letter as it came: nobody reads half of it", async () => {
    const part = "--b\r\nContent-Type: text/plain\r\n\r\nGo ahead.\r\n--b--\r\n";
    for (const after of ["--c\r\n\r\nCancelled.\r\n--c--\r\n", "Cancelled.\r\n"]) {
      const letter = await normalizeMime(head + part + after);
      expect(letter.textBody, after).toBe("");
      expect(arrivedDamaged(letter.headers)).toBe(true);
    }
    // The first line that closes ends it, however often the token comes again.
    for (const after of ["Cancelled.\r\n--b--\r\n", "--b\r\nContent-Type: text/plain\r\n\r\nCancelled.\r\n--b--\r\n"]) {
      const letter = await normalizeMime(head + part + after);
      expect(letter.textBody, after).toBe("");
      expect(arrivedDamaged(letter.headers)).toBe(true);
    }
    // Two parts before the one closing line are one whole message.
    const both = await normalizeMime(head + part.replace("--b--\r\n", "") + part.replace("Go ahead.", "Cancelled."));
    expect(both.textBody).toMatch(/Go ahead\.[\s\S]*Cancelled\./);
    const whole = await normalizeMime(head + part + "\r\n");
    expect(whole.textBody.trim()).toBe("Go ahead.");
  });

  it("a header of the letter that looks like a delimiter opens nothing, and a closing line with blanks closes nothing", async () => {
    const opened = head.replace("Content-Type:", "--field:\r\nContent-Type:")
      + "Cancelled. Old notice below.\r\n--field:\r\nContent-Type: text/plain\r\n\r\nGo ahead.\r\n--field:--\r\n";
    const padded = head + "--b\r\nContent-Type: text/plain\r\n\r\nGo ahead.\r\n--b--  \r\n";
    for (const raw of [opened, padded]) {
      const letter = await normalizeMime(raw);
      expect(letter.textBody).toBe("");
      expect(arrivedDamaged(letter.headers)).toBe(true);
    }
  });
});
