/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { EngineProvider, enableDesktopAttachments, ROSTER, storeWith } from "../../../test/support/web-mail-fixtures.js";
import { calendarOf, connection, invitation } from "../../../packages/app-logic/test/calendar/invitations/fixtures";
import { OWA_STUB, OWA_ITEM_ID } from "../../../packages/core/test/fixtures/owa-invitation-stub";
import { GOOGLE } from "../../../packages/core/test/fixtures/invite-shapes";
import { DesktopFrame, type DesktopFrameProps } from "../src/DesktopFrame";
import { DesktopLocale } from "../src/DesktopLocale";
import { linkSlot } from "../src/link-in";

/**
 * A PRESS ON YES IN A LETTER'S INVITATION LEAVES THE DESKTOP WINDOW. The window has no web session of its own: every
 * request it makes goes through the shell's engine command. An answer that never reaches that command is never sent,
 * and the card then says it could not confirm the reply, whatever the server would have answered.
 */

for (const name of ["text", "arrayBuffer"] as const) {
  if (typeof (Blob.prototype as unknown as Record<string, unknown>)[name] !== "function") {
    (Blob.prototype as unknown as Record<string, () => Promise<unknown>>)[name] = function (this: Blob) {
      return new Promise((ok, no) => {
        const fr = new FileReader();
        fr.onload = () => ok(fr.result);
        fr.onerror = () => no(fr.error);
        if (name === "text") fr.readAsText(this);
        else fr.readAsArrayBuffer(this);
      });
    };
  }
}

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as unknown as { React: unknown }).React = React;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
Element.prototype.scrollTo ??= function scrollTo() {};
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

const ID = "m-invited";
const shell = globalThis as unknown as { __TAURI_INTERNALS__?: { invoke: (c: string, p?: Record<string, unknown>) => Promise<unknown> } };
const asked: { command: string; url: string; method: string; headers: [string, string][]; body: string }[] = [];
/* What the engine answers a press with: the account's own outcome, a refusal, or a transport that never answers. */
let answering: () => Promise<unknown> = async () => null;

const sent = new Date(Date.UTC(2026, 9, 22, 8)).toISOString();
const starts = new Date(Date.UTC(2026, 9, 27, 13)).toISOString();

const message = {
  id: ID, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
  subject: "Invitation: Quarterly planning", from: { name: "Ada Organizer", address: "ada@example.test" },
  to: [{ name: "Mila Reader", address: "mila@example.test" }], cc: [],
  date: sent, folder: "INBOX", snippet: GOOGLE.text, unread: false,
  hasAttachments: true, attachmentCount: 2,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: sent,
  invitation: {
    method: "REQUEST", uid: "quarterly-planning@example.test", recurrenceId: "", sequence: 0,
    start: starts, startsAt: starts, organizer: "ada@example.test", invitedAddress: "mila@example.test",
    answer: null, answeredAt: null,
  },
} as unknown as EngineMessage;

/* The account's next changes, drained by the engine's next sync. */
const owed: unknown[] = [];

async function engineServing(linked = false): Promise<OhmailEngine> {
  const adapter: EngineAdapter = {
    sync: async () => ({
      changes: { creates: [], updates: owed.splice(0) as never[], moves: [], deletes: [] }, cursor: "1", hasMore: false, serverTime: sent,
    }),
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => ({
      text: linked ? OWA_STUB : GOOGLE.text, html: linked ? null : GOOGLE.html, loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null,
    }),
    listAttachments: async () => linked ? [] : GOOGLE.parts.map((p) => ({
      id: p.id, filename: p.filename, contentType: p.contentType, sizeBytes: p.bytes.length,
      inline: p.inline, contentId: p.contentId, messageId: ID,
    })),
    fetchAttachment: async (id: string) => new Blob([GOOGLE.parts.find((p) => p.id === id)!.bytes], { type: "application/octet-stream" }),
  };
  const mailbox = ROSTER[0]!;
  const store = await storeWith([{ ...message, mailboxId: mailbox.id,
    ...(linked && { invitation: undefined, snippet: OWA_STUB, hasAttachments: false, attachmentCount: 0 }) }], []);
  if (linked) {
    const record = invitation("clay", "20261027", {
      title: "Clay workshop", organizer: message.from, hideAttendee: mailbox.address,
      invitees: [{ address: mailbox.address, role: "required", answer: "none", name: "River" }],
      outlookItemId: OWA_ITEM_ID.replaceAll("/", "-"),
    });
    await store.setMeta("calendarReadFor", sent);
    await store.applyChanges([
      ["settings", { id: "acct", calendarEnabledAt: sent, updatedAt: sent }],
      ["calendar_connection", connection({ provider: "microsoft", grantMailboxId: mailbox.id })],
      ["calendar", calendarOf()], ["calendar_event", record],
    ].map(([type, entity], i) => ({ type, entity, id: (entity as typeof record).id, updatedAt: sent, seq: 500+i, op: "create" })) as never);
  }
  return new OhmailEngine({ adapter, store });
}

const noChange = () => undefined;
let opened: OhmailEngine | null = null;

async function openInDesktop(mode: "cloud" | "local" = "cloud", linked = false): Promise<HTMLElement> {
  const engine = await engineServing(linked);
  opened = engine;
  const props: DesktopFrameProps = {
    engine, status: { state: "serving", mode, ...(linked && { noticeSession: 2, noticeDocument: 1 }) }, session: "live", sessionRefused: false,
    sealFailed: false, paired: false, hostLabel: null, freshness: null, account: "acct", storage: null,
    mayLinkOut: false, manageOffered: false, withdrawManage: noChange, rereadAccess: noChange,
    reuseSweeps: [], recheckSweeps: async () => undefined, ai: null, setAi: noChange, onStatus: noChange,
    openOverlay: noChange, takeOver: noChange, firstRunOpen: false, firstRun: undefined, takesMailLinks: true,
    scope: "acct-invitation-answer", onUnread: noChange,
    liveBody: async () => ({ kind: "loaded", text: linked ? OWA_STUB : GOOGLE.text, html: linked ? null : GOOGLE.html }),
    links: linkSlot(), connection: { read: () => null, subscribe: () => noChange },
  };
  window.location.hash = `#/ohbox/m/${ID}`;
  render(<DesktopLocale><ThemeProvider><ToastHost>
    <EngineProvider demo={false} engine={engine}><DesktopFrame {...props} /></EngineProvider>
  </ToastHost></ThemeProvider></DesktopLocale>);
  return screen.findByRole("region", { name: "Open message" });
}

beforeAll(() => {
  enableDesktopAttachments();
});

beforeEach(() => {
  asked.length = 0;
  owed.length = 0;
  answering = async () => null;
  shell.__TAURI_INTERNALS__ = {
    invoke: async (command, payload) => {
      const url = String(payload?.url ?? "");
      const method = String(payload?.method ?? "");
      const body = new TextDecoder().decode(new Uint8Array((payload?.body as number[] | undefined) ?? []));
      if (url.split("?")[0]!.endsWith("/mailboxes")) return framed(200, { items: ROSTER });
      if (url.endsWith("/calendar/settings")) return framed(200, { enabledAt: sent });
      asked.push({ command, url, method, headers: (payload?.headers as [string, string][] | undefined) ?? [], body });
      return command === "engine_request" && method === "POST" && url.endsWith("/invitation/answer") ? answering() : null;
    },
  };
  (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => "blob:tauri://localhost/obj";
  (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
});

afterEach(() => {
  cleanup();
  opened = null;
  delete shell.__TAURI_INTERNALS__;
});

/** The engine's answer as the shell frames it: length, metadata, body. */
function framed(status: number, body: unknown): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "", h: [["content-type", "application/json"]] }));
  const payload = new TextEncoder().encode(JSON.stringify(body));
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out;
}

const presses = () => asked.filter((a) => a.command === "engine_request" && a.method === "POST" && a.url.endsWith(`/messages/${ID}/invitation/answer`));
const UNCONFIRMED = "We couldn't confirm whether your reply was sent. Check Sent before answering again.";
/* A refusal the server names by code gets the server's own word — the 409
   `invitation_answered_elsewhere` says what happened, not merely that nothing could be confirmed. */
const ANSWERED_ELSEWHERE = "This invitation was already answered somewhere else. Nothing was sent.";

function answerButton(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
}

async function press(host: HTMLElement, label: string): Promise<void> {
  await until(() => answerButton(host, label) !== undefined);
  expect(answerButton(host, label), `the premise: the letter's invitation card offers ${label}`).toBeDefined();
  await act(async () => { answerButton(host, label)!.click(); });
}

async function until(done: () => boolean, ms = 4_000): Promise<void> {
  for (let waited = 0; waited < ms && !done(); waited += 20) {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  }
}

describe("answering a letter's invitation on the desktop", () => {
  it("sends Yes through the shell's engine command", async () => {
    const host = await openInDesktop();
    const yes = (): HTMLButtonElement | undefined =>
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Yes") as HTMLButtonElement | undefined;
    await until(() => yes() !== undefined);
    expect(yes(), "the premise: the letter's invitation card offers Yes").toBeDefined();
    await act(async () => { yes()!.click(); });
    const answered = () => asked.some((a) => a.command === "engine_request" && a.method === "POST" && a.url.endsWith(`/messages/${ID}/invitation/answer`));
    await until(answered);
    expect(answered(), "the answer never reached the shell, so it was never sent").toBe(true);
  });

  it("sends the press's answer under its key and shows Yes once the account says it was sent", async () => {
    answering = async () => framed(200, { status: "sent", answer: "accepted", answeredAt: sent });
    const host = await openInDesktop();
    await press(host, "Yes");
    await until(() => answerButton(host, "Yes")?.getAttribute("aria-pressed") === "true");
    expect(presses()).toHaveLength(1);
    const [one] = presses();
    expect(JSON.parse(one!.body)).toEqual({ answer: "accepted", basis: null });
    const key = one!.headers.find(([name]) => name.toLowerCase() === "idempotency-key")?.[1];
    expect(key, "a send without its key could leave twice").toMatch(/^[0-9a-f-]{36}$/);
    expect(answerButton(host, "Yes")!.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).not.toContain(UNCONFIRMED);
  });

  it("on this computer the same press goes to the engine here", async () => {
    answering = async () => framed(200, { status: "sent", answer: "declined", answeredAt: sent });
    const host = await openInDesktop("local");
    await press(host, "No");
    await until(() => answerButton(host, "No")?.getAttribute("aria-pressed") === "true");
    expect(presses()).toHaveLength(1);
    expect(JSON.parse(presses()[0]!.body)).toEqual({ answer: "declined", basis: null });
    expect(host.textContent).not.toContain(UNCONFIRMED);
  });

  it("says the answer is still on its way while the account hands it to the mail server", async () => {
    answering = async () => framed(202, { status: "queued", answer: "tentative" });
    const host = await openInDesktop();
    await press(host, "Maybe");
    await until(() => host.textContent?.includes("The answer is still being sent") === true);
    expect(host.textContent).toContain("The answer is still being sent");
    expect(host.textContent).not.toContain(UNCONFIRMED);
  });

  it("says the invitation was answered elsewhere when the account refuses the reply with that", async () => {
    answering = async () => framed(409, { error: { code: "invitation_answered_elsewhere", message: "This invitation was answered elsewhere meanwhile." } });
    const host = await openInDesktop();
    await press(host, "Yes");
    await until(() => host.textContent?.includes(ANSWERED_ELSEWHERE) === true);
    expect(host.textContent).toContain(ANSWERED_ELSEWHERE);
    expect(host.textContent, "the server's own word stands in place of the generic one").not.toContain(UNCONFIRMED);
    expect(answerButton(host, "Yes")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("sends one answer for a double press, and never sends a lost one again by itself", async () => {
    let lose: (err: Error) => void = () => undefined;
    answering = () => new Promise((_ok, no) => { lose = no; });
    const host = await openInDesktop();
    await press(host, "Yes");
    await until(() => presses().length === 1);
    await act(async () => { answerButton(host, "Yes")!.click(); });
    await act(async () => { answerButton(host, "Maybe")!.click(); });
    expect(presses(), "a second press while the first is out must not send again").toHaveLength(1);
    await act(async () => { lose(new Error("the local engine did not answer in time")); });
    await until(() => host.textContent?.includes(UNCONFIRMED) === true);
    expect(host.textContent).toContain(UNCONFIRMED);
    await until(() => presses().length > 1, 600);
    expect(presses(), "the window repeated an answer whose fate it did not know").toHaveLength(1);
  });

  it("drops the warning once the answer given elsewhere arrives", async () => {
    answering = async () => framed(200, { status: "unverified", answer: "accepted" });
    const host = await openInDesktop();
    await press(host, "Yes");
    await until(() => host.textContent?.includes(UNCONFIRMED) === true);
    expect(host.textContent, "the premise: the press could not be confirmed").toContain(UNCONFIRMED);
    const answered = new Date(Date.UTC(2026, 9, 22, 9)).toISOString();
    owed.push({
      // Past every seq the shared store fixture has handed out in this file.
      type: "message", op: "update", id: ID, seq: 1_000_000, updatedAt: answered,
      entity: {
        ...message, mailboxId: ROSTER[0]!.id, updatedAt: answered,
        invitation: { ...message.invitation!, answer: "accepted", answeredAt: answered },
      },
    });
    await act(async () => { await opened!.syncOnce(); });
    await until(() => answerButton(host, "Yes")?.getAttribute("aria-pressed") === "true" && !host.textContent?.includes(UNCONFIRMED));
    expect(answerButton(host, "Yes")!.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent, "the answer on record settles what the press could not confirm").not.toContain(UNCONFIRMED);
  });
});

it("shows a linked Outlook invitation from the desktop calendar", async () => {
  const host = await openInDesktop("cloud", true);
  await until(() => !!host.querySelector(".oh-invcard"));
  const card = host.querySelector(".oh-invcard");
  expect(card?.textContent).toContain("Clay workshop");
  expect(card?.textContent).toContain("River");
  expect(host.querySelector(".rd-invitation-note")).toBeNull();
});
