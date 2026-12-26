/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider } from "@ohmail/app/text";
import { NONE } from "@ohmail/app/host";
import { MailboxesPane } from "@ohmail/app/mailboxes";
import { mailboxOnTheWeb } from "../../../packages/app/src/mailboxes/pane/sign-in-again.js";
import { flushRenderedLinks, setRenderedLinksBatchSink, watchDocumentLinks } from "@ohmail/letter-body/links";
import { enableExternalLinks, interceptLinkClicks } from "@ohmail/app-logic/session/open-external";
import accountWords from "../../../packages/app/messages/account.en.json";
import frameWords from "../../../packages/app/messages/frame.en.json";
import mailboxWords from "../../../packages/app/messages/mailboxes.en.json";
import sharedWords from "../../../packages/app/messages/shared.en.json";
import { reportRenderedLinksToShell } from "../src/native.js";
import { desktopMailboxWire } from "../src/local-mailboxes-wire.js";

/**
 * A HOSTED ACCOUNT'S COPY LEADS TO THE WEB FORM OF A REFUSED MAILBOX, and the shell opens an address only when the
 * window drew it as a link and said so (`rendered_links.rs`, whose own tests hold this address). The links are armed
 * here as `main.tsx` arms them: what is told to the shell and what is then asked of it have to be one address.
 */
afterEach(() => {
  setRenderedLinksBatchSink(null);
  delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
  cleanup();
});

it("the press asks the shell for the very address the window told it, before it asks", () => {
  const steps: Array<[string, unknown]> = [];
  (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command: string, payload: { urls?: string[][] }) => { steps.push([command, payload.urls?.flat()]); },
  };
  vi.spyOn(window, "open").mockImplementation((url) => { steps.push(["open", String(url)]); return null; });
  enableExternalLinks();
  const stop = interceptLinkClicks(document, { trustSameOrigin: true });
  setRenderedLinksBatchSink(reportRenderedLinksToShell);
  const release = watchDocumentLinks(document);
  const refused = {
    id: "0a000000-0000-4000-8000-000000000001", address: "studio@brightloom.example", provider: "gmail", status: "error", errorCode: "auth",
    disabledReason: null, syncBlockedReason: null, syncBlockedSince: null, lastSyncAt: null, authKind: "password", organizerRole: "organizer",
  };
  try {
    const view = render(
      <TextProvider locale="en" messages={{ ...accountWords, ...frameWords, ...mailboxWords, ...sharedWords }} timeZone="UTC">
        <MailboxesPane
          wire={desktopMailboxWire(false, NONE)} capability="resyncAndOut" service="managed" connect={NONE} factor={NONE} calendar={NONE}
          opened={refused.id} stage={false} subscriptionPane={false} go={() => undefined} hidden={() => false} signInOnWeb={mailboxOnTheWeb}
          ground={{ roster: [refused] as never, importing: false, refresh: () => undefined, sync: () => undefined }}
        />
      </TextProvider>,
    );
    const row = within(view.getByRole("group", { name: refused.address }));
    fireEvent.click(row.getByRole("link", { name: mailboxWords.mailboxes.signInAgainAction }));
    flushRenderedLinks();
    const at = `https://ohmail.app/login#/settings/mailboxes?mailbox=${refused.id}`;
    const asked = steps.findIndex(([what]) => what === "open");
    expect(steps[asked]).toEqual(["open", at]);
    expect(steps.slice(0, asked)).toContainEqual(["rendered_links_batch", [at]]);
  } finally {
    release();
    stop();
  }
});
