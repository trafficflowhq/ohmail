/** @vitest-environment jsdom */
import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import { afterEach, describe, expect, it } from "vitest";
import type { FactorSlot, QrSlot } from "../../../src/account/contract.js";
import { InvitesPane } from "../../../src/account/invites/InvitesPane.js";
import { INVITES_NAMESPACE } from "../../../src/account/invites/namespace.js";
import { INVITES_START, invitesStep, type InvitesEvent } from "../../../src/account/invites/model.js";
import { useInvites } from "../../../src/account/invites/use-invites.js";
import { TextProvider, type Messages } from "../../../src/text/index.js";
import accountDe from "../../../messages/account.de.json" with { type: "json" };
import accountEn from "../../../messages/account.en.json" with { type: "json" };
import doorsEn from "../../../messages/doors.en.json" with { type: "json" };
import ownDe from "../../../messages/account-invites.de.json" with { type: "json" };
import ownEn from "../../../messages/account-invites.en.json" with { type: "json" };
import { fakeInvitesDoor, FOR_RAHEL, ok } from "./fake-door.js";

/**
 * Settings › Invites: when the clipboard refuses the link, the pane says to scan the picture
 * instead — and that sentence belongs to the picture. Done takes the picture down, so the
 * warning that points at it must go down with it; what a failed read left to say stays.
 */

afterEach(cleanup);

type Lang = "en" | "de";
type Values = Record<string, string | number>;
const EN: Messages = { ...accountEn, ...ownEn, stepUp: doorsEn.stepUp };
const WORDS: Readonly<Record<Lang, Messages>> = { en: EN, de: fill(EN, { ...accountDe, ...ownDe }) };
function fill(base: Messages, over: Messages): Messages {
  return Object.fromEntries(
    Object.keys(base).flatMap((namespace) => [
      [namespace, { ...base[namespace], ...(over[namespace] ?? {}) }] as [string, unknown],
    ]),
  ) as Messages;
}
/** A sentence by its key, as a reader of that language says it. */
function said(namespace: string, key: string, values: Values = {}, lang: Lang = "en"): string {
  const t = createTranslator({
    locale: lang,
    messages: WORDS[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: namespace as never,
    timeZone: "Europe/Zurich",
    onError: () => {},
    getMessageFallback: () => "",
  }) as unknown as (key: string, values: Values) => string;
  const text = t(key, values);
  if (text === "") throw new Error(`no sentence ${namespace}.${key} in ${lang}`);
  return text;
}
const inv = (key: string, values?: Values, lang?: Lang) => said("invites", key, values, lang);
const own = (key: string, lang?: Lang) => said(INVITES_NAMESPACE, key, {}, lang);
const seen = (words: string): boolean => (document.body.textContent ?? "").includes(words);
const press = (el: HTMLElement) => {
  act(() => {
    fireEvent.click(el);
  });
};
const settled = (run: () => void) =>
  act(async () => {
    run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/* No source file holds a link: the fixture builds it. */
const PART = createHash("sha256").update("done-copy fixture").digest("base64url");
const LINK = `https://mail.lichtgrat.example/join/invite#${PART}`;

const noFactor: FactorSlot = () => null;
const qr: QrSlot = (value, label) => <p aria-label={label}>the picture to scan</p>;

function paneOf(model: Parameters<typeof InvitesPane>[0]["model"], lang: Lang = "en") {
  return (
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="Europe/Zurich">
      <InvitesPane model={model} factor={noFactor} qr={qr} />
    </TextProvider>
  );
}

describe("Done and the copy the clipboard refused", () => {
  it("Done takes the scan-instead warning down with the picture, in English and German alike", async () => {
    // Each verb that was taken reads the list again: open, mint and copy each ask a read.
    const door = fakeInvitesDoor({
      reads: [ok([FOR_RAHEL]), ok([FOR_RAHEL]), ok([FOR_RAHEL])],
      makes: [ok({ link: LINK, name: "Rahel Beck" })],
      copies: [false],
    });
    const hook = renderHook(() => useInvites(door));
    await settled(() => {});
    const view = render(paneOf(hook.result.current));
    press(screen.getByRole("button", { name: inv("mintAction") }));
    await settled(() => {});
    view.rerender(paneOf(hook.result.current));
    expect(screen.queryByText("the picture to scan")).toBeTruthy();
    press(screen.getByRole("button", { name: inv("copyLink") }));
    await settled(() => {});
    view.rerender(paneOf(hook.result.current));
    // Before Done the warning stands, beside the picture it points at.
    expect(seen(inv("copyFailed"))).toBe(true);

    press(screen.getByRole("button", { name: inv("mintedDone") }));
    await settled(() => {});
    view.rerender(paneOf(hook.result.current));
    // After Done: no picture, no copy button, and no sentence still telling the reader to scan it.
    expect(screen.queryByText("the picture to scan")).toBeNull();
    expect(screen.queryByRole("button", { name: inv("copyLink") })).toBeNull();
    expect(seen(inv("copyFailed"))).toBe(false);
    expect(seen(own("notCopied"))).toBe(false);
    expect(screen.getByRole("button", { name: inv("mintAction") })).toBeTruthy();

    // The same story in German.
    cleanup();
    const german = render(paneOf(hook.result.current, "de"));
    expect(seen(inv("copyFailed", {}, "de"))).toBe(false);
    german.unmount();
  });

  it("Done clears only what the picture carried: a failed read's reason stays standing", async () => {
    const failed = "The server could not be reached.";
    const door = fakeInvitesDoor({
      reads: [ok([FOR_RAHEL]), ok([FOR_RAHEL]), { ok: false, word: "said", said: failed }],
      makes: [ok({ link: LINK, name: "Rahel Beck" })],
      copies: [true],
    });
    const hook = renderHook(() => useInvites(door));
    await settled(() => {});
    const view = render(paneOf(hook.result.current));
    press(screen.getByRole("button", { name: inv("mintAction") }));
    await settled(() => {});
    view.rerender(paneOf(hook.result.current));
    press(screen.getByRole("button", { name: inv("copyLink") }));
    await settled(() => {});
    view.rerender(paneOf(hook.result.current));
    expect(seen(failed)).toBe(true);
    press(screen.getByRole("button", { name: inv("mintedDone") }));
    await settled(() => {});
    view.rerender(paneOf(hook.result.current));
    expect(seen(failed)).toBe(true);
  });
});

it.each([
  { kind: "read", answer: ok([]) },
  { kind: "revoked", id: FOR_RAHEL.id },
] satisfies InvitesEvent[])("clears the copy warning when $kind removes the invite", (event) => {
  const made = { id: FOR_RAHEL.id, link: LINK, name: "Rahel Beck" };
  const state = { ...INVITES_START, made, problem: { with: "copy" } as const };
  const next = invitesStep(state, event).state;
  expect(next.made).toBeNull();
  expect(next.problem).toBeNull();
  expect(invitesStep(next, { kind: "copied", took: false }).state.problem).toBeNull();
});
