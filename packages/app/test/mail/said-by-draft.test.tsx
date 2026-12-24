/** @vitest-environment jsdom */
/**
 * ONE LETTER, ONE NOTICE. A send the mail server refused for good is said by the send line and by its draft
 * (`MailSendApi.refused`). The notice of given-up changes asks this question so that it does not say the same
 * letter a second time; the list of changes still holds the send.
 */
import { render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import type { AbandonedMutation, OhmailEngine } from "@ohmail/client-engine";
import { EngineContext } from "@ohmail/app-logic/engine";
import { MailStateContext } from "@ohmail/app-logic/mail-state";
import { ComposerContext } from "@ohmail/app-logic/writing/composer-record";
import type { RefusedHere } from "@ohmail/app-logic/writing/mail-send";
import { UnsavedList, useUnsavedChanges } from "../../src/mail/ground/UnsavedList.js";
import { useSaidByItsDraft } from "../../src/mail/ground/said-by-draft.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };

const givenUp = (key: string, mutation: object): AbandonedMutation =>
  ({
    id: key,
    key,
    mutation,
    at: 0,
    attempts: 1,
    error: { message: "Refused", code: "send_failed", status: 200 },
    superseded: false,
    retryable: true,
    refusedCode: "send_failed",
  }) as unknown as AbandonedMutation;

const refusal = (key?: string): RefusedHere => ({
  lane: "compose",
  ended: { phase: "failed", code: "send_failed" },
  ...(key ? { key } : {}),
});

function under(kept: ReadonlyMap<string, RefusedHere> | null) {
  const composer = { mailSend: { subscribeLine: () => () => {}, refused: () => kept } };
  const wrapper = ({ children }: { children: ReactNode }) =>
    kept === null ? (
      <>{children}</>
    ) : (
      <ComposerContext.Provider value={composer as never}>{children}</ComposerContext.Provider>
    );
  return renderHook(() => useSaidByItsDraft(), { wrapper }).result.current;
}

it("a refused letter whose draft carries the refusal is the send line's to tell, by its row or by its send's key", () => {
  const said = under(
    new Map([
      ["row-of-the-offer", refusal()],
      ["row-the-send-made", refusal("key-of-the-invitation")],
    ]),
  );
  expect(said(givenUp("key-of-the-offer", { kind: "mail_send", draftId: "row-of-the-offer" }))).toBe(true);
  /* A press that carried no row: the send made one, and the same letter is known by the key it went under. */
  expect(said(givenUp("key-of-the-invitation", { kind: "mail_send" }))).toBe(true);
});

it("another letter, another kind of change, and a list with no composer above are told as before", () => {
  const said = under(new Map([["row-of-the-offer", refusal("key-of-the-offer")]]));
  expect(said(givenUp("key-of-another", { kind: "mail_send", draftId: "another-row" }))).toBe(false);
  expect(said(givenUp("key-of-the-offer", { kind: "move", messageId: "m", folder: "f" }))).toBe(false);
  const alone = under(null);
  expect(alone(givenUp("key-of-the-offer", { kind: "mail_send", draftId: "row-of-the-offer" }))).toBe(false);
});

it("the list's own notice counts the letters its draft does not already say", () => {
  const ROW = "row-of-the-offer";
  /* Two give-up sends over the account's line: the offer — the letter the composer's kept refusal names by
     its row — and another letter, which no draft speaks for. */
  const abandoned: readonly AbandonedMutation[] = [
    givenUp("key-of-the-offer", { kind: "mail_send", draftId: ROW }),
    givenUp("key-of-the-invitation", { kind: "mail_send" }),
  ];
  const kept = new Map([[ROW, refusal("key-of-the-offer")]]);
  const nothing: readonly never[] = Object.freeze([]);
  const subscribe = () => () => {};
  const engine = {
    subscribe,
    abandoned: () => abandoned,
    queuedChanges: () => nothing,
    retryAbandoned: () => Promise.resolve(null),
    discardAbandonedMany: () => {},
    retryQueued: () => Promise.resolve(null),
    withdrawQueued: () => Promise.resolve(),
  } as unknown as OhmailEngine;
  let notice: { title: string | null; line?: string; failed: boolean } | undefined;
  const Reader = () => {
    notice = useUnsavedChanges();
    return null;
  };
  const composer = { mailSend: { subscribeLine: () => () => {}, refused: () => kept } };
  render(
    <EngineContext.Provider
      value={{ engine, demo: false, serverDemo: false, sync: { phase: "idle" } } as never}
    >
      <MailStateContext.Provider value={{ mailboxes: [], state: "ready" } as never}>
        <TextProvider locale="en" messages={frameEn} timeZone="UTC">
          <ComposerContext.Provider value={composer as never}>
            <UnsavedList>
              <Reader />
            </UnsavedList>
          </ComposerContext.Provider>
        </TextProvider>
      </MailStateContext.Provider>
    </EngineContext.Provider>,
  );
  /* The notice counts one: the invitation. The offer is the send line's to tell — its draft carries the
     refusal — so the notice leaves it out and says no "one more" over the single change left. */
  expect(notice?.failed).toBe(true);
  expect(notice?.title).not.toBeNull();
  expect(notice?.line).toBeUndefined();
});
