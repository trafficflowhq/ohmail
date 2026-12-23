/** @vitest-environment jsdom */
/**
 * EVERY WORD THAT WAS COPIED STANDS IN THE LETTER. Whatever a page, a document or another mail is built of, the words
 * a person copied are in the letter after the paste, in their order and apart from each other, and nothing else is.
 *
 * The words before are read off the copied markup alone, by a rule of this file and not of the editor: text of two
 * boxes, cells or lines is two words, text side by side in one line is as it stands.
 */
import { Editor } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import { EXTENSIONS } from "../../src/write/editor/schema.js";
import { PasteAsLines } from "../../src/write/editor/paste.js";

const APART =
  "address,article,aside,blockquote,br,caption,center,dd,details,div,dl,dt,fieldset,figcaption,figure,footer,form," +
  "h1,h2,h3,h4,h5,h6,header,hgroup,hr,legend,li,main,nav,ol,p,pre,section,summary,table,td,th,tr,ul," +
  '[style*="display: block"],[style*="display:block"],[style*="flex"] > *,[style*="inline-block"]';

function copiedWords(html: string): string[] {
  const part = /^(?:<html><body>\s*<!--StartFragment-->)?<t[dr]/.test(html) ? `<table>${html}</table>` : html;
  const { body } = new DOMParser().parseFromString(part, "text/html");
  for (const el of Array.from(body.querySelectorAll("script,style,title,template"))) el.remove();
  for (const el of Array.from(body.querySelectorAll(APART))) {
    el.before(" ");
    el.after(" ");
  }
  return (body.textContent ?? "").split(/[\s\u00a0]+/).filter(Boolean);
}

const editor = new Editor({
  element: document.createElement("div"),
  extensions: [...EXTENSIONS, PasteAsLines],
});
function pasted(html: string): Editor {
  editor.commands.clearContent();
  const clipboardData = { getData: (kind: string) => (kind === "text/html" ? html : "") };
  editor.view.pasteHTML(
    html,
    Object.assign(new Event("paste"), { clipboardData }) as unknown as ClipboardEvent,
  );
  return editor;
}
const wordsOf = (letter: Editor): string[] =>
  letter
    .getText({ blockSeparator: "\n" })
    .split(/[\s\u00a0]+/)
    .filter(Boolean);

const GOOGLE_LINE = 'dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"';
const COPIED: Record<string, string> = {
  "a page of a mountain hut: one paragraph between two headings":
    '<meta charset="utf-8"><h1 style="color: rgb(0, 0, 0)">Hut</h1><p style="color: rgb(0, 0, 0)">Book the beds by phone before Friday.</p>' +
    '<h2>Prices</h2><ul><li>Breakfast</li><li>Tea</li></ul><p style="color: rgb(0, 0, 0)">CHF 35 for one night.</p>',
  "a single styled paragraph": '<p style="color: red">The hut is closed on 24 December.</p>',
  "a single styled box": '<div style="font-size: 14px">Bring <b>warm</b> clothes.</div>',
  "lists in lists":
    '<ul><li style="margin: 0">Food<ul><li><p style="color: red">Bread</p></li><li>Cheese<ol><li>Gruyère</li></ol></li></ul></li><li>Drinks</li></ul>',
  "a list whose inner list stands beside its items":
    "<ul><li>One</li><ul><li>Two</li></ul><li>Three</li></ul>",
  "a table with a heading row":
    "<table><caption>Offer</caption><thead><tr><th>Item</th><th>Price</th></tr></thead><tbody><tr><td>Oak</td><td>1200</td></tr></tbody></table>",
  "a part of a table": "<tr><td>Beds</td><td>12</td></tr><tr><td>Price</td><td>CHF 35</td></tr>",
  "cells that hold lines of their own":
    "<table><tr><td><p>Monday</p><p>Arrival</p></td><td><ul><li>Soup</li><li>Bread</li></ul></td></tr></table>",
  "a term and what it means":
    "<dl><dt>Open</dt><dd>June</dd><dt>Closed</dt><dt>Winter</dt><dd>December</dd></dl>",
  "boxes with names the editor does not know":
    "<nav>Home</nav><main>Welcome<p>Text</p></main><center>Middle</center><center>Below</center>" +
    "<details open><summary>More</summary>Opened by hand</details><fieldset><legend>Name</legend>Tom</fieldset>",
  "boxes made of other elements":
    '<span style="display: block">First</span><span style="display: block">Second</span>' +
    '<div style="display: flex"><span>Item</span><span>Price</span></div>' +
    '<a href="https://example.com/a" style="display: inline-block">Home</a><a href="https://example.com/b" style="display: inline-block">About</a>',
  "a box beside plain words":
    '<p><span>Item</span><span style="display:inline-block">Price</span></p><p><b>Beds</b><i style="display: inline-block">12</i></p>',
  "a part of a table as the clipboard frames it":
    "<html><body>\n<!--StartFragment--><tr><td>Beds</td><td>12</td></tr><tr><td>Price</td><td>CHF 35</td></tr><!--EndFragment-->\n</body></html>",
  "a card that is one link":
    '<a href="https://example.com/hut"><div>Title</div><div style="color: red">Below it</div></a>',
  "a picture with its line":
    '<figure><img src="x.png" alt=""><figcaption>The hut in June</figcaption></figure><p>After</p>',
  Word:
    "<html><head><style>p.MsoNormal{margin:0cm;font-size:11pt}</style></head><body lang=DE><!--StartFragment-->" +
    "<h1 style='margin-top:12pt'>Angebot<o:p></o:p></h1><p class=MsoNormal style='margin-bottom:8pt'>Guten Tag<o:p></o:p></p>" +
    "<table class=MsoTableGrid border=1><tr><td width=100 style='padding:0cm'><p class=MsoNormal><b>Tisch<o:p></o:p></b></p></td>" +
    "<td><p class=MsoNormal align=right>1'200.00<o:p></o:p></p></td></tr></table>" +
    "<p class=MsoListParagraph style='text-indent:-18.0pt'><![if !supportLists]><span>1.<span>&nbsp;&nbsp;</span></span><![endif]>Eiche<o:p></o:p></p>" +
    "<!--EndFragment--></body></html>",
  "Google Docs":
    `<meta charset='utf-8'><b style="font-weight:normal;" id="docs-internal-guid-1"><h2 ${GOOGLE_LINE}><span>Plan</span></h2><p ${GOOGLE_LINE}><span style="color:#000">Only line</span></p>` +
    `<ul style="margin-top:0"><li dir="ltr"><p ${GOOGLE_LINE} role="presentation"><span>Point</span></p></li></ul>` +
    `<div dir="ltr"><table><tbody><tr><td><p ${GOOGLE_LINE}><span>Cell</span></p></td><td><p ${GOOGLE_LINE}><span>Two</span></p></td></tr></tbody></table></div><br></b>`,
  "a sheet":
    '<google-sheets-html-origin><style>td {border: 1px solid #ccc;}</style><table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0"><colgroup><col width="100"/><col/></colgroup>' +
    '<tbody><tr style="height:21px;"><td style="font-weight:bold;">Total</td><td></td><td style="text-align:right;">99</td></tr><tr><td>Two<br/>lines</td><td>5</td></tr></tbody></table>',
  "a mail in Outlook":
    '<div class="elementToProof" style="font-family: Aptos; color: rgb(0, 0, 0);">Hello Tom,</div><div class="elementToProof"><br></div>' +
    '<table><tbody><tr><td><table><tbody><tr><td><b>Anna</b></td></tr><tr><td>Sales</td></tr></tbody></table></td><td><img src="cid:a"></td></tr></tbody></table>',
  "a mail in a web mailer":
    '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Monday Anna wrote:<br></div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex"><div dir="ltr"><div>Line one</div><div style="color:blue">Line two</div></div></blockquote></div>',
  "text from right to left":
    '<h3 dir="rtl">מחיר</h3><p dir="rtl" style="text-align: right">שלום לכולם</p><ul dir="rtl"><li>אחד</li></ul><table dir="rtl"><tr><td>السعر</td><td>٣٥</td></tr></table>',
  "marks inside words and code":
    "<p>un<b>believ</b>able and x<sup>2</sup></p><pre>let a = 1;\n  a += 1;</pre><p style='margin:0'>end</p>",
};

describe("a paste keeps every word", () => {
  it.each(Object.entries(COPIED))("%s", (_name, html) => {
    const words = copiedWords(html);
    expect(words.length).toBeGreaterThan(1);
    expect(wordsOf(pasted(html))).toEqual(words);
  });

  it("a row of a table is a line of its own, its cells apart, and what was bold stays bold", () => {
    const html = pasted(
      '<p>Our offer</p><table><tr><th style="font-weight: bold">Item</th><th>Price</th></tr><tr><td><p>Oak</p></td><td>1200</td></tr></table>',
    ).getHTML();
    expect(html).toBe(
      "<p>Our offer<br><br><strong>Item</strong>&nbsp;&nbsp; Price<br>Oak&nbsp;&nbsp; 1200</p>",
    );
  });

  it("keeps the address of a link the page draws as a box, and the letters of a word drawn one by one", () => {
    const letters = [..."Hut"].map((c) => `<span style="display: inline-block">${c}</span>`).join("");
    expect(
      pasted(
        `<a href="https://example.com/a" style="display: block; color: red">Rooms</a><p>The ${letters}</p>`,
      ).getHTML(),
    ).toMatch(/^<p><a [^>]*href="https:\/\/example\.com\/a"[^>]*>Rooms<\/a><br><br>The Hut<\/p>$/);
  });

  it("leaves no empty lines where a paragraph holds boxes", () => {
    const box = (word: string) => `<span style="display: block">${word}</span>`;
    expect(pasted(`<p>Before</p><p>${box("One")}${box("Two")}</p><p>After</p>`).getHTML()).toBe(
      "<p>Before<br><br>One<br>Two<br><br>After</p>",
    );
  });

  /* Chromium's clipboard carries text the page never showed: whatever has a place in the page, seen or not. */
  it.each([
    '<p style="display: none">secret</p>',
    '<p style="color: red; visibility: hidden">secret</p>',
    "<p hidden>secret</p>",
    '<script style="display: block">secret()</script>',
    '<style style="display: block">secret { color: red }</style>',
    "<template><p>secret</p></template><noscript>secret</noscript>",
    '<div style="height: 0px; overflow: hidden"><p style="color: red">secret</p></div>',
    '<span style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0px, 0px, 0px, 0px)">secret</span>',
    '<div style="position: absolute; left: -9999px">secret</div>',
    '<span style="font-size: 0px; color: red">secret</span>',
    '<div style="font: 0/0 a">secret</div>',
    '<div style="position: absolute; left: -9999px; width: 300px">secret</div>',
    '<div style="text-indent: -9999px">secret</div>',
    "<details><summary>More</summary>secret</details>",
  ])("leaves out what the page does not show: %s", (html) => {
    const letter = pasted(`<h2>Hut</h2>${html}<p style="color: red">Open in June.</p>`).getText();
    expect(letter).not.toContain("secret");
    expect(letter).toMatch(/Hut[^]*Open in June\.$/);
  });

  /* A title cut off with three dots, a card, a button: styles that look like hiding on boxes the page draws. */
  it.each([
    [
      "a cell cut off at its edge",
      '<table><tr><td style="max-width: 0px; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">Summer party</td><td>09:41</td></tr></table>',
    ],
    [
      "a title cut off in a row",
      '<div style="display: flex"><div style="flex: 1 1 0%; width: 0px; overflow: hidden; text-overflow: ellipsis">Summer party</div><div>09:41</div></div>',
    ],
    [
      "a card of a fixed shape",
      '<div style="height: 0px; padding-bottom: 20%; overflow: hidden"><p>Summer party</p></div>',
    ],
    [
      "a box with a least height",
      '<div style="height: 0px; min-height: 20px; overflow: hidden">Summer party</div>',
    ],
    [
      "a box that fills a column",
      '<div style="flex: 1 1 0%; height: 0px; overflow: hidden">Summer party</div>',
    ],
    [
      "a cell of no height",
      '<table><tr><td style="height: 0px; overflow: hidden">Summer party</td></tr></table>',
    ],
    [
      "words of a line, which have no height",
      '<p>Our <span style="height: 0px; overflow: hidden">party</span></p>',
    ],
    [
      "a size stated with the type",
      '<div style="font-size: 0px"><span style="font: 700 16px/1.2 sans-serif">Summer party</span></div>',
    ],
    [
      "a button in a box without a text size",
      '<div style="font-size: 0px"><button>Summer party</button></div>',
    ],
    ["what is marked hidden and drawn", '<div hidden style="display: flex">Summer party</div>'],
    ["what only one mail program hides", '<div style="mso-hide: all">Summer party</div>'],
    [
      "a picture row at its second picture",
      '<div style="position: absolute; left: -1920px">Summer party</div>',
    ],
    [
      "a wide box in the middle",
      '<div style="position: absolute; left: -9999px; right: -9999px; margin: auto">Summer party</div>',
    ],
    [
      "a window that opens out of a closed box",
      '<div style="position: relative; height: 0px; overflow: hidden"><div style="position: fixed">Summer party</div></div>',
    ],
    [
      "the lower half of a box",
      '<p style="position: absolute; clip-path: inset(50% 0px 0px)">Summer party</p>',
    ],
  ])("keeps what the page shows: %s", (_name, html) => {
    const words = copiedWords(html);
    expect(words.length).toBeGreaterThan(1);
    expect(wordsOf(pasted(`<h2>Hut</h2>${html}`))).toEqual(["Hut", ...words]);
  });

  it("keeps what a hidden box shows after all", () => {
    const html = '<div style="visibility: hidden">secret<span style="visibility: visible">shown</span></div>';
    expect(wordsOf(pasted(`<p>Hut</p>${html}`))).toEqual(["Hut", "shown"]);
    expect(wordsOf(pasted('<ul style="font-size: 0"><li style="font-size: 14px">Tea</li></ul>'))).toEqual([
      "Tea",
    ]);
  });

  it("lets nothing in that the letter does not allow", () => {
    const html = pasted(
      '<table onclick="x()"><tr><td><script>x()</script><style>p{}</style><a href="javascript:x()">one</a></td>' +
        '<td><img src="x" onerror="x()"><iframe src="https://example.com"></iframe>two</td></tr></table>' +
        '<center onclick="x()" style="display:block;background:url(https://example.com/p.gif)"><form action="https://example.com"><input value="x">three</form></center>' +
        '<nav><a href="data:text/html,x" style="display:block">four</a><svg onload="x()"></svg></nav>',
    ).getHTML();
    expect(html).toBe("<p>one&nbsp;&nbsp; two<br><br>three<br><br>four</p>");
  });
});
