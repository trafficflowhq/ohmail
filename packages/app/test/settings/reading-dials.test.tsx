/** @vitest-environment jsdom */
/**
 * A reader keeps General open while another tab changes the subject and mailbox labels, then returns.
 * A storage event or a persisted pageshow must reread what the jar holds; a local change shows at once.
 */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { ConsentContext } from "@ohmail/app-logic/consent";
import { afterVerbKeyFor } from "@ohmail/app-logic/press/after-verb";
import { imageQualityKeyFor } from "@ohmail/app-logic/write/image-quality";
import { mailboxChipKey, subjectDisplayKey } from "@ohmail/app-logic/storage/persisted-ui";
import { useReadingChoices } from "../../src/settings/browser/GeneralSettings.js";

const scope = "reading-dials";
const subjectKey = subjectDisplayKey(scope);
const chipKey = mailboxChipKey(scope);
const verbKey = afterVerbKeyFor(scope);
const qualityKey = imageQualityKeyFor(scope);

function wrapper({ children }: { children: ReactNode }) {
  return <ConsentContext.Provider value={{} as never}>{children}</ConsentContext.Provider>;
}

function dispatch(event: Event) {
  act(() => {
    window.dispatchEvent(event);
  });
}

function storageFor(key: string) {
  dispatch(new StorageEvent("storage", { key, storageArea: localStorage }));
}

it("refreshes the reading dials when another tab writes or the tab wakes", () => {
  const { result, unmount } = renderHook(() => useReadingChoices(scope), { wrapper });
  try {
    // Case one: another tab sets the subject; a storage event rereads it.
    localStorage.setItem(subjectKey, "each");
    storageFor(subjectKey);
    expect(result.current.subject.value).toBe("each");

    // Case two: another tab sets chip, verb and quality; a persisted pageshow rereads all of them.
    localStorage.setItem(chipKey, "on");
    localStorage.setItem(verbKey, "close");
    localStorage.setItem(qualityKey, "original");
    dispatch(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(result.current.mailboxChip.value).toBe(true);
    expect(result.current.afterVerb.value).toBe("close");
    expect(result.current.imageQuality.value).toBe("original");

    // A local change still shows at once, and a newer answer from another tab still arrives.
    act(() => result.current.subject.set("head"));
    expect(result.current.subject.value).toBe("head");
    localStorage.setItem(subjectKey, "each");
    storageFor(subjectKey);
    expect(result.current.subject.value).toBe("each");
  } finally {
    unmount();
    for (const key of [subjectKey, chipKey, verbKey, qualityKey]) localStorage.removeItem(key);
  }
});
