import { describe, expect, it } from "vitest";
import { parseBounded, startParseBudget } from "../src/mime-parse.js";

/**
 * WHAT THE WALKS THROUGH A PLAIN MESSAGE SEE: a folded subject reads as its words, a text part
 * between binary files keeps its characters, and every attachment keeps its name, size and bytes,
 * in the order the wire listed them — through uneven base64 wraps and files of many sizes.
 */

const boundary = "mix-separator";

/** One read of the letter: a fresh budget, cleared either way. */
const read = async (raw: Buffer) => {
  const budget = startParseBudget();
  try {
    return await parseBounded(raw, { keepCidLinks: true, maxHtmlLengthToParse: 100000 }, budget);
  } finally {
    budget.clear();
  }
};

/** The seeded draw: restart at each seed, one new value of x per draw. */
const makeDraw = (seed: number) => {
  let x = seed;
  return (n: number): number => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return Math.floor((x / 4294967296) * n);
  };
};

/** Base64 split into lines of at most `width` characters. */
const wrap = (encoded: string, width: number): string => {
  const lines: string[] = [];
  for (let i = 0; i < encoded.length; i += width) lines.push(encoded.slice(i, i + width));
  return lines.join("\r\n");
};

/** One binary file as its part lines, base64 over base64, wrapped unevenly on purpose. */
const filePart = (filename: string, bytes: Buffer, width: number): string[] => [
  `--${boundary}`,
  "Content-Type: application/octet-stream",
  "Content-Transfer-Encoding: base64",
  `Content-Disposition: attachment; filename="${filename}"`,
  "",
  wrap(bytes.toString("base64"), width),
];

const textLines = [
  `--${boundary}`,
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Café",
];

/** The whole letter: the folded subject, then the files with the text part after `textAfter` of them. */
const buildMail = (files: string[][], textAfter: number): Buffer => {
  const lines: string[] = [
    "Subject: Travel",
    "\tnotes",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
  ];
  files.forEach((part, index) => {
    lines.push(...part);
    if (index + 1 === textAfter) lines.push(...textLines);
  });
  if (textAfter > files.length) lines.push(...textLines);
  lines.push(`--${boundary}--`, "");
  return Buffer.from(lines.join("\r\n"), "utf8");
};

const subjectWords = (subject: string | undefined): string =>
  (subject ?? "").replace(/\s+/g, " ").trim();

describe("a folded subject and files around a text part", () => {
  it("the fixed example keeps the subject words and the characters of the text part", async () => {
    const files = ["a.bin", "b.bin", "c.bin"].map(
      (name) => filePart(name, Buffer.from(name, "utf8"), 7),
    );
    const mail = await read(buildMail(files, 1));
    expect(subjectWords(mail.subject)).toBe("Travel notes");
    expect((mail.text ?? "").trim()).toBe("Café");
  });

  it("shuffled files in twelve draws keep every name, size and byte in wire order", async () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const draw = makeDraw(seed);
      let step = "build";
      try {
        const names = ["a.bin", "b.bin", "c.bin"];
        for (let i = names.length - 1; i > 0; i -= 1) {
          const j = draw(i + 1);
          [names[i], names[j]] = [names[j], names[i]];
        }
        const sizes = [1, 57, 4097];
        const originals = sizes.map((size) =>
          Buffer.from(Array.from({ length: size }, () => draw(256))),
        );
        const files = names.map((name, i) => filePart(name, originals[i], 1 + draw(19)));
        const textAfter = 1 + draw(2);
        const mail = await read(buildMail(files, textAfter));

        step = "subject";
        expect(subjectWords(mail.subject)).toBe("Travel notes");
        step = "text";
        expect((mail.text ?? "").trim()).toBe("Café");
        step = "wire order";
        expect(mail.attachments.map((a) => a.filename)).toEqual(names);
        step = "sizes and bytes";
        mail.attachments.forEach((a, i) => {
          expect(a.size).toBe(sizes[i]);
          expect(Buffer.isBuffer(a.content)).toBe(true);
          expect((a.content as Buffer).equals(originals[i])).toBe(true);
        });
      } catch (err) {
        throw new Error(`seed ${seed}, step "${step}": ${String(err)}`, { cause: err });
      }
    }
  });
});