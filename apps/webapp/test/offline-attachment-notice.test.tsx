/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NetworkContext } from "@ohmail/app-logic/session/browser-online";
import type { ReaderFileList, ReaderFiles } from "../../../packages/app/src/reader/index.js";
import { ReaderFilesFixture } from "./fixtures/reader-files";

/**
 * On a train the files list failed for want of a line, and the reader said "Check your connection and try
 * again." — the same sentence as a failure the device could still answer, with nothing to press. Offline,
 * the check that failed is the line itself, so the notice must name what could not be checked: attachments.
 */

afterEach(() => {
  cleanup();
});

/** A file door that holds `list` for every letter. */
function doorOf(list: ReaderFileList): ReaderFiles {
  return {
    hold: () => () => undefined,
    itemsOf: () => list,
    open: () => undefined,
    ensure: () => undefined,
    downloadAll: () => undefined,
    downloadingAll: () => false,
    cidImagesOf: () => new Map(),
    needCidImages: () => undefined,
  };
}

/** A network reading the test turns by hand; `online()` flips it and notifies the hook's subscribers. */
function networkOf() {
  const listeners = new Set<() => void>();
  let reading = false;
  return {
    value: {
      read: () => reading,
      subscribe: (changed: () => void) => {
        listeners.add(changed);
        return () => {
          listeners.delete(changed);
        };
      },
    },
    online: () => {
      reading = true;
      for (const notify of listeners) notify();
    },
  };
}

function mountNotice(list: ReaderFileList, network: ReturnType<typeof networkOf>, locale: "en" | "de" = "en") {
  render(
    <NetworkContext.Provider value={network.value}>
      <ReaderFilesFixture files={doorOf(list)} messageId="m1" locale={locale} />
    </NetworkContext.Provider>,
  );
}

/** The list's own row: its sentence, said as an alert. */
const row = (): HTMLElement | null => screen.queryByRole("alert");
const sentence = (): string => (row()?.textContent ?? "").trim();

describe("the files list names the check that failed when the line is down", () => {
  it("a failed network list without a retry button names attachments, in both languages", () => {
    mountNotice({ state: "failed", code: "network", retryable: false, onRetry: () => {} }, networkOf());
    expect(sentence()).toBe("Offline. Can't check for attachments.");
    expect(screen.queryByRole("button")).toBeNull();

    cleanup();
    mountNotice({ state: "failed", code: "network", retryable: false, onRetry: () => {} }, networkOf(), "de");
    expect(sentence()).toBe("Offline. Anhänge lassen sich nicht prüfen.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the automatic retry says the same; the first load stays silent and a ready list shows no notice", () => {
    mountNotice({ state: "loading", retrying: true, code: "network" }, networkOf());
    expect(sentence()).toBe("Offline. Can't check for attachments.");
    expect(screen.queryByRole("button")).toBeNull();

    cleanup();
    mountNotice({ state: "loading" }, networkOf());
    expect(row(), "a first load is not worth a sentence").toBeNull();

    cleanup();
    mountNotice({ state: "ready", items: [] }, networkOf());
    expect(row(), "a ready list is not a failure").toBeNull();
  });

  it("the line coming back returns the network sentence, and a timeout stays a timeout offline", () => {
    const network = networkOf();
    mountNotice({ state: "failed", code: "network", retryable: true, onRetry: () => {} }, network);
    expect(sentence()).toBe("Offline. Can't check for attachments.");
    expect(screen.queryByRole("button"), "no press can reach the server now").toBeNull();
    act(() => network.online());
    expect(sentence()).toContain("Check your connection and try again.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();

    cleanup();
    const slow = networkOf();
    mountNotice({ state: "failed", code: "timeout", retryable: true, onRetry: () => {} }, slow);
    expect(sentence()).toBe("ohmail didn't answer in time.");
    expect(screen.queryByRole("button"), "no press can reach the server now").toBeNull();
    act(() => slow.online());
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  });
});