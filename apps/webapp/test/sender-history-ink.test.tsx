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
import { notifiedSenderName } from "@ohmail/client-engine";

const FILLER = " ​͏ ";

function row(id: string, subject?: string): EngineMessage {
  return { id, date: "2026-08-01T23:30:00Z", folder: "ohmail/News", subject } as unknown as EngineMessage;
}

function open(locale: string, state: { title: string; name?: string; rows: EngineMessage[] }) {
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
          state: { domain: false, ...state },
          onClose: () => {},
        }),
      }
    )
  );
}

describe("sender history keeps the fallback when only invisible marks remain", () => {
  it("the heading falls back to the synthetic title in English", () => {
    const drawn = open("en", { title: "one@corp.example", name: FILLER, rows: [row("a", FILLER)] });
    try {
      expect(within(drawn.container).getByRole("heading", { level: 3 }).textContent).toBe("one@corp.example");
      expect(within(drawn.container).getByRole("listitem").querySelector("b")?.textContent).toBe("(no subject)");
    } finally {
      drawn.unmount();
    }
  });

  it("the heading and the subject fall back in German", () => {
    const drawn = open("de", { title: "one@corp.example", name: FILLER, rows: [row("b", FILLER)] });
    try {
      expect(within(drawn.container).getByRole("heading", { level: 3 }).textContent).toBe("one@corp.example");
      expect(within(drawn.container).getByRole("listitem").querySelector("b")?.textContent).toBe("(kein Betreff)");
    } finally {
      drawn.unmount();
    }
  });

  it("a name of only filler gives the address, and no claim stays plain", () => {
    expect(notifiedSenderName({ from: { name: FILLER, address: "one@corp.example" } }, (b) => `Not ${b}`)).toBe(
      "one@corp.example"
    );
  });

  it("a real name and subject stay byte for byte", () => {
    const drawn = open("en", { title: "one@corp.example", name: "Léa", rows: [row("c", "Plan")] });
    try {
      expect(within(drawn.container).getByRole("heading", { level: 3 }).textContent).toBe("Léa");
      expect(within(drawn.container).getByRole("listitem").querySelector("b")?.textContent).toBe("Plan");
    } finally {
      drawn.unmount();
    }
  });

  it("the brand suffix rides along beside the real name", () => {
    expect(
      notifiedSenderName(
        { from: { name: "Léa", address: "one@corp.example" }, checked: { brand: "Shop" } },
        (b) => `Not ${b}`
      )
    ).toBe("Léa (Not Shop)");
  });
});