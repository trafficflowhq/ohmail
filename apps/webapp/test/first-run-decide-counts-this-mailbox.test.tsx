/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { FirstRunRow, FirstRunSender } from "@ohmail/app-logic/mailboxes/first-run/ground";
import { id } from "../../../packages/app/test/mailboxes/connect/support.js";
import { mountStage } from "./_first-run-stage.js";

/**
 * THE FIRST DECISION AND THE PAGE AFTER IT SAY ONE NUMBER, the account's, as the Screener shows it when the last
 * page's button opens it. The number of one mailbox stood here before (the file's name is from then): with two
 * mailboxes setup named fewer than the Screener showed.
 */

/** Consented, imported, somebody waiting — `deriveOnboardingStep` row 8, "decide". */
const row = (mailboxId: string): FirstRunRow => ({
  id: id(mailboxId), address: "me@example.invalid",
  organizerRole: "organizer", organizedBy: null, organizerState: null,
  organizeConsentedAt: "2026-09-16T10:00:00.000Z", initialImportCompletedAt: "2026-09-16T11:00:00.000Z",
  importOver: true,
}) as FirstRunRow;

const subject = (over: Partial<FirstRunSender> = {}): FirstRunSender => ({
  name: "Lena Roth", address: "lena@stranger.example", held: 2, waiting: 37,
  since: "2 letters", decide: () => {}, ...over,
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

async function mount(mailboxes: number): Promise<HTMLElement> {
  const rows = ["mb-2", "mb-7"].slice(0, mailboxes).map(row);
  const st = await mountStage({
    rows,
    at: "#/first-run?mailbox=mb-2",
    door: "local",
    /* Five wait in the run's own mailbox, 37 in the account's Screener. */
    about: { queuedSenders: 5, waitingSenders: 37, sender: subject() },
    verbs: { ai: "on", organize: async () => "stored", complete: async () => {} },
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return st.el;
}

const press = async (el: HTMLElement, label: string): Promise<void> => {
  const button = [...el.querySelectorAll("button")].find((b) => (b.textContent ?? "").startsWith(label))!;
  await act(async () => { button.click(); await Promise.resolve(); });
};

describe.each([1, 2])("the decide step on an install with %s mailboxes", (mailboxes) => {
  it("shows the Screener's own count, and so does the page after the answer", async () => {
    const el = await mount(mailboxes);
    expect([...el.querySelectorAll(".oh-page-aside .oh-tag")].map((tag) => tag.textContent)).toContain("37 left");
    expect(el.querySelector("[role=group][aria-label='Lena Roth']")).not.toBeNull();
    await press(el, "Screen out");
    expect(el.querySelector("h1")?.textContent).toContain("37 more wait in the Screener");
  });
});
