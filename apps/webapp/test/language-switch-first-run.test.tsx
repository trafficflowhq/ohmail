/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostLanguage } from "../../../packages/app/src/host/device.js";
import { Page } from "@ohmail/ui/base";
import { Frame } from "../../../packages/app/src/frame/Frame.js";
import { useStageOwed } from "../../../packages/app/src/frame/commands.js";
import { ConsentContext } from "../../../packages/app-logic/src/consent/consent-row.js";
import { fakeHost, NO_ENGINE } from "../../../packages/app/test/support/fake-host.js";
import { fakeAddress } from "../../../packages/app/test/support/fake-window.js";
import { FRAME_WORDS } from "../../../packages/app/test/support/frame-words.js";
import { TextProvider } from "../../../packages/app/src/text/index.js";
import { mountStage, stageRow } from "./_first-run-stage.js";

const language = (): HostLanguage => ({
  locale: "en",
  setLocale: vi.fn(async () => {}),
  adoptLocale: vi.fn(async () => {}),
  languageAria: "Language",
});

afterEach(cleanup);

describe("the first-run language choice", () => {
  it("is present on the first setup run", async () => {
    const stage = await mountStage({
      rows: [stageRow()],
      at: "#/first-run?mailbox=mb-1",
      language: language(),
    });
    expect(stage.el.querySelector(".oh-page-top .oh-page-corner .fr-language-switch")).not.toBeNull();
    stage.unmount();
  });

  /* The sent review: "212 people you wrote to", opened from Settings, and offered again when a new mailbox's
     Sent mail arrives. Both stand through the frame with NO stage in the address (the seed review), for an account
     whose setup was left long ago. The stage's body is a stand-in kit page (the switch stands in a page's top line); the
     switch is the frame's to offer or not, never the body's. */
  function review(consent: { onboardingKnown: boolean; onboardingCompletedAt: string | null }) {
    function ReviewOwed({ children }: { children: React.ReactNode }) {
      useStageOwed("firstRun", true);
      return children;
    }
    const made = fakeHost({
      engine: NO_ENGINE,
      service: "self",
      scope: "acct-1",
      address: fakeAddress("#/settings"),
      language: language(),
      places: { ohbox: { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "wide", Wide: () => <p>Settings</p> } } },
      stages: {
        firstRun: {
          id: "firstRun",
          Body: () => (
            <Page acts={null}>
              <h1>212 people you wrote to</h1>
            </Page>
          ),
        },
      },
      above: ReviewOwed,
    });
    render(
      <TextProvider locale="en" messages={FRAME_WORDS.en as never} timeZone="UTC">
        <ConsentContext.Provider value={consent as never}>
          <Frame host={made.host} />
        </ConsentContext.Provider>
      </TextProvider>,
    );
    const stage = document.querySelector(".fr-stage");
    expect(stage?.textContent).toContain("212 people you wrote to");
    return stage;
  }

  it("is absent on the sent review opened from Settings for an onboarded account", () => {
    const stage = review({ onboardingKnown: true, onboardingCompletedAt: "2026-03-01T11:30:00.000Z" });
    expect(stage?.querySelector(".fr-language-switch")).toBeNull();
    expect(document.querySelector(".fr-language-switch")).toBeNull();
  });

  it("is absent on the sent review even while setup was never left: the review is no first setup step", () => {
    review({ onboardingKnown: true, onboardingCompletedAt: null });
    expect(document.querySelector(".fr-language-switch")).toBeNull();
  });

  it("is absent on a run the address names before the live read answered", async () => {
    const stage = await mountStage({
      rows: [stageRow()],
      at: "#/first-run?mailbox=mb-1",
      language: language(),
      consent: { onboardingKnown: false },
    });
    expect(stage.el.querySelector(".fr-language-switch")).toBeNull();
    stage.unmount();
  });

  it("is absent on a later setup run", async () => {
    const stage = await mountStage({
      rows: [stageRow({ organizeConsentedAt: "2026-03-01T10:00:00.000Z" })],
      at: "#/first-run/again?mailbox=mb-1",
      account: { onboardingCompletedAt: "2026-03-01T11:30:00.000Z" },
      language: language(),
    });
    expect(stage.el.querySelector(".fr-language-switch")).toBeNull();
    stage.unmount();
  });
});
