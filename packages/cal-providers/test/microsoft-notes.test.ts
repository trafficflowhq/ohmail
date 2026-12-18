import { intlZones, MAX_LINE_CHARS } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { previewWhereTooLong, recordOf } from "../src/microsoft/convert.js";
import { bodyReplaceable, onlyParagraphs, sameNotes } from "../src/microsoft/notes.js";

/** The frame Exchange puts around a body that was written as text. */
const fromText = (inner: string) =>
  '<html>\r\n<head>\r\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8">\r\n<meta name="Generator" content="Microsoft Exchange Server">\r\n<!-- converted from text -->\r\n<style><!-- .EmailQuote { margin-left: 1pt; padding-left: 4pt; border-left: #800000 2px solid; } --></style></head>\r\n<body>\r\n<font size="2"><span style="font-size:11pt;"><div class="PlainText">' +
  inner +
  "</div></span></font>\r\n</body>\r\n</html>\r\n";

it.each([
  ["no markup at all", ""],
  ["words alone", "Bring gloves &amp; an apron"],
  ["paragraphs and breaks", "<p>First</p><P>Second<br>Third<BR/></P><div>Fourth</div>"],
  [
    "the frame of a page",
    '<html lang="en">\r\n<head>\r\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8">\r\n</head>\r\n<body>\r\nDoes late morning work for you?\r\n</body>\r\n</html>\r\n',
  ],
  [
    "an attribute of the frame that holds a closing sign",
    '<html><head><meta content="a>b"></head><body><p>Text</p></body></html>',
  ],
  ["text Exchange converted", fromText("Line one<br>\r\nLine two")],
])("takes %s for nothing but paragraphs", (_what, markup) => {
  expect(onlyParagraphs(markup)).toBe(true);
});

it.each([
  ["a link", '<p><a href="https://pottery.example/">Sheet</a></p>'],
  [
    "a link inside text Exchange converted",
    fromText('See <a href="https://pottery.example/">https://pottery.example/</a>'),
  ],
  ["a picture", '<img src="cid:plan.png">'],
  ["a table", "<table><tr><td>Cone</td></tr></table>"],
  ["a list", "<ol><li>Bisque</li></ol>"],
  ["bold, italic, underlined words", "<p><b>a</b></p>"],
  ["a heading", "<h1>Kiln</h1>"],
  ["a styled paragraph", '<p style="color:red">Hot</p>'],
  ["a paragraph of a class", '<div class="WordSection1">Hot</div>'],
  ["a body with a direction", '<html><body dir="rtl"><p>Text</p></body></html>'],
  ["a span outside converted text", "<p><span>Text</span></p>"],
  [
    "a wrapper before the body of converted text",
    '<!-- converted from text --><span style="color:red">Text</span>',
  ],
  [
    "a style sheet of its own",
    "<html><head><style>p{color:red}</style></head><body><p>Text</p></body></html>",
  ],
  ["a style sheet in the body of converted text", fromText("Text<style>div{color:red}</style>")],
  ["a comment", "<p>Text</p><!-- more -->"],
  ["a comment in the body of converted text", fromText("Text<!-- more -->")],
  ["a comment that never ends", "<!-- converted from text --><!-- open"],
  ["a script", "<script>go()</script>"],
  ["a declaration", "<!DOCTYPE html><html><body>Text</body></html>"],
  ["an office program's tag", "<p>Text<o:p></o:p></p>"],
  ["a tag that never ends", "<p>Text</p><p"],
  ["a quote that never ends", '<html><head><meta content="open></head><body>Text</body></html>'],
  ["a bare opening sign", "1 < 2"],
])("does not take %s for it", (_what, markup) => {
  expect(onlyParagraphs(markup)).toBe(false);
});

const plain = {
  isOnlineMeeting: false,
  hasAttachments: false,
  onlineMeeting: null,
  body: { contentType: "html", content: "<p>Text</p>" },
};
it("replaces a body only of an event that says it is no meeting and has no attachments", () => {
  expect(bodyReplaceable(plain)).toBe(true);
  expect(bodyReplaceable({ ...plain, body: { contentType: "text", content: "<b>not markup</b>" } })).toBe(
    true,
  );
  expect(bodyReplaceable({ ...plain, body: { contentType: "HTML", content: "" } })).toBe(true);
  for (const other of [
    { isOnlineMeeting: true },
    { hasAttachments: true },
    // An answer that does not say is not one to decide from.
    { isOnlineMeeting: undefined },
    { hasAttachments: undefined },
    { onlineMeeting: { joinUrl: "https://meet.example/1" } },
    { onlineMeetingUrl: "https://meet.example/1" },
    { body: null },
    { body: { contentType: "html" } },
    { body: { contentType: "rtf", content: "Text" } },
    { body: { contentType: "text", content: "Join https://TEAMS.microsoft.com/l/meetup-join/1" } },
    { body: { contentType: "html", content: "<p>aka.ms/JoinTeamsMeeting</p>" } },
  ])
    expect(bodyReplaceable({ ...plain, ...other }), JSON.stringify(other)).toBe(false);
});

it("tells the same notes by their words, whatever ends their lines and trails them", () => {
  expect(sameNotes("a\r\nb\r\n", "a\nb")).toBe(true);
  expect(sameNotes(null, "")).toBe(true);
  expect(sameNotes(undefined, null)).toBe(true);
  expect(sameNotes("a\nb", "a b")).toBe(false);
  expect(sameNotes(" a", "a")).toBe(false);
});

it("reads an event whose text is longer than a line may be by its preview, as it was read in markup", () => {
  const raw = {
    id: "evt-long",
    type: "singleInstance",
    iCalUId: "long@pottery.example",
    subject: "Long",
    bodyPreview: "The first words",
    body: { contentType: "text", content: "w".repeat(MAX_LINE_CHARS + 1) },
    start: { dateTime: "2026-11-17 09:00:00".replace(" ", "T"), timeZone: "UTC" },
    end: { dateTime: "2026-11-17 10:00:00".replace(" ", "T"), timeZone: "UTC" },
  };
  const zones = intlZones();
  expect(recordOf(raw, zones, 0)).toMatchObject({ kind: "left", left: { reason: "line_too_long" } });
  expect(recordOf(previewWhereTooLong(raw), zones, 0)).toMatchObject({
    kind: "item",
    item: { kind: "upsert", event: { description: "The first words" } },
  });
  // A text that fits is kept whole, and a body in markup is not touched.
  const fits = { ...raw, body: { contentType: "text", content: "Whole" } };
  expect(previewWhereTooLong(fits)).toBe(fits);
  const markup = { ...raw, body: { contentType: "html", content: "w".repeat(MAX_LINE_CHARS + 1) } };
  expect(previewWhereTooLong(markup)).toBe(markup);
});
