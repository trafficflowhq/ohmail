/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Message } from "@ohmail/ui/mail";
import { letter, mountReader } from "./support/mail.js";

const SUBJECT = "Invoice 4821";
const OPEN_LETTER = '.rd-letter[aria-current="true"] .oh-message';

afterEach(cleanup);

describe("the letter's subject on a printed page", () => {
  it("a single letter with the default setting carries its subject for the print", async () => {
    mountReader({ letters: [letter("s1", { subject: SUBJECT })], open: "s1" });
    // The subject lives only in the column's heading, which the print rule hides; the article must carry it.
    await waitFor(() => {
      const article = document.querySelector(OPEN_LETTER);
      if (!article) throw new Error("the open letter is not on the page");
      expect(article.getAttribute("data-print-subject"), "the article names the subject for the print").toBe(
        SUBJECT,
      );
    });
    expect(screen.queryAllByRole("heading", { level: 2 }).length, "one heading on screen").toBe(1);
  });

  it("the print rule in the sheet's css draws the carried subject", () => {
    // Read from the root the test runs in: the rule is checked as source, without a browser.
    const css = readFileSync(resolve(process.cwd(), "packages/ui/src/mail/Reading/message.css"), "utf8");
    const printed = css.slice(css.indexOf("@media print"));
    expect(printed).toContain(".oh-message[data-print-subject]::before");
    expect(printed).toContain("display: block");
    expect(printed).toContain("content: attr(data-print-subject)");
    expect(printed).toContain("overflow-wrap: anywhere");
  });

  it("a letter that shows its heading on screen carries no print subject", () => {
    const { container } = render(
      <Message head={null} subject={SUBJECT} printSubject={SUBJECT}>
        The text of the letter.
      </Message>,
    );
    expect(container.querySelectorAll(".oh-message-subject").length).toBe(1);
    expect(container.querySelector(".oh-message")!.getAttribute("data-print-subject")).toBeNull();
  });
});
