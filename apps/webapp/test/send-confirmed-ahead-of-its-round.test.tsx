/** @vitest-environment jsdom */
/**
 * A WAITING SEND IS SAID AS SENT WHEN IT IS, not when the whole round of waiting changes has been read back. A reply
 * written without a connection kept "Not sent yet" for seconds after it had gone. The round says the same answer again
 * later: it settles nothing twice.
 */
import type { MutationResult } from "@ohmail/client-engine";
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import { scheduleLabel } from "@ohmail/app-logic/text/format";
import type { Translator } from "@ohmail/app-logic/text/translator";
import { useMailSend } from "@ohmail/app-logic/writing/mail-send";
import { useSendText } from "@ohmail/app-logic/writing/mail-send-text";
import messages from "../messages/en.json";

(globalThis as unknown as { React: unknown }).React = React;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const unmount = async (): Promise<void> => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = host = null;
};
afterEach(async () => {
  await unmount();
  localStorage.clear();
});
const drain = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};

/** A reply pressed without a connection, then the line back: its round is under way and has not come back. */
async function waiting() {
  const ended: string[] = [];
  let api!: { send: (m: unknown) => void; stateOf: (k: string) => { phase: string } };
  let press!: { key: string; onSettled: (res: MutationResult) => void };
  let end!: (results: MutationResult[]) => void;
  let rounds = 0;
  const engine = {
    mutate: async (_m: unknown, opts: typeof press) => {
      press = opts;
      return { id: "i", key: opts.key, seq: null, status: "queued", error: { code: "network", retryable: true } };
    },
    read: () => ({ get: () => null, list: () => [], entries: () => [], version: () => 1 }),
    flushPending: () => {
      rounds += 1;
      return new Promise<MutationResult[]>((done) => (end = done));
    },
    pendingMutations: () => [],
    subscribe: () => () => undefined,
    hasLateResults: () => false,
  };
  const Probe = (): null => {
    const words = useSendText(useTranslations() as unknown as Translator, scheduleLabel);
    const told = (key: string, _m: unknown, delivered: boolean): boolean => {
      ended.push(`${key} ${delivered ? "delivered" : "not delivered"}`);
      return true;
    };
    api = useMailSend(engine as never, null, (() => undefined) as never, words, () => undefined, told) as never;
    return null;
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(h(NextIntlClientProvider, { locale: "en", messages, timeZone: "UTC", children: h(Probe) }));
  });
  await act(async () => api.send({ kind: "mail_send", inReplyTo: "m1", body: "Danke!" }));
  await drain();
  expect(api.stateOf("m1").phase).toBe("queued");
  await act(async () => void window.dispatchEvent(new Event("online")));
  await drain();
  expect(rounds, "the round is under way").toBe(1);
  const answer = (status: string, key = press.key) => ({ id: "i", key, seq: null, status }) as unknown as MutationResult;
  return {
    ended, answer,
    phase: () => api.stateOf("m1").phase,
    ahead: (res: MutationResult) => act(async () => press.onSettled(res)),
    round: async (res: MutationResult) => {
      await act(async () => end([res]));
      await drain();
    },
  };
}

describe("a send confirmed while its round is still under way", () => {
  it("is sent at once, and the round's own word of it settles nothing again", async () => {
    const w = await waiting();
    await w.ahead(w.answer("confirmed"));
    expect(w.phase()).toBe("sent");
    expect(w.ended).toEqual(["m1 delivered"]);
    await w.round(w.answer("confirmed"));
    expect(w.phase()).not.toBe("queued");
    expect(w.ended).toEqual(["m1 delivered"]);
  });

  it.each([
    ["a refusal", "rolled_back", undefined],
    ["another send's answer", "confirmed", "another"],
  ])("waits for the round with %s", async (_what, status, key) => {
    const w = await waiting();
    await w.ahead(w.answer(status, key));
    expect(w.phase()).toBe("queued");
    expect(w.ended).toEqual([]);
    await w.round(w.answer("confirmed"));
    expect(w.ended).toEqual(["m1 delivered"]);
  });

  it("leaves the answer to the next editor when this one is gone", async () => {
    const w = await waiting();
    await unmount();
    await w.ahead(w.answer("confirmed"));
    expect(w.ended).toEqual([]);
  });
});
