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

it("puts the collapsed quoted-text button under focus when Hide closes the letter", () => {
  draw();
  expect(screen.queryByText(original)).toBeNull();
  fireEvent.click(showButton());
  const hide = screen.getByRole("button", { name: "Hide quoted text" });
  hide.focus();
  fireEvent.click(hide);
  expect(screen.getByRole("button", { name: "Show quoted text" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(document.activeElement).toBe(showButton());
});

it("leaves a focus held elsewhere alone when Hide closes the letter", () => {
  draw();
  fireEvent.click(showButton());
  const spare = document.createElement("button");
  document.body.append(spare);
  spare.focus();
  fireEvent.click(screen.getByRole("button", { name: "Hide quoted text" }));
  expect(document.activeElement).toBe(spare);
  spare.remove();
});
