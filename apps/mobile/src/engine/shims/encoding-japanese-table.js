"use strict";

/**
 * encoding-japanese's `src/encoding-table.js` over iconv-lite's EUC-JP. The library ships its two tables from Unicode
 * to JIS and builds the way back from them, which is the way every letter is read; iconv-lite carries the same rows for
 * EUC-JP, and this artifact needs those anyway. So the rows ship once (about 250 KB), and the tables are built at the
 * first Japanese letter instead of at load. The bundle test compares every row with the real tables.
 */
const iconv = require("iconv-lite");

/** A character's UTF-8 bytes read as one number, the key of both tables. */
function utf8Key(code) {
  if (code < 0x80) return code;
  if (code < 0x800) return 0xc080 | ((code >> 6) << 8) | (code & 0x3f);
  return 0xe08080 | ((code >> 12) << 16) | (((code >> 6) & 0x3f) << 8) | (code & 0x3f);
}

/** The 94 by 94 plane behind `lead`, decoded in one call with a line feed after each cell; the first cell of a character counts. */
function plane(lead) {
  const cells = [];
  const bytes = [];
  for (let row = 0x21; row <= 0x7e; row++) {
    for (let cell = 0x21; cell <= 0x7e; cell++) {
      cells.push((row << 8) | cell);
      bytes.push(...lead, row | 0x80, cell | 0x80, 0x0a);
    }
  }
  const table = {};
  iconv.decode(Buffer.from(bytes), "euc-jp").split("\n").forEach((char, i) => {
    if (i >= cells.length || char.length !== 1 || char === "\ufffd") return;
    const key = utf8Key(char.charCodeAt(0));
    if (!Object.hasOwn(table, key)) table[key] = cells[i];
  });
  return table;
}

function jis() {
  const table = plane([]);
  for (let code = 0xff61; code <= 0xff9f; code++) table[utf8Key(code)] = code - 0xff40; // half-width kana
  table[utf8Key(0x00ac)] = 0x224c;
  table[utf8Key(0x2016)] = 0x2142;
  return table;
}

function jisx0212() {
  const table = plane([0x8f]);
  delete table[utf8Key(0xff5e)];
  table[0x7e] = 0x2237;
  return table;
}

let toJis = null;
let toJisx0212 = null;

module.exports = {
  get UTF8_TO_JIS_TABLE() {
    return (toJis ??= jis());
  },
  get UTF8_TO_JISX0212_TABLE() {
    return (toJisx0212 ??= jisx0212());
  },
  // Four signs that Windows writes from another character: minus, wave dash, cent, pound. For writing only.
  UTF8_TO_JIS_ALIAS_TABLE: { 0xc2a2: 0x2171, 0xc2a3: 0x2172, 0xe28892: 0x215d, 0xe3809c: 0x2141 },
  // Filled by the library's own `config.js` from the two above.
  JIS_TO_UTF8_TABLE: null,
  JISX0212_TO_UTF8_TABLE: null,
};
