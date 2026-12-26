/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import de from "../messages/de.json";
import en from "../messages/en.json";
import { SenderAuditPanel } from "../app/screening/SenderAuditPanel";

const ARRIVED = new Date(Date.UTC(2026, 0, 3, 10)).toISOString();

function row(id: string, date: string | null): EngineMessage {
  return { id, date, sortAt: ARRIVED, folder: "ohmail/News", subject: "X" } as unknown as EngineMessage;
}

function open(locale: string, zone: string, domain: boolean, rows: EngineMessage[]) {
  const messages = (locale === "de" ? de : en) as typeof en;
  return render(
    createElement(
      NextIntlClientProvider,
      {
        locale,
        messages,
        timeZone: zone,
        children: createElement(SenderAuditPanel, {
          state: { title: "Cedar", domain, rows },
          onClose: () => {},
        }),
      }
    )
  );
}

describe("the history row dates letters without a reliable header date on their arrival day", () => {
  it("shows the arrival day for a row with no header date and one with a future header date", () => {
    const drawn = open("en", "UTC", true, [
      row("row-a", null),
      row("row-b", "2039-05-10T00:00:00Z"),
      row("row-c", "2026-01-03T09:00:00Z"),
    ]);
    try {
      const items = within(drawn.container).getAllByRole("listitem");
      expect(items).toHaveLength(3);
      expect(items[0].textContent).toContain("News · 2026-01-03");
      expect(items[1].textContent).toContain("News · 2026-01-03");
    } finally {
      drawn.unmount();
    }
  });

  it("keeps a header date at or before the arrival instant", () => {
    const drawn = open("en", "UTC", true, [row("row-a", "2026-01-01T10:00:00Z")]);
    try {
      const item = within(drawn.container).getByRole("listitem");
      expect(item.textContent).toContain("News · 2026-01-01");
    } finally {
      drawn.unmount();
    }
  });
});