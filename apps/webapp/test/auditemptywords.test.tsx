/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type en from "../messages/en.json";
import { SenderAuditPanel } from "../app/screening/SenderAuditPanel";

function message(id: string, subject: string): EngineMessage {
  return { id, date: "2026-08-01T10:00:00Z", folder: "ohmail/News", subject } as unknown as EngineMessage;
}

function open(locale: string, name: string | undefined, subject: string) {
  const messages = JSON.parse(
    readFileSync(join(process.cwd(), `apps/webapp/messages/${locale}.json`), "utf8")
  ) as typeof en;
  return render(
    createElement(
      NextIntlClientProvider,
      {
        locale,
        messages,
        timeZone: "UTC",
        children: createElement(SenderAuditPanel, {
          state: { title: "desk@example.org", name, domain: false, rows: [message("a", subject)] },
          onClose: () => {},
        }),
      }
    )
  );
}

function headingText(drawn: ReturnType<typeof render>): string {
  return drawn.container.querySelector("h3")?.textContent ?? "";
}

function subjectText(drawn: ReturnType<typeof render>): string | null {
  return drawn.container.querySelector("li b")?.textContent ?? null;
}

describe("the history says the sender and subject when the supplied words are blank", () => {
  it("a spaces-only name falls back to the address, in English", () => {
    const drawn = open("en", "   ", " \u00A0 ");
    try {
      expect(headingText(drawn)).toBe("desk@example.org");
      expect(subjectText(drawn)).toBe("(no subject)");
    } finally {
      drawn.unmount();
    }
  });

  it("a spaces-only name falls back to the address, in German", () => {
    const drawn = open("de", "   ", " \u00A0 ");
    try {
      expect(headingText(drawn)).toBe("desk@example.org");
      expect(subjectText(drawn)).toBe("(kein Betreff)");
    } finally {
      drawn.unmount();
    }
  });

  it("a real name and a spaced subject keep their exact words", () => {
    const drawn = open("en", "Desk", "  Market  ");
    try {
      expect(headingText(drawn)).toBe("Desk");
      expect(subjectText(drawn)).toBe("  Market  ");
    } finally {
      drawn.unmount();
    }
  });
});