/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import {
  clearEndedComposeCopies,
  closedLetters,
  composeSessionId,
  composeWordsFingerprint,
  EMPTY_COMPOSE,
  parkLocalLetter,
  writeComposeDraft,
  writeComposeSession,
} from "@ohmail/app-logic/writing/compose";

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

it("spends only the pressed words of the sending session", () => {
  const scope = "mail";
  const pressed = { ...EMPTY_COMPOSE, body: "Friday", subject: "Workshop" };
  const session = composeSessionId(scope)!;
  const keep = (body: string) => {
    writeComposeDraft({ ...pressed, body }, scope);
    expect(parkLocalLetter(scope)).toBe(true);
  };
  keep(pressed.body);
  writeComposeSession(session, scope);
  keep("Monday");
  const other = composeSessionId(scope);
  expect(other).not.toBe(session);
  keep(pressed.body);
  clearEndedComposeCopies({ session, draftId: null }, scope, undefined, composeWordsFingerprint(pressed));
  const copies = closedLetters(scope);
  expect(copies.find((copy) => copy.session === session)?.fields.body).toBe("Monday");
  expect(copies.find((copy) => copy.session === other)?.fields.body).toBe(pressed.body);
  expect(copies).toHaveLength(2);
});
