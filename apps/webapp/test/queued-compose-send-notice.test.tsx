/** @vitest-environment jsdom */
import { act, render, renderHook, waitFor } from "@testing-library/react";
import React, { useLayoutEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryMirrorStore, MutationRejectedError, OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";
import {
  EMPTY_COMPOSE,
  readComposeDraft,
  setComposerScope,
  writeComposeDraft,
  type MailSend,
} from "@ohmail/app-logic/writing/compose";
import { COMPOSE_SEND_KEY, composeBufferFingerprint, finishQueuedSend, rememberQueuedSend, sentCopyNotesKey, useMailSend, type MailSendApi } from "@ohmail/app-logic/writing/mail-send";
import { queuedSendForDraft } from "../../../packages/app-logic/src/writing/queued-send-notices.js";
import { ComposerContext } from "@ohmail/app-logic/writing/composer-record";
import type { ShellCompose } from "@ohmail/app-logic/writing/shell-compose";
import { FrameContext, type FrameInner } from "../../../packages/app/src/frame/commands";
import { useSentLetter } from "../../../packages/app/src/mail/ground/use-sent-letter";
import type { Writing } from "../../../packages/app/src/write/ports";
import { restoredId } from "../../../packages/app/src/write/send/pending-letter";
import { sendNotices } from "../../../packages/app/src/mail/ground/send-notices";
import messages from "../messages/en.json";

const BODY = "See you tomorrow.";
const RECIPIENT = "reader@example.invalid";
const letter: MailSend = {
  kind: "mail_send",
  inReplyTo: null,
  mailboxId: "mailbox",
  to: [{ name: null, address: RECIPIENT }],
  subject: "Plans",
  body: BODY,
};
const text = {
  t: (key: string) => key === "compose.toastSent" ? messages.compose.toastSent : key,
  scheduleLabel: () => "",
};

function openTab(engine: OhmailEngine, duringStartup = false, lineVisible = false) {
  const notices: string[] = [];
  let api: MailSendApi | undefined;
  const Probe = () => {
    const composer = useMailSend(engine, null, (notice) => { notices.push(notice); }, text, () => {});
    api = composer;
    useLayoutEffect(() => {
      if (duringStartup) return composer.mountLine(() => lineVisible);
    }, [composer.mountLine]);
    return null;
  };
  const tab = render(<Probe />);
  return {
    ...tab, notices,
    machine: () => api!,
    send: (message = letter) => api?.send(message),
    withdraw: () => api?.withdraw(COMPOSE_SEND_KEY),
    withdrawKey: (key: string) => api?.withdrawKey(key),
    line: () => api?.line(),
    dismiss: (id: string) => api?.dismissLine(id),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  setComposerScope(null);
  window.localStorage.clear();
  window.sessionStorage.clear();
});

it.each([0, 8])("confirms the queued message in the sending tab after another tab replays it after %i days", async (days) => {
  const deliveries: string[] = [];
  let offline = true;
  const adapter: EngineAdapter = {
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0",
      hasMore: false,
      serverTime: new Date().toISOString(),
    }),
    fetchBody: async () => null,
    withdrawSend: async () => ({ outcome: "unsupported" }),
    mutate: async (mutation) => {
      if (offline) throw new MutationRejectedError("Offline", { code: "network", retryable: true });
      if (mutation.kind !== "mail_send") throw new Error("Expected the queued send");
      deliveries.push(mutation.body);
      return { changes: [], seq: null, sentDraftId: "delivered-draft" };
    },
  };
  const store = new MemoryMirrorStore();

  setComposerScope("sending-tab");
  writeComposeDraft({ ...EMPTY_COMPOSE, to: "reader@example.invalid", subject: "Plans", body: BODY }, null);
  const sending = new OhmailEngine({ store, adapter });
  const source = openTab(sending);
  await act(async () => { await sending.start(); });
  await act(async () => { expect(source.send()).toBe(true); });
  await waitFor(() => expect(sending.pendingMutations()).toHaveLength(1));
  source.unmount();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + days * 24 * 60 * 60 * 1000);

  offline = false;
  setComposerScope("other-tab");
  const replay = new OhmailEngine({ store, adapter });
  const other = openTab(replay, true);
  await act(async () => { await replay.start(); });
  await waitFor(() => expect(deliveries).toEqual([BODY]));
  await waitFor(() => expect(replay.hasLateResults()).toBe(false));
  expect(other.notices).toEqual([]);
  expect(other.line()?.some((item) => item.state === "sent")).toBe(false);
  other.unmount();

  setComposerScope("sending-tab");
  const returning = new OhmailEngine({ store, adapter });
  const reopened = openTab(returning);
  await act(async () => { await returning.start(); });
  expect(readComposeDraft(null).body).toBe("");
  expect(reopened.notices).toEqual([messages.compose.toastSent]);
  reopened.unmount();

  const reloaded = openTab(returning);
  expect(reloaded.notices).toEqual([]);
  expect(deliveries).toEqual([BODY]);
});

it("keeps a recovered delivery available when the send line is covered during startup", () => {
  setComposerScope("sending-tab");
  rememberQueuedSend(sentCopyNotesKey(null), "queued-letter", "sending-tab");
  finishQueuedSend(sentCopyNotesKey(null), "queued-letter", "sent");
  const store = new MemoryMirrorStore();
  const engine = new OhmailEngine({ store, adapter: {} as EngineAdapter });
  const tab = openTab(engine, true);
  const delivered = tab.line()?.find((item) => item.state === "sent");
  expect(delivered).toBeDefined();
  expect(tab.notices).toEqual([]);
  act(() => tab.dismiss(delivered!.id));
  expect(tab.line()).toEqual([]);
  tab.unmount();
  expect(openTab(engine, true).line()).toEqual([]);
});

it("does not announce a recovered delivery again after the visible notice was presented", () => {
  setComposerScope("sending-tab");
  rememberQueuedSend(sentCopyNotesKey(null), "queued-letter", "sending-tab");
  finishQueuedSend(sentCopyNotesKey(null), "queued-letter", "sent");
  const engine = new OhmailEngine({ store: new MemoryMirrorStore(), adapter: {} as EngineAdapter });
  const tab = openTab(engine, true);
  const notice = tab.line()?.find((item) => item.state === "sent");
  expect(notice).toBeDefined();
  notice?.onPresented?.();
  tab.unmount();
  expect(openTab(engine, true).line()).toEqual([]);
});

it("keeps the missing Sent copy warning after the sending tab reloads again", async () => {
  const deliveries: string[] = [];
  let offline = true;
  const adapter: EngineAdapter = {
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0",
      hasMore: false,
      serverTime: new Date().toISOString(),
    }),
    fetchBody: async () => null,
    withdrawSend: async () => ({ outcome: "unsupported" }),
    mutate: async (mutation) => {
      if (offline) throw new MutationRejectedError("Offline", { code: "network", retryable: true });
      if (mutation.kind !== "mail_send") throw new Error("Expected the queued send");
      deliveries.push(mutation.body);
      return {
        changes: [], seq: null, sentDraftId: "delivered-draft",
        sentCopy: "missing", sentCopyReason: "too_big",
      };
    },
  };
  const store = new MemoryMirrorStore();

  setComposerScope("sending-tab");
  writeComposeDraft({ ...EMPTY_COMPOSE, to: "reader@example.invalid", subject: "Plans", body: BODY }, null);
  const sending = new OhmailEngine({ store, adapter });
  const source = openTab(sending, true, true);
  await act(async () => { await sending.start(); });
  await act(async () => { expect(source.send()).toBe(true); });
  await waitFor(() => expect(sending.pendingMutations()).toHaveLength(1));
  source.unmount();

  offline = false;
  const replay = new OhmailEngine({ store, adapter });
  const returned = openTab(replay, true, true);
  await act(async () => { await replay.start(); });
  await waitFor(() => expect(deliveries).toEqual([BODY]));
  await waitFor(() => expect(returned.line()?.find((item) => item.copy)?.copy)
    .toEqual({ state: "missing", reason: "too_big" }));
  const copyNotice = returned.line()?.find((item) => item.copy);
  copyNotice?.onPresented?.();
  returned.unmount();

  const reopened = openTab(replay, true, true);
  expect(reopened.line()?.find((item) => item.copy)?.copy)
    .toEqual({ state: "missing", reason: "too_big" });
  expect(reopened.line()?.filter((item) => item.state === "sent")).toHaveLength(1);
  act(() => reopened.dismiss(reopened.line()!.find((item) => item.copy)!.id));
  reopened.unmount();
  expect(openTab(replay, true, true).line()).toEqual([]);
  expect(deliveries).toEqual([BODY]);
});

it.each([
  { place: "sending tab", answer: "withdrawn", result: "close" },
  { place: "restored send line", answer: "withdrawn", result: "close" },
  { place: "sending tab", answer: "in_flight", result: "already_sent" },
] as const)("honors a cancellation answered $answer from the $place", async ({ place, answer, result }) => {
  const adapter: EngineAdapter = {
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0",
      hasMore: false,
      serverTime: new Date().toISOString(),
    }),
    fetchBody: async () => null,
    withdrawSend: async () => ({ outcome: answer, answered: true }),
    mutate: async () => { throw new MutationRejectedError("Offline", { code: "network", retryable: true }); },
  };
  const draftId = "cancelled-draft";
  setComposerScope("sending-tab");
  writeComposeDraft({ ...EMPTY_COMPOSE, to: RECIPIENT, subject: "Plans", body: BODY }, null);
  const sending = new OhmailEngine({ store: new MemoryMirrorStore(), adapter });
  const source = openTab(sending, true);
  await act(async () => { await sending.start(); });
  await act(async () => { expect(source.send({ ...letter, draftId })).toBe(true); });
  await waitFor(() => expect(sending.pendingMutations()).toHaveLength(1));
  const fingerprint = composeBufferFingerprint(null);
  const key = sending.pendingMutations()[0]!.key;
  const matchingSend = () => queuedSendForDraft(sentCopyNotesKey(null), "sending-tab", draftId, fingerprint);
  await waitFor(() => expect(matchingSend()).toBe(key));
  if (place === "restored send line") {
    source.unmount();
    const restored = openTab(sending, true);
    await act(async () => { expect(await restored.withdrawKey(key)).toBe(result); });
  } else {
    await act(async () => { expect(await source.withdraw()).toBe(result); });
  }
  expect(sending.pendingMutations()).toHaveLength(0);
  expect(matchingSend()).toBe(answer === "withdrawn" ? undefined : key);
});

it("keeps an already confirmed delivery through a stale cancellation result", () => {
  const notesKey = sentCopyNotesKey(null);
  setComposerScope("sending-tab");
  rememberQueuedSend(notesKey, "queued-letter", "sending-tab");
  finishQueuedSend(notesKey, "queued-letter", "sent");
  finishQueuedSend(notesKey, "queued-letter", "withdrawn");
  const engine = new OhmailEngine({ store: new MemoryMirrorStore(), adapter: {} as EngineAdapter });
  expect(openTab(engine, true).line()?.some((item) => item.state === "sent")).toBe(true);
});

it("reopens a refused letter after reload and delivers it once on reconnect", async () => {
  let offline = true;
  const deliveries: string[] = [];
  const adapter: EngineAdapter = {
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0", hasMore: false, serverTime: new Date().toISOString(),
    }),
    fetchBody: async () => null,
    withdrawSend: async () => ({ outcome: "unsupported" }),
    mutate: async (mutation) => {
      if (offline) throw new MutationRejectedError("Unavailable", { status: 424, code: "send_unreachable", retryable: true });
      if (mutation.kind !== "mail_send") throw new Error("Expected a letter");
      deliveries.push(mutation.body);
      return { changes: [], seq: null, sentDraftId: "delivered-draft" };
    },
  };
  setComposerScope("sending-tab");
  const store = new MemoryMirrorStore();
  const first = new OhmailEngine({ store, adapter });
  const source = openTab(first);
  await act(async () => { await first.start(); });
  await act(async () => { expect(source.send()).toBe(true); });
  await waitFor(() => expect(first.waitingSends()).toHaveLength(1));
  source.unmount();
  const engine = new OhmailEngine({ store, adapter });
  const tab = openTab(engine, true, true);
  await act(async () => { await engine.start(); });
  await waitFor(() => expect(engine.waitingSends()[0]?.wire).toBe(false));
  const items = tab.line()!;
  expect(items[0]?.state).toBe("queued");
  const route = { place: "ohbox", open: null as string | null };
  const machine = tab.machine();
  const writing = {
    compose: EMPTY_COMPOSE, composeFrom: { choices: [] }, composeSend: { phase: "idle" },
    outgoing: () => null,
  } as unknown as Writing;
  const card = renderHook(() => useSentLetter(writing, engine.read(), engine, "sending-tab", true,
    machine.stateOf(COMPOSE_SEND_KEY), () => {}), {
    wrapper: ({ children }) => (
      <FrameContext.Provider value={{ api: { route, commands: {} } } as FrameInner}>
        <ComposerContext.Provider value={{ mailSend: machine } as ShellCompose}>{children}</ComposerContext.Provider>
      </FrameContext.Provider>
    ),
  });
  expect(card.result.current.composeLanding?.message.subject).toBe(letter.subject);
  const open = vi.fn((row: typeof items) => { route.open = restoredId(row[0]!.restored!); });
  const notice = sendNotices(text.t, items, open, () => {})[0]!;
  expect(notice.acts?.[0]?.label).toBe("sendingLine.open");
  notice.acts![0]!.onPress();
  expect(open).toHaveBeenCalledWith(items);
  card.rerender();
  expect(card.result.current.composeLanding?.id).toBe(route.open);
  expect(card.result.current.outgoing(COMPOSE_SEND_KEY)).toMatchObject({ body: BODY, send: { phase: "queued" } });
  expect(engine.pendingMutations()).toHaveLength(1);
  offline = false;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await waitFor(() => expect(engine.pendingMutations()).toHaveLength(0));
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(deliveries).toEqual([BODY]);
  expect(card.result.current.composeLanding).toBeNull();
  card.unmount();
  tab.unmount();
});
