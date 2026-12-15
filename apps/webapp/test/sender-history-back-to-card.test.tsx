/** @vitest-environment jsdom */
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ISO, act, answerSyncWith, installShellEnv, mailbox, mountShell, teardownShellEnv, tick,
} from "./fixtures/live-walk-shell.js";
import en from "../messages/en.json";
import de from "../messages/de.json";
import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import { confirmSyncOwner, createSyncGate, registerSyncGate } from "@ohmail/app-logic/session/sync-scheduler";
import { forgetOwner, rememberOwner } from "@ohmail/app-logic/storage/owner-cookie";
import { engineOver } from "./_view-shell";
import { WebContactScreening } from "../app/(product)/mailbox/WebContactScreening";

/**
 * THE HISTORY OVERLAY STEPS BACK, IT DOES NOT LEAVE (the sender-card back arrow and Escape).
 *
 * The sender card offers "See all" — the sender's history. The arrow at the top of that
 * history must return to the card that opened it (with its filing controls still available),
 * and Escape must close one level: back to the card, not out of the whole sheet. Both are
 * asserted through the shipped shell, in touch-like conditions where a tap can leave focus
 * at the page root: Escape is pressed with nothing focused, exactly as after a quick double
 * tap on "See all".
 */
const ME = "walker@example.invalid";
const FRIEND = "friend@example.invalid";
let seq = 0;
const ACCOUNT = "acct_live_1";

const create = (type: string, id: string, entity: Record<string, unknown>) => ({
  type, op: "create", id, seq: ++seq, updatedAt: ISO, entity,
});
const message = (id: string, from: string, subject: string) => create("message", id, {
  id, accountId: ACCOUNT, mailboxId: "mb_1", threadId: null, messageIdHeader: null, subject,
  from: { name: null, address: from }, to: [{ name: null, address: ME }], cc: [],
  date: ISO, arrivedAt: ISO, sortAt: ISO, folder: "INBOX", snippet: subject, unread: false,
  hasAttachments: false, attachmentCount: 0, sensitivity: {}, triage: null, labels: [], remoteContent: "none", updatedAt: ISO,
});

function syncPage(): Response {
  const creates = [
    create("rule", "rule_friend", {
      id: "rule_friend", kind: "sender", match: FRIEND, destination: "INBOX", priority: 0, provenance: "manual",
      enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: ISO, updatedAt: ISO,
    }),
    message("fr", FRIEND, "Lunch on Friday"),
    message("fr2", FRIEND, "Lunch on Monday"),
  ];
  return new Response(JSON.stringify({
    changes: { creates, updates: [], moves: [], deletes: [] }, cursor: `c${seq}`, hasMore: false, serverTime: ISO,
  }), { status: 200, headers: { "content-type": "application/json" } });
}

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick(50); };
const click = async (el: Element): Promise<void> => {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  await settle();
};
const auditName = en.screening.auditAria.replace("{subject}", FRIEND);

beforeEach(() => {
  installShellEnv();
  seq = 0;
  answerSyncWith(syncPage);
  window.location.hash = "#/ohbox";
});
afterEach(async () => {
  await teardownShellEnv();
  forgetOwner();
});

async function screeningShell(): Promise<HTMLElement> {
  const store = new MemoryMirrorStore();
  await store.load();
  const { changes } = await syncPage().json() as { changes: { creates: SyncChange[] } };
  await store.applyChanges(changes.creates);
  rememberOwner(ACCOUNT);
  const engine = registerSyncGate(engineOver(store), createSyncGate(ACCOUNT));
  confirmSyncOwner(engine, ACCOUNT);
  const host = await mountShell([mailbox({
    id: "mb_1", address: ME, lastSyncAt: ISO, organizerChecked: true,
    organizerRole: "organizer", organizeConsentedAt: ISO,
  })], { engine, contactScreening: WebContactScreening });
  await settle();
  return host;
}

async function openCard(): Promise<HTMLElement> {
  const host = await screeningShell();
  await click(within(host).getByRole("button", { name: /Lunch on Friday/ }).parentElement!);
  await click(within(host).getAllByRole("button", { name: en.screening.openFor.replace("{sender}", FRIEND) })[0]);
  return screen.getByRole("dialog", { name: /^Screening/ });
}

async function openHistory(card: HTMLElement): Promise<HTMLElement> {
  await click(within(card).getByRole("button", { name: new RegExp(en.screening.cardSeeAll) }));
  return screen.getByRole("dialog", { name: auditName });
}

async function pressEscape(): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true, cancelable: true,
    }));
  });
  await settle();
}

describe("the sender history steps back to the card", () => {
  it("the arrow at the top of the history is named Back in both catalogues and returns to the card", async () => {
    const card = await openCard();
    const history = await openHistory(card);
    expect(within(history).getByRole("button", { name: en.screening.cardBack })).toBeTruthy();
    expect(de.screening.cardBack).toBe("Zurück");
    await click(within(history).getByRole("button", { name: en.screening.cardBack }));
    expect(screen.queryByRole("dialog", { name: auditName })).toBeNull();
    const back = screen.getByRole("dialog", { name: /^Screening/ });
    expect(within(back).getByRole("button", { name: new RegExp(en.screening.cardSeeAll) })).toBeTruthy();
  });

  it("Escape pressed with nothing focused (a quick double tap left focus at the page root) closes the history, not the card", async () => {
    const card = await openCard();
    await openHistory(card);
    await click(within(card).getByRole("button", { name: new RegExp(en.screening.cardSeeAll) }));
    await act(async () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await pressEscape();
    expect(screen.queryByRole("dialog", { name: auditName })).toBeNull();
    expect(screen.getByRole("dialog", { name: /^Screening/ }).textContent).toContain(FRIEND);
  });
});
