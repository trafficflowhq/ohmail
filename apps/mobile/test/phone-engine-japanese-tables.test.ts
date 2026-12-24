/**
 * encoding-japanese ships two tables from Unicode to JIS and reads every Japanese letter by turning them round; the
 * phone's engine builds them from iconv-lite's EUC-JP instead (`shims/encoding-japanese-table.js`). This file finds
 * neither table in the artifact's graph, compares every row and every cell with the library's, and reads letters in
 * every encoding through a bundle built under the same table and through the workspace's parser.
 */
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildPhoneEngine, bundleProbe, REPO } from "../scripts/bundle-engine.mjs";

const require_ = createRequire(import.meta.url);
/** As the engine's mail parser resolves them, not as this app would. */
const ofParser = createRequire(createRequire(join(REPO, "packages", "core", "package.json")).resolve("mailparser"));

type Table = Record<string, number>;
type Tables = { UTF8_TO_JIS_TABLE: Table; UTF8_TO_JISX0212_TABLE: Table; UTF8_TO_JIS_ALIAS_TABLE: Table };
type Convert = (bytes: Uint8Array, options: { to: string; from: string; type: string }) => string;
type Parsed = { subject?: string; text?: string; textAsHtml?: string; html?: string | false; from?: { html?: string } };
type Parse<T> = (raw: T) => Promise<Parsed>;

let dir = "";
let phone: { tables: Tables; convert: Convert; parse: Parse<string> };
beforeAll(async () => {
  const probe = await bundleProbe(
    `import tables from ${JSON.stringify(join(REPO, "apps/mobile/src/engine/shims/encoding-japanese-table.js"))};\n`
    + "import japanese from \"encoding-japanese\";\nimport { simpleParser } from \"mailparser\";\n"
    + "export { tables };\nexport const convert = japanese.convert;\n"
    // As text: the bundle's `Buffer` is its own, and Node's would be read as a stream.
    + "export const parse = (raw: string) => simpleParser(Buffer.from(raw, \"base64\"));\n",
  );
  dir = probe.dir;
  // The one native require on these paths is the crypto module; Node's answers it.
  const Module = require_("node:module") as { _load(req: string, parent: unknown, isMain: boolean): unknown };
  const original = Module._load;
  Module._load = function load(request: string, parent: unknown, isMain: boolean): unknown {
    return request === "react-native-quick-crypto" ? require_("node:crypto") : original.call(this, request, parent, isMain);
  };
  try {
    phone = require_(probe.bundlePath) as typeof phone;
  } finally { Module._load = original; }
}, 120_000);
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

it("the artifact carries neither of the library's tables, and the shim", async () => {
  const { inputs } = await buildPhoneEngine({ write: false });
  expect(inputs.filter((p: string) => /encoding-japanese\/src\/(encoding-table|utf8-to-jis-table|utf8-to-jisx0212-table)\.js$/.test(p))).toEqual([]);
  expect(inputs.filter((p: string) => /shims\/encoding-japanese-table\.js$/.test(p))).toHaveLength(1);
  expect(inputs.some((p: string) => /encoding-japanese\/src\/encoding-convert\.js$/.test(p))).toBe(true);
}, 120_000);

describe("Japanese", () => {
  const real = ofParser("encoding-japanese") as { convert: Convert };

  it("both tables hold the library's rows, in its order", () => {
    const own = ofParser("encoding-japanese/src/encoding-table.js") as Tables;
    expect(Object.keys(own.UTF8_TO_JIS_TABLE).length).toBeGreaterThan(7000);
    expect(Object.keys(own.UTF8_TO_JISX0212_TABLE).length).toBeGreaterThan(6000);
    for (const name of ["UTF8_TO_JIS_TABLE", "UTF8_TO_JISX0212_TABLE", "UTF8_TO_JIS_ALIAS_TABLE"] as const) {
      expect(Object.entries(phone.tables[name]), name).toEqual(Object.entries(own[name]));
    }
  });

  it("every cell of every plane reads as the library reads it, in each form a letter comes in", () => {
    const cells = Array.from({ length: 94 * 94 }, (_, i) => [0x21 + Math.floor(i / 94), 0x21 + (i % 94)] as const);
    const kana = Array.from({ length: 63 }, (_, i) => 0x21 + i);
    const forms: Array<[string, number[]]> = [
      ["EUCJP", cells.flatMap(([r, c]) => [r | 0x80, c | 0x80, 0x0a])],
      ["EUCJP", cells.flatMap(([r, c]) => [0x8f, r | 0x80, c | 0x80, 0x0a])],
      ["EUCJP", kana.flatMap((k) => [0x8e, k | 0x80, 0x0a])],
      ["ISO-2022-JP", [0x1b, 0x24, 0x42, ...cells.flat(), 0x1b, 0x28, 0x42]],
      ["ISO-2022-JP", [0x1b, 0x24, 0x28, 0x44, ...cells.flat(), 0x1b, 0x28, 0x42]],
      ["ISO-2022-JP", [0x1b, 0x28, 0x49, ...kana, 0x1b, 0x28, 0x42]],
    ];
    for (const [from, bytes] of forms) {
      const options = { to: "UNICODE", from, type: "string" };
      const read = real.convert(Buffer.from(bytes), options);
      expect(read.length).toBeGreaterThan(60);
      expect(phone.convert(Buffer.from(bytes), options)).toBe(read);
    }
  });
});

describe("a letter in every encoding reads as the workspace's parser reads it", () => {
  const parse = (ofParser("mailparser") as { simpleParser: Parse<Buffer> }).simpleParser;
  const iconv = ofParser("iconv-lite") as { encode(text: string, charset: string): Buffer };
  const japanese = ofParser("encoding-japanese") as { convert(text: string, o: { to: string; from: string; type: string }): number[] };
  const jis = (text: string) => Buffer.from(japanese.convert(text, { to: "JIS", from: "UNICODE", type: "array" }));
  const WESTERN = "Grüße, déjà vu, señor – 5 € <b> & \"x\" https://example.test/a?b=1";
  const JAPANESE = "日本語の手紙です。株式会社〜 ①②Ⅲ ㈱ ｶﾀｶﾅ 髙 https://example.test/日本";
  const LETTERS: Array<[charset: string, text: string, bytes?: Buffer]> = [
    ["iso-2022-jp", JAPANESE, jis(JAPANESE)], ["euc-jp", JAPANESE], ["shift_jis", JAPANESE], ["windows-31j", JAPANESE],
    ["gb2312", "简体中文邮件，您好。"], ["gbk", "简体中文與繁體"], ["gb18030", "简体中文 𠀀 €"], ["big5", "繁體中文信件，您好。"],
    ["euc-kr", "한국어 편지입니다."], ["ks_c_5601-1987", "한국어 편지입니다."], ["koi8-r", "Привет, письмо"], ["koi8-u", "Привіт, лист"],
    ["windows-1250", "Zażółć gęślą jaźń"], ["windows-1251", "Привет, письмо"], ["windows-1252", WESTERN], ["windows-1253", "Καλημέρα"],
    ["windows-1254", "İstanbul'dan selam"], ["windows-1255", "שלום"], ["windows-1256", "مرحبا"], ["windows-1257", "Ąžuolas"],
    ["windows-1258", "Vi\u00eat"], ["windows-874", "สวัสดี"], ["tis-620", "สวัสดี"], ["iso-8859-1", "Grüße, señor"], ["iso-8859-2", "Zażółć"],
    ["iso-8859-5", "Привет"], ["iso-8859-7", "Καλημέρα"], ["iso-8859-8", "שלום"], ["iso-8859-9", "İstanbul"], ["iso-8859-15", "5 €"],
    ["utf-7", "Grüße"], ["utf-16le", WESTERN], ["utf-16be", WESTERN], ["utf-8", `${WESTERN} ${JAPANESE} 한 😀`], ["x-unknown", "plain"],
  ];
  for (const [charset, text, given] of LETTERS) {
    it(charset, async () => {
      const bytes = given ?? (charset === "x-unknown" ? Buffer.from(text) : iconv.encode(text, charset));
      const word = `=?${charset}?B?${bytes.toString("base64")}?=`;
      const part = (type: string, body: Buffer) => `--b\r\nContent-Type: ${type}; charset=${charset}\r\nContent-Transfer-Encoding: base64\r\n\r\n${body.toString("base64")}\r\n`;
      const head = `From: ${word} <a@example.test>\r\nTo: b@example.test\r\nSubject: ${word}\r\nMIME-Version: 1.0\r\n`;
      const letters = [
        Buffer.concat([Buffer.from(`${head}Content-Type: text/plain; charset=${charset}\r\nContent-Transfer-Encoding: 8bit\r\n\r\n`), bytes, Buffer.from("\r\n")]),
        Buffer.from(`${head}Content-Type: multipart/mixed; boundary=b\r\n\r\n${part("text/plain", bytes)}${part("text/html", bytes)}--b--\r\n`),
      ];
      for (const raw of letters) {
        const [want, got] = [await parse(raw), await phone.parse(raw.toString("base64"))];
        const facts = (p: Parsed) => ({ subject: p.subject, text: p.text, textAsHtml: p.textAsHtml, html: p.html, from: p.from?.html });
        expect(facts(got)).toEqual(facts(want));
        if (charset !== "x-unknown") expect(want.subject).toContain([...text][0]!);
      }
    });
  }
});
