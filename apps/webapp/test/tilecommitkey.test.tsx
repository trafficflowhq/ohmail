/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { MemoryMirrorStore, type PressForecast } from "@ohmail/client-engine";
import { senderScreening } from "@ohmail/app-logic/press/sender-screening";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import * as React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SenderMenu } from "../app/components/sender-menu/SenderMenu";
import en from "../messages/en.json";

const senderAddress = "held" + "@" + "example.invalid";
const time = "2026-09-27T12:00:00.000Z";
const message: EngineMessage = {
  id: "held", accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
  subject: "Held letter", from: { name: null, address: senderAddress }, to: [], cc: [],
  date: time, folder: "ohmail/Screener", snippet: "", unread: true,
  hasAttachments: false, attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: time,
};

afterEach(cleanup);

async function openSheet(props: Partial<React.ComponentProps<typeof SenderMenu>>) {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([{ type: "message", op: "create", id: message.id, seq: 1, updatedAt: time, entity: message }]);
  const sender = senderScreening(store, message.id)!;
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <SenderMenu state={{ messageId: message.id, x: 0, y: 0 }} sender={sender}
        onChoose={() => {}} onOpenDetail={() => {}} onClose={() => {}} {...props} />
    </NextIntlClientProvider>,
  ).getByRole("dialog", { name: en.screening.aria.replace("{sender}", senderAddress) });
}

const outcome = { landing: [], writes: [], moves: [], places: new Map(), seedMove: null };
const forecast: PressForecast = {
  groups: [{
    cause: "term-subject",
    rule: {
      id: "term", kind: "sender", match: senderAddress, destination: "INBOX",
      priority: 0, provenance: "manual", enabled: true, subjectContains: "Updates",
      stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: time, updatedAt: time,
    },
    place: "INBOX", rows: ["held"],
  }],
  exception: null,
  keep: outcome,
  remove: outcome,
};

it("a held Space repeats the tile without choosing a destination", async () => {
  const onChoose = vi.fn();
  const sheet = within(await openSheet({ onChoose, forecastFor: () => forecast }));
  const news = sheet.getByRole("option", { name: en.screener.pileReads });
  expect(fireEvent.keyDown(news, { key: " ", repeat: true, cancelable: true })).toBe(false);
  expect(fireEvent.keyDown(news, { key: " ", repeat: true, cancelable: true })).toBe(false);
  expect(onChoose).not.toHaveBeenCalled();
  expect(sheet.queryByRole("radiogroup", { name: en.screening.resolveChoiceAria })).toBeNull();
  fireEvent.click(news);
  expect(sheet.getByRole("radiogroup", { name: en.screening.resolveChoiceAria })).toBeTruthy();
});

it("a held, modified or composing Enter leaves the question open", async () => {
  const onChoose = vi.fn();
  const sheet = within(await openSheet({ onChoose, forecastFor: () => forecast }));
  fireEvent.click(sheet.getByRole("option", { name: en.screener.pileReads }));
  const radio = within(sheet.getByRole("radiogroup", { name: en.screening.resolveChoiceAria }))
    .getByRole("radio", { checked: true });
  expect(fireEvent.keyDown(radio, { key: "Enter", repeat: true, cancelable: true })).toBe(false);
  expect(onChoose).not.toHaveBeenCalled();
  expect(sheet.getByRole("radiogroup", { name: en.screening.resolveChoiceAria })).toBeTruthy();
  expect(fireEvent.keyDown(radio, { key: "Enter", ctrlKey: true, cancelable: true })).toBe(true);
  expect(fireEvent.keyDown(radio, { key: "Enter", keyCode: 229, cancelable: true })).toBe(true);
  expect(onChoose).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(radio, { key: "Enter", cancelable: true })).toBe(false);
  expect(onChoose).toHaveBeenCalledTimes(1);
});