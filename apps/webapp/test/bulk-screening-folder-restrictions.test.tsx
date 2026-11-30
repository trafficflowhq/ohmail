/** @vitest-environment jsdom */
import { fireEvent, within } from "@testing-library/react";
import type { EngineMessage } from "@ohmail/wire";
import { expect, it } from "vitest";
import { personalAt } from "../../../test/support/fixture-credentials.js";
import {
  ACCOUNT, ISO, act, installScreeningWeb, mountScreeningWeb, syncScreeningWeb, teardownScreeningWeb, tick,
} from "./fixtures/screening-web.js";

it("forecasts only the moves that the mailbox can accept", async () => {
  const letter: EngineMessage = {
    id: "recent-note", accountId: ACCOUNT, mailboxId: "workshop",
    threadId: null, messageIdHeader: null, subject: "A new workshop note",
    from: { name: "Ada", address: personalAt("fixture.ada", "sender.example") },
    to: [], cc: [], date: ISO, folder: "INBOX", snippet: "A note", unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: ISO, placeDecided: true,
  };
  const rows = [
    letter,
    { ...letter, id: "earlier-note", mailboxId: "studio", subject: "An earlier workshop note", date: "2026-09-03T12:40:00.000Z" },
    { ...letter, id: "oldest-note", mailboxId: "studio", subject: "An old workshop note", date: "2026-09-02T12:40:00.000Z" },
  ];
  const mailboxes = ["workshop", "studio"].map((id) => ({
    id, address: personalAt(id === "studio" ? "fixture.studio" : "fixture.workshop", "mailbox.example"),
    status: "connected", organizerRole: "organizer", organizerChecked: true,
    createdAt: ISO, lastSyncAt: ISO, organizeConsentedAt: ISO,
    ...(id === "studio" ? { syncBlockedReason: "organizer_folders_unavailable", syncBlockedSince: ISO } : {}),
  }));
  const writes: string[] = [];
  installScreeningWeb("#/ohbox/m/recent-note", (path, query, method) => {
    if (path === "/api/mailboxes") return Response.json({ items: mailboxes });
    if (path === "/api/sync" && query.get("types") !== "rule") {
      return syncScreeningWeb(rows.map((entity, index) => ({
        type: "message", op: "create", id: entity.id, seq: index + 1, updatedAt: ISO, entity,
      })), rows.length);
    }
    if (method !== "GET" && /^\/api\/(?:messages|screener|rules)\//.test(path)) writes.push(path);
    return undefined;
  });
  const key = async (key: string) => {
    await act(() => { fireEvent.keyDown(document, { key }); });
  };
  const click = async (element: Element) => {
    await act(() => { fireEvent.click(element); });
  };
  try {
    await mountScreeningWeb();
    await tick(4000);
    const page = within(document.body);
    await key("x");
    await key("j");
    await key("x");
    const screening = page.getAllByRole("button").find((button) => button.textContent?.trim().startsWith("Screening"));
    expect(screening).toBeTruthy();
    await click(screening!);
    await click(within(page.getByRole("dialog", { name: "Screen to" })).getByRole("menuitem", { name: "News" }));
    const confirm = within(page.getByRole("dialog", { name: /1 sender.*News/i }));
    expect(confirm.getByText(/1 message moves/)).toBeTruthy();
    expect(confirm.getByText(/2 messages cannot move because their mailboxes block ohmail’s folders/)).toBeTruthy();
    expect(confirm.getByRole("menuitem", { name: "Screen them" }).hasAttribute("disabled")).toBe(false);
    expect(writes).toEqual([]);
  } finally {
    await teardownScreeningWeb();
  }
}, 20000);
