// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { MailGround, mailReader } from "../../src/mail/index.js";
import { letterBody } from "../states/reader-body-part.mjs";
import { letter, mountReader, WORDS } from "./support/mail.js";

beforeAll(letterBody.preload);
afterEach(cleanup);

const headers = ["From: Ada", "Sent: Monday", "Subject: The itinerary"];
const original = "Please take the morning train.";
const earlier = "The evening train was full.";
const note = "FYI";
const htmlLines = (lines: string[]) => lines.map((line) => `<div>${line}</div>`).join("");
const markers = [
  ["ohmail", "---------- Forwarded message ----------"],
  ["Gmail", "---------- Forwarded message ---------"],
  ["Apple Mail", "Begin forwarded message:"],
  ["Outlook headers", ""],
  ["Outlook separator", "-----Original Message-----"],
  ["German forward", "---------- Weitergeleitete Nachricht ---------"],
  ["German heading", "Weitergeleitete Nachricht:"],
  ["German original", "Ursprüngliche Nachricht"],
  ["German reply", "-----Ursprüngliche Nachricht-----"],
  ["quoted reply", "On Tuesday, Ada wrote:"],
];

function draw(text: string, html: string | null, subject = "Fwd: The itinerary") {
  const { body: _, ...row } = letter("sent-forward", { subject, folder: "Sent" });
  mountReader({
    letters: [row],
    open: row.id,
    words: WORDS.en,
    bodies: { [row.id]: { state: "ready", text, html } },
    host: { above: MailGround, reader: mailReader({ body: letterBody, look: "none" }) },
  });
}

function shown() {
  const body = document.querySelector("[data-read-body]")!;
  const frame = body.querySelector("iframe")?.getAttribute("srcdoc") ?? "";
  return body.textContent + new DOMParser().parseFromString(frame, "text/html").body.textContent;
}

for (const [client, marker] of markers) {
  for (const format of ["text", "html", "html only"]) {
    it(`opens ${client} history one letter at a time in ${format}`, () => {
      const labels =
        client === "ohmail"
          ? ["From: Ada", ...(format === "html only" ? [] : ["Date: Monday"]), "Subject: The itinerary"]
          : client.startsWith("German")
            ? ["Von: Ada", "Gesendet: Montag", "Betreff: Reise"]
            : headers;
      const head = [marker, ...labels].filter(Boolean);
      const attribution = "On Monday, Sam wrote:";
      const reply = client === "quoted reply";
      const text = reply
        ? [note, marker, `> ${original}`, `> ${attribution}`, `>> ${earlier}`].join("\n")
        : [note, "", ...head, "", original, attribution, `> ${earlier}`].join("\n");
      const content = `<p>${original}</p><p>${attribution}</p><blockquote>${earlier}</blockquote>`;
      const block = htmlLines(head) + (client === "ohmail" ? `<blockquote>${content}</blockquote>` : content);
      const html = reply
        ? `<p>${note}</p><div>${marker}</div><blockquote>${content}</blockquote>`
        : client === "Apple Mail"
          ? `<p>${note}</p><div>${marker}</div><blockquote type="cite">${htmlLines(labels)}${content}</blockquote>`
          : client === "Gmail"
            ? `<div>${note}</div><div class="gmail_quote"><div class="gmail_attr">${marker}</div>${htmlLines(labels)}${content}</div>`
            : client === "Outlook headers"
              ? `<p>${note}</p><div id="divRplyFwdMsg">${labels.join("<br>")}</div>${content}`
              : `<div>${note}</div><br><br><hr>${block}`;
      draw(
        format === "html only" ? "" : text,
        format === "text" ? null : html,
        reply ? "Re: The itinerary" : client === "German reply" ? "AW: The itinerary" : undefined,
      );
      expect(shown()).toContain(note);
      expect(shown()).not.toContain(original);
      if (marker) expect(shown()).not.toContain(marker);
      fireEvent.click(screen.getByRole("button", { name: "Show quoted text" }));
      expect(shown()).toContain(original);
      expect(shown()).not.toContain(earlier);
      const close = screen.getByRole("button", { name: "Hide quoted text" });
      fireEvent.click(screen.getByRole("button", { name: "Show quoted text" }));
      expect(shown()).toContain(earlier);
      fireEvent.click(close);
      expect(shown()).toContain(note);
      expect(shown()).not.toContain(original);
      expect(screen.getByRole("button", { name: "Show quoted text" }).getAttribute("aria-expanded")).toBe(
        "false",
      );
    });
  }
}

it.each(["text", "html"])(
  "shows the whole unmarked %s letter after closing its marked neighbour",
  (format) => {
    const marker = "---------- Forwarded message ----------";
    draw([note, marker, original].join("\n"), format === "html" ? htmlLines([note, marker, original]) : null);
    expect(shown()).not.toContain(original);
    fireEvent.click(screen.getByRole("button", { name: "Show quoted text" }));
    expect(shown()).toContain(original);
    cleanup();
    draw(original, format === "html" ? `<p>${original}</p>` : null);
    expect(shown()).toContain(original);
    expect(screen.queryByRole("button", { name: "Show quoted text" })).toBeNull();
  },
);

const banner = "---------- Forwarded message ---------";
const example = ["From: Ada", "Date: Monday", "Subject: Example"];
const historyButton = () => screen.getByRole("button", { name: "Show quoted text" });

for (const format of ["text", "html"]) {
  function read(lines: string[], subject?: string, markup = htmlLines(lines)) {
    draw(lines.join("\n"), format === "html" ? markup : null, subject);
  }

  it(`keeps the pasted header and the rest of the sender's note above the real ${format} banner`, () => {
    const own = "Please keep this paragraph with the example.";
    read(["Here is the sample:", ...example, own, banner, ...headers, original]);
    expect(shown()).toContain(own);
    expect(shown()).toContain("Subject: Example");
    expect(shown()).not.toContain(original);
    fireEvent.click(historyButton());
    expect(shown()).toContain(original);
  });

  it(`keeps a pasted header visible in a ${format} forward with no banner`, () => {
    read(["Here is the sample:", ...example, original]);
    expect(shown()).toContain(original);
    expect(screen.queryByRole("button", { name: "Show quoted text" })).toBeNull();
  });

  it(`opens two consecutive ${format} banners one at a time`, () => {
    read([
      note,
      banner,
      "From: Sam",
      "Date: Tuesday",
      "Subject: Fwd: The itinerary",
      banner,
      ...headers,
      original,
    ]);
    expect(shown()).not.toContain("From: Sam");
    fireEvent.click(historyButton());
    expect(shown()).toContain("From: Sam");
    expect(shown()).not.toContain("From: Ada");
    expect(shown()).not.toContain(original);
    fireEvent.click(historyButton());
    expect(shown()).toContain(original);
  });

  it(`shows the enclosed sender's ${format} instructions after a phrase resembling an attribution`, () => {
    read([note, banner, ...headers, original, "On the box we wrote:", "Keep upright."]);
    fireEvent.click(historyButton());
    expect(shown()).toContain("On the box we wrote:");
    expect(shown()).toContain("Keep upright.");
    expect(screen.queryByRole("button", { name: "Show quoted text" })).toBeNull();
  });

  it(`preserves an isolated ${format} quotation without a reply introducer`, () => {
    read(
      [note, `> ${original}`],
      "A favourite passage",
      `<p>${note}</p><blockquote>${original}</blockquote>`,
    );
    expect(shown()).toContain(original);
    expect(screen.queryByRole("button", { name: "Show quoted text" })).toBeNull();
  });

  it(`shows a newsletter's bare ${format} header block`, () => {
    read(["Weekly news", ...example, original], "The newsletter");
    expect(shown()).toContain(original);
    expect(screen.queryByRole("button", { name: "Show quoted text" })).toBeNull();
  });
}

it.each(["Re: The itinerary", "Fwd: The itinerary"])(
  "opens nested Gmail quotes independently for %s",
  (subject) => {
    draw(
      "",
      `<p>${note}</p><div class="gmail_quote"><blockquote>${original}<blockquote>${earlier}</blockquote></blockquote></div>`,
      subject,
    );
    expect(shown()).not.toContain(original);
    fireEvent.click(historyButton());
    expect(shown()).toContain(original);
    expect(shown()).not.toContain(earlier);
    fireEvent.click(historyButton());
    expect(shown()).toContain(earlier);
  },
);

it("keeps a quoted example in the note above the forward banner", () => {
  const own = "This paragraph is still my note.";
  draw(
    "",
    `<p>Here is the example:</p><div class="gmail_quote">${htmlLines(headers)}</div><p>${own}</p>${htmlLines([banner, ...headers, original])}`,
  );
  expect(shown()).toContain(own);
  expect(shown()).not.toContain(original);
  fireEvent.click(historyButton());
  expect(shown()).toContain(original);
});
