/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { mailboxChipKey, subjectDisplayKey, useStoredSnapshot } from "@ohmail/app-logic/storage/persisted-ui";
import { readSubjectDisplay, useEachSubject, writeSubjectDisplay } from "../../src/reader/subject-display.js";
import { readMailboxChip, writeMailboxChip } from "../../src/ohbox/mailbox-chip.js";

const mine = "first-account";
const other = "second-account";

beforeEach(() => {
  localStorage.clear();
});

/** Another window's write reaches this one only as a storage event. */
function toldWindow(key: string, value: string | null): void {
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  });
}

/** A tab handed back from the browser cache: only a persisted pageshow says so. */
function thawed(): void {
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
}

it("takes a subject change from a storage event without a rerender", () => {
  const subject = renderHook(() => useEachSubject(mine));
  expect(subject.result.current).toBe(false);

  writeSubjectDisplay(mine, "each");
  toldWindow(subjectDisplayKey(mine), "each");
  expect(subject.result.current).toBe(true);

  subject.unmount();
  localStorage.clear();
});

it("ignores another account's write and rereads after a thawed pageshow", () => {
  const subject = renderHook(() => useEachSubject(mine));
  writeSubjectDisplay(mine, "each");
  toldWindow(subjectDisplayKey(mine), "each");
  expect(subject.result.current).toBe(true);

  writeSubjectDisplay(mine, "head");
  thawed();
  expect(subject.result.current).toBe(false);

  writeSubjectDisplay(mine, "each");
  toldWindow(subjectDisplayKey(other), "each");
  expect(subject.result.current).toBe(false);
  thawed();
  expect(subject.result.current).toBe(true);

  subject.unmount();
  localStorage.clear();
});

it("takes a mailbox chip change from its matching storage event", () => {
  const chip = renderHook(() => useStoredSnapshot(mailboxChipKey(mine), () => readMailboxChip(mine), false));
  expect(chip.result.current).toBe(false);

  writeMailboxChip(mine, true);
  toldWindow(mailboxChipKey(mine), "on");
  expect(chip.result.current).toBe(true);

  chip.unmount();
  localStorage.clear();
});

it("the subject reader sees the stored choice between renders", () => {
  writeSubjectDisplay(mine, "each");
  expect(readSubjectDisplay(mine)).toBe("each");
  localStorage.clear();
});
