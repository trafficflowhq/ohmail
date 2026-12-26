/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type en from "../messages/en.json";
import { SenderAuditPanel } from "../app/screening/SenderAuditPanel";

function message(id: string, date: string): EngineMessage {
  return { id, date, folder: "ohmail/News", subject: "X" } as unknown as EngineMessage;
}

function open(locale: string, zone: string, domain: boolean, rows: EngineMessage[]) {
  const messages = JSON.parse(
    readFileSync(join(process.cwd(), `apps/webapp/messages/${locale}.json`), "utf8")
  ) as typeof en;
  return render(
    createElement(
      NextIntlClientProvider,
      {
        locale,
        messages,
        timeZone: zone,
        children: createElement(SenderAuditPanel, {
          state: { title: domain ? "corp.example" : "one@corp.example", domain, rows },
          onClose: () => {},
        }),
      }
    )
  );
}

describe("the history day follows the reader's zone", () => {
  it("an instant already on the next day in Zurich reads as the next day, in English", () => {
    const drawn = open("en", "Europe/Zurich", false, [message("a", "2026-08-01T23:30:00Z")]);
    try {
      expect(within(drawn.container).getByRole("listitem").textContent).toContain("2026-08-02");
    } finally {
      drawn.unmount();
    }
  });

  it("an instant still on the previous day in New York reads as the previous day, in German", () => {
    const drawn = open("de", "America/New_York", true, [message("b", "2026-08-01T01:30:00Z")]);
    try {
      expect(within(drawn.container).getByRole("listitem").textContent).toContain("2026-07-31");
    } finally {
      drawn.unmount();
    }
  });

  it("the same instant under UTC keeps the day it was written on", () => {
    const drawn = open("en", "UTC", false, [message("a", "2026-08-01T23:30:00Z")]);
    try {
      expect(within(drawn.container).getByRole("listitem").textContent).toContain("2026-08-01");
    } finally {
      drawn.unmount();
    }
  });
});