import { expect, it } from "vitest";
import { normalizeMime, snippetOfText } from "@trafficflow/core/mail";

const document = [
  "<!DOCTYPE html><!-- tracking --><html><head><title>Internal</title>",
  "<style>p { color: red; }</style></head><body>",
  "<script>hidden()</script><p>Parcel&nbsp; &amp;   label</p><p>Ready&#33;</p></body></html>",
].join("");
const visible = "Parcel & label Ready!";

async function preview(type: string, body: string, encoding = "8bit") {
  const headers = [
    "From: dispatch@parcel.example",
    "Subject: Delivery update",
    "MIME-Version: 1.0",
    ...(type ? [`Content-Type: ${type}; charset=utf-8`] : []),
    `Content-Transfer-Encoding: ${encoding}`,
  ];
  const mail = await normalizeMime([...headers, "", body].join("\r\n"));
  return snippetOfText(mail.textBody, mail.htmlBody);
}

it("reads the same words in an HTML letter, a mislabeled document and a letter without a content type", async () => {
  for (const type of ["text/plain", "", "text/html"]) {
    expect.soft(await preview(type, document), type || "missing type").toBe(visible);
  }
});

it("reads HTML after transfer decoding, even when the part claims to be text", async () => {
  for (const type of ["text/plain", "text/html"]) {
    expect.soft(await preview(type, document.replace("Parcel", "=50arcel"), "quoted-printable")).toBe(visible);
    expect.soft(await preview(type, Buffer.from(document).toString("base64"), "base64")).toBe(visible);
  }
});

it("finds the body before shortening the preview", async () => {
  const long = document.replace("p { color: red; }", ".banner { display: block; }".repeat(400));
  for (const type of ["text/plain", "text/html"]) {
    expect.soft(await preview(type, long)).toBe(visible);
  }
});

it("distinguishes markup from comparisons, code and ordinary prose", () => {
  for (const text of ["a < b", "List<T> names", "Use <p>here</p>.", "const page = '<html></html>';", "Just text"]) {
    expect(snippetOfText(text)).toBe(text);
  }
  expect(snippetOfText("  First\n   second  ")).toBe("First second");
  expect(snippetOfText("<div>First<br>second</div>")).toBe("First second");
});

it("reads mail with an XML prolog and common leading HTML tags", () => {
  expect.soft(snippetOfText('<?xml version="1.0"?>\n' + document)).toBe(visible);
  for (const tag of ["meta", "link", "h1", "h2", "h3", "h4", "h5", "h6", "td", "tr", "o:p"]) {
    expect.soft(snippetOfText(`<${tag}>Ready &amp; waiting</${tag}>`)).toBe("Ready & waiting");
  }
});

it("keeps developer prose when markup extraction would hide everything", () => {
  for (const text of ["<!-- unterminated", "<style> blocks are stripped", "<title> should be short"]) {
    expect.soft(snippetOfText(text)).toBe(text);
  }
  expect(snippetOfText("<!doctype html><html><head><style>hidden")).toBe("");
});

it("shows a verification code as written and skips a separator row of symbols", () => {
  expect(snippetOfText("Dein Bestätigungscode lautet 482913. Er ist 10 Minuten gültig.")).toBe(
    "Dein Bestätigungscode lautet 482913. Er ist 10 Minuten gültig.",
  );
  expect(snippetOfText("****************************************\nDein Bestätigungscode\n\n482913\n")).toBe(
    "Dein Bestätigungscode 482913",
  );
  expect(snippetOfText("Dein Bestätigungscode\n* * * * * * * *\n482913\n=====\n")).toBe("Dein Bestätigungscode 482913");
  expect(snippetOfText("Paid with card **** 1234 — thanks")).toBe("Paid with card **** 1234 — thanks");
  expect(snippetOfText("**********")).toBe("**********");
});
