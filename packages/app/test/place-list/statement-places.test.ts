import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
/* Capture what each drawn row hands to the letter row, in the order they appear. */
type Sent = { where?: string; file?: string; listing?: { name: string; spoken?: string } };
const drawn: Sent[] = [];
vi.mock("../../src/place-list/MailRowMenu.js", () => ({
  MailRow: (props: Sent) => {
    drawn.push(props);
    return createElement("div");
  },
}));
vi.mock("@ohmail/ui/mail", () => ({
  Rows: ({ children }: { children?: unknown }) => createElement("div", null, children),
}));
vi.mock("../../src/place-list/people.js", () => ({
  useRowPeople: () => () => ({}),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => () => "",
}));
vi.mock("@ohmail/app-logic/text/row-copy", () => ({
  useSentLabel: () => () => null,
}));

import { LetterRows } from "../../src/place-list/LetterRows.js";
import type { EngineMessage } from "@ohmail/wire";

function row(id: string, over: { hasAttachments?: boolean } = {}): EngineMessage {
  return {
    id,
    accountId: "acc",
    mailboxId: "mbx",
    threadId: null,
    messageIdHeader: null,
    subject: "Statement",
    from: { name: "Bank", address: "bank@example.org" },
    to: [],
    cc: [],
    date: null,
    sortAt: "2026-12-01T10:00:00Z",
    folder: "INBOX",
    snippet: "words",
    unread: false,
    hasAttachments: over.hasAttachments ?? false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: "2026-12-01T10:00:00Z",
  };
}
function draw(props: {
  rows: readonly EngineMessage[];
  spoken: () => string;
  where?: (m: EngineMessage) => string | undefined;
  file?: string;
}): string {
  drawn.length = 0;
  return renderToStaticMarkup(
    createElement(LetterRows, {
      label: "History",
      cursor: null,
      press: () => {},
      stamp: (iso: string) => iso,
      ...props,
    }),
  );
}
describe("a screen reader hears where the letter is filed as it steps between rows", () => {
  it("names each row the same and says its place and file after the spoken words", () => {
    draw({
      rows: [row("one"), row("two", { hasAttachments: true })],
      spoken: () => "Read",
      file: "Attachment",
      where: (m) => (m.id === "one" ? "Archive" : "Receipts"),
    });
    expect(drawn.map((entry) => entry.listing?.name)).toEqual(["Bank: Statement", "Bank: Statement"]);
    expect(drawn.map((entry) => entry.listing?.spoken)).toEqual([
      "Read · Archive",
      "Read · Receipts · Attachment",
    ]);
    expect(drawn.map((entry) => entry.where)).toEqual(["Archive", "Receipts"]);
    expect(drawn.map((entry) => entry.file)).toEqual([undefined, "Attachment"]);
  });

  it("keeps only the spoken words when there is no place and no file", () => {
    draw({ rows: [row("one")], spoken: () => "Unread" });
    expect(drawn.map((entry) => entry.listing?.spoken)).toEqual(["Unread"]);
  });
});
