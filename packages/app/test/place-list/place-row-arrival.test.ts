import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/* The row menu's stamp in place of the whole menu: whatever the row is given as `when`, or a marker when nothing. */
vi.mock("../../src/place-list/MailRowMenu.js", () => ({
  MailRow: ({ when }: { when?: string }) => createElement("div", null, when ?? "missing"),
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

const identityStamp = (iso: string) => iso;

function row(over: { date: string | null; sortAt?: string }): EngineMessage {
  return {
    id: "m",
    accountId: "acc",
    mailboxId: "mbx",
    threadId: null,
    messageIdHeader: null,
    subject: "Plan",
    from: { name: "Example", address: "example@example.org" },
    to: [],
    cc: [],
    date: over.date,
    sortAt: over.sortAt,
    folder: "INBOX",
    snippet: "words",
    unread: false,
    hasAttachments: false,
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

function render(m: EngineMessage): string {
  return renderToStaticMarkup(
    createElement(LetterRows, {
      label: "History",
      rows: [m],
      cursor: null,
      press: () => {},
      stamp: identityStamp,
      spoken: () => "",
    }),
  );
}

describe("the row stamp shows the arrival when the header is missing or after it", () => {
  it("shows the arrival for a letter with no date header", () => {
    expect(render(row({ date: null, sortAt: "2026-12-01T10:00:00Z" }))).toContain("2026-12-01T10:00:00Z");
  });

  it("shows the arrival for a date header dated in the future", () => {
    const out = render(row({ date: "2030-01-01", sortAt: "2026-12-01T10:00:00Z" }));
    expect(out).toContain("2026-12-01T10:00:00Z");
    expect(out).not.toContain("2030-01-01");
  });

  it("keeps a date header at or before the arrival", () => {
    expect(render(row({ date: "2025-09-06", sortAt: "2026-12-01T10:00:00Z" }))).toContain("2025-09-06");
  });

  it("shows no stamp when there is neither a date header nor an arrival", () => {
    expect(render(row({ date: null }))).toContain("missing");
  });
});
