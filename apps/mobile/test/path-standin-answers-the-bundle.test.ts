/**
 * THE PHONE'S `path` ANSWERS WHAT THE BUNDLED LIBRARIES ASK IT. It refused every call once, and the
 * mail splitter asks it for the type of an attachment that names none, inside a timer, where no
 * reader's error handling sees a throw: the app closed on such a letter. The letter is read through
 * the artifact's own bundler and substitutions; the calls are read out of the artifact itself.
 */
import { createRequire } from "node:module";
import { rmSync } from "node:fs";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";

import { REPO, buildPhoneEngine, bundleProbe } from "../scripts/bundle-engine.mjs";

const require_ = createRequire(import.meta.url);
type Members = Record<string, (...args: unknown[]) => unknown>;
const standIn = require_("../src/engine/shims/node-path.js") as Members;
const node = posix as unknown as Members;

/** The plain library, the copy the engine reads with. */
const { simpleParser } = createRequire(join(REPO, "packages", "core", "package.json"))("mailparser") as {
  simpleParser(raw: string): Promise<Pick<Read, "attachments">>;
};

type Read = {
  subject: string;
  textBody: string;
  from: { name: string | null; address: string };
  to: { name: string | null; address: string }[];
  cc: { name: string | null; address: string }[];
  headers: Record<string, string[]>;
  attachments: { filename: string | null; contentType: string }[];
};

/** The phone's reader of one letter — from its text, or from its base64 when the switch is on — or the error that escaped it. */
async function onThePhone(raw: string, base64 = false): Promise<Read> {
  const probe = await bundleProbe(
    `import { normalizeMime as read } from ${JSON.stringify(join(REPO, "packages", "core", "src", "mime.ts"))};\n`
    + "export function answer(raw: string, base64?: boolean): unknown {\n"
    + '  return read(base64 === true ? Buffer.from(raw, "base64") : raw);\n'
    + "}\n",
  );
  const Module = require_("node:module") as { _load(req: string, parent: unknown, isMain: boolean): unknown };
  const original = Module._load;
  Module._load = function load(request: string, parent: unknown, isMain: boolean): unknown {
    return original.call(this, request === "react-native-quick-crypto" ? "node:crypto" : request, parent, isMain);
  };
  let phone: { answer(raw: string, base64?: boolean): Promise<Read> };
  try { phone = require_(probe.bundlePath) as typeof phone; } finally {
    Module._load = original;
    rmSync(probe.dir, { recursive: true, force: true });
  }
  const before = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  let escape: (err: Error) => void = () => undefined;
  const escaped = new Promise<never>((_, reject) => { escape = (err) => reject(new Error(`escaped the reader: ${err.message}`)); });
  process.on("uncaughtException", escape);
  try { return await Promise.race([phone.answer(raw, base64), escaped]); } finally {
    process.removeListener("uncaughtException", escape);
    for (const l of before) process.on("uncaughtException", l);
  }
}

/** A letter whose files say their names and never their types. */
const letter = (...names: string[]): string => [
  "From: a@example.test", "To: b@example.test", "Subject: scan", "MIME-Version: 1.0",
  "Content-Type: multipart/mixed; boundary=b", "", "--b", "Content-Type: text/plain", "", "hello",
  ...names.flatMap((name) => ["--b", `Content-Disposition: attachment; filename="${name}"`,
    "Content-Transfer-Encoding: base64", "", "JVBERi0="]),
  "--b--", "",
].join("\r\n");

describe("a letter with a file that names no type", () => {
  it("is read whole on the phone, its files named and typed as the plain library types them", async () => {
    const raw = letter("scan.pdf", "photo.JPG", "archive.tar.gz", "notes", ".hidden", "a/b.txt");
    const read = await onThePhone(raw);
    expect(read).toMatchObject({ subject: "scan", textBody: expect.stringContaining("hello") });
    expect(read.attachments[0]).toMatchObject({ filename: "scan.pdf", contentType: "application/pdf" });
    const files = (m: Pick<Read, "attachments">) => m.attachments.map((a) => [a.filename, a.contentType]);
    expect(files(read)).toEqual(files(await simpleParser(raw)));
  }, 60_000);
});

describe("phone changes a valid name or author on repair", () => {
  it("reads the French letter's four fields off the bundled bytes", async () => {
    const raw = [
      "Message-ID: <pears@example.test>", "From: Ada <ada@example.test>", "To: ben@example.test",
      "MIME-Version: 1.0", "Subject: Trip", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain; charset=utf-8", "", "Caf\xe9 au lait",
      "--b", "Content-Type: application/pdf", "Content-Transfer-Encoding: base64",
      "Content-Disposition: attachment; filename*=iso-8859-1''voil%e0%a0%bb.pdf", "", "JVBERi0=",
      "--b--", "",
    ].join("\r\n");
    const read = await onThePhone(Buffer.from(raw, "latin1").toString("base64"), true);
    expect(read.subject).toBe("Trip");
    expect(read.from).toEqual({ name: "Ada", address: "ada@example.test" });
    expect(read.textBody).toBe("Caf\u00e9 au lait");
    expect(read.attachments[0]?.filename).toBe("voil\u00e0\u00a0\u00bb.pdf");
  }, 60_000);

  it("keeps the quoted gbk letter's envelope, author among them", async () => {
    const broken = '"a\x81\\" <oak@bank.test>, " <elm@evil.test>';
    const raw = [
      `From: ${broken}`, "To: Oak <leaf@example.test>, Pine <cone@example.test>",
      "Cc: Fir <twig@example.test>, Ash <seed@example.test>", "Subject: hello",
      "Message-ID: <elm-letter@example.test>", "Content-Type: text/plain; charset=gbk", "", "hello",
    ].join("\r\n");
    const read = await onThePhone(Buffer.from(raw, "latin1").toString("base64"), true);
    expect(read.from.address).toBe("elm@evil.test");
    expect(read.subject).toBe("hello");
    expect(read.to.map((a) => a.address)).toEqual(["leaf@example.test", "cone@example.test"]);
    expect(read.cc.map((a) => a.address)).toEqual(["twig@example.test", "seed@example.test"]);
    expect(read.headers["from"]).toEqual([broken]);
  }, 60_000);
});

describe("the stand-in for `path`", () => {
  it("has every member the artifact reads", async () => {
    const { text } = await buildPhoneEngine({ write: false });
    const read = new Map<string, string>();
    for (const section of text.split(/^(?=\/\/ \S)/m)) {
      const file = section.slice(3, section.indexOf("\n"));
      for (const [, name] of section.matchAll(/(\w+) = (?:__toESM\()?require_node_path\(\)/g)) {
        for (const [, member] of section.matchAll(new RegExp(`\\b${name}\\.(\\w+)`, "g"))) read.set(member!, file);
      }
      expect(section, `${file} takes members of path apart; read them here`).not.toMatch(/\} = require_node_path\(\)/);
    }
    expect([...read.keys()], "the splitter's own call is among them").toContain("parse");
    expect([...read].filter(([member]) => !Object.hasOwn(standIn, member))).toEqual([]);
  }, 60_000);

  it("answers what Node answers, for names a letter can carry and for paths", () => {
    const names = [
      "", ".", "..", "...", "scan.pdf", "photo.JPG", "archive.tar.gz", ".hidden", ".hidden.txt", "ends.", "no-ending",
      "a b (1).pdf", "R\u00e9sum\u00e9.docx", "\u5831\u544a.xlsx", "C:\\Scans\\scan.pdf", "a.PDF?x=1", "a%2Fb.txt", "constructor", "__proto__.js",
      "/", "//", "//a", "a/", "a//", "a//b.txt", "/a/b.c", "/a/b.c/", "../a.b", "a/../b", "a/../..", "./a", "/../a", "a/./b/../c.txt/",
    ];
    for (const a of names) {
      for (const member of ["basename", "dirname", "extname", "isAbsolute", "normalize", "parse"]) {
        expect(standIn[member]!(a), `${member} ${a}`).toEqual(node[member]!(a));
      }
      // Node answers "/" for a path of slashes and a suffix (and "." as the ending of "/.."): no file has such a name.
      if (!/^\/+$/.test(a)) expect(standIn.basename!(a, ".pdf"), a).toBe(node.basename!(a, ".pdf"));
      for (const b of names) expect(standIn.join!(a, b), `join ${a} ${b}`).toBe(node.join!(a, b));
    }
    expect([standIn.sep, standIn.delimiter]).toEqual([posix.sep, posix.delimiter]);
    for (const bad of [undefined, null, 1]) expect(() => standIn.parse!(bad)).toThrow(TypeError);
  });
});
