// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { MailGround, mailReader } from "../../src/mail/index.js";
import { letterBody } from "../states/reader-body-part.mjs";
import { letter, mountReader, WORDS } from "./support/mail.js";

beforeAll(letterBody.preload);
afterEach(cleanup);

const note = "FYI";
const marker = "---------- Forwarded message ----------";
const original = "Please take the morning train.";

function draw() {
  const { body: _, ...row } = letter("sent-forward", { subject: "Fwd: The itinerary", folder: "Sent" });
  mountReader({
    letters: [row],
    open: row.id,
    words: WORDS.en,
    bodies: { [row.id]: { state: "ready", text: [note, marker, original].join("\n"), html: null } },
    host: { above: MailGround, reader: mailReader({ body: letterBody, look: "none" }) },
  });
}

const showButton = () => screen.getByRole("button", { name: "Show quoted text" });
const hideButton = () => screen.getByRole("button", { name: "Hide quoted text" });

it("puts focus on Hide quoted text when Show opens the letter, and back on Show when Hide closes it", () => {
  draw();
  showButton().focus();
  fireEvent.click(showButton());
  expect(screen.queryByText(original)).not.toBeNull();
  expect(document.activeElement).toBe(hideButton());
  hideButton().focus();
  fireEvent.click(hideButton());
  expect(document.activeElement).toBe(showButton());
});

it("leaves a focus held elsewhere alone when Show opens the letter", () => {
  draw();
  const spare = document.createElement("button");
  document.body.append(spare);
  try {
    spare.focus();
    fireEvent.click(showButton());
    expect(document.activeElement).toBe(spare);
  } finally {
    spare.remove();
  }
});
