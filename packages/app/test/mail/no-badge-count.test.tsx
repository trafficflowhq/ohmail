/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EngineContext } from "@ohmail/app-logic/engine";
import * as ohbox from "@ohmail/app-logic/ohbox";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { Frame } from "../../src/frame/Frame.js";
import { MailGround } from "../../src/mail/index.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress } from "../support/fake-window.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("only counts unread letters for an icon when the host has a badge", () => {
  const { engine } = fakeMail([letter("one")]);
  const { host } = fakeHost({
    engine,
    service: "self",
    scope: "acct-1",
    address: fakeAddress("#/history"),
    places: {
      history: {
        id: "history",
        body: "history",
        rail: null,
        panes: { kind: "wide", Wide: () => <p>History</p> },
      },
    },
    above: MailGround,
  });
  const count = vi.spyOn(ohbox, "useOhboxUnread");
  const draw = (device: typeof host.device) => (
    <EngineContext.Provider value={{ engine, demo: false, serverDemo: false, sync: SYNC_SETTLED }}>
      <TextProvider locale="en" messages={WORDS.en} timeZone="UTC">
        <Frame host={{ ...host, device }} />
      </TextProvider>
    </EngineContext.Provider>
  );
  const page = render(draw(host.device));
  expect(count).not.toHaveBeenCalled();
  const badge = vi.fn();
  page.rerender(draw({ ...host.device, badge }));
  expect(count).toHaveBeenCalled();
  expect(badge).toHaveBeenCalled();
});
