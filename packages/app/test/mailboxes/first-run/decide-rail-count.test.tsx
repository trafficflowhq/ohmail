import { chromium, pageOf } from "../../support/browser-page.js";
/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FirstRunAbout,
  FirstRunGround,
  FirstRunRow,
} from "@ohmail/app-logic/mailboxes/first-run/ground";
import { resetDecisionAskedForTests } from "@ohmail/app-logic/mailboxes/first-run/decision-asked";
import type { FrameHost } from "../../../src/frame/contract.js";
import { Frame } from "../../../src/frame/Frame.js";
import { NONE, type FirstRunWire, type HostCapabilities } from "../../../src/host/index.js";
import { firstRunStage, type FirstRunSlots } from "../../../src/mailboxes/first-run/index.js";
import { TextProvider } from "../../../src/text/index.js";
import frame from "../../../messages/frame.en.json" with { type: "json" };
import screener from "../../../messages/screener.en.json" with { type: "json" };
import { fakeHost, NO_ENGINE } from "../../support/fake-host.js";
import { fakeAddress, movable } from "../../support/fake-window.js";
import { O, WORDS, factorButtons, id } from "../connect/support.js";

const MESSAGES = { ...WORDS, ...frame, ...screener } as never;
const settle = (): Promise<void> => act(async () => {});

const MAILBOX: FirstRunRow = {
  id: id("mbx-1"),
  address: "me@lichtgrat.example",
  organizerRole: "organizer",
  organizedBy: null,
  organizerChecked: true,
  organizeConsentedAt: new Date(Date.UTC(2026, 10, 1)).toISOString(),
  initialImportCompletedAt: new Date(Date.UTC(2026, 10, 2)).toISOString(),
  importOver: true,
};

/** One sender waiting in the queue, `count` senders in all: the decide screen stands on the first of them. */
function about(count: number): FirstRunAbout {
  return {
    queuedSenders: count,
    pull: { screened: 0, history: 0, pulled: 12, whole: false },
    sender: {
      name: "Rig Sender",
      address: "rig@rig.example",
      held: 3,
      waiting: count,
      many: false,
      since: "two days ago",
      decide: () => {},
    },
    queueSettling: false,
    rereadQueue: async () => {},
  };
}

function ground(count: number): FirstRunGround {
  return {
    rows: [MAILBOX],
    account: { onboardingCompletedAt: null },
    accountOrganizer: null,
    about: () => about(count),
    refresh: async () => {},
    drawn: () => {},
  };
}

function verbs(): FirstRunWire {
  return {
    ai: "off",
    probeMessage: () => null,
    organize: vi.fn<FirstRunWire["organize"]>(async () => "stored"),
    complete: vi.fn<FirstRunWire["complete"]>(async () => {}),
  } satisfies FirstRunWire;
}

function stage(count: number) {
  const facts = movable(ground(count));
  function useGround(): FirstRunGround {
    return useSyncExternalStore(facts.subscribe, facts.read);
  }
  const slots: FirstRunSlots = {
    factor: factorButtons([]),
    pair: NONE,
    aiProvider: NONE,
    calendar: NONE,
    ground: useGround,
  };
  const made = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    stages: { firstRun: firstRunStage(slots) },
    address: fakeAddress("#/first-run"),
  });
  const capabilities: HostCapabilities = { ...made.host.capabilities, firstRunDoor: "cloud" };
  const host: FrameHost = {
    ...made.host,
    capabilities,
    wires: { ...made.host.wires, firstRun: verbs(), connect: NONE },
  };
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="UTC">
      <Frame host={host} />
    </TextProvider>,
  );
  return facts;
}

beforeEach(() => {
  sessionStorage.clear();
  resetDecisionAskedForTests();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const railLabel = (): string =>
  screen.getByRole("img", { name: /First decisions/ }).getAttribute("aria-label")!;

describe("the guided decision rail", () => {
  it("one sender waits: the screen names them and the rail counts no screens past the question", async () => {
    stage(1);
    await settle();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Rig Sender");
    expect(railLabel()).toBe("Step 5 of 5, First decisions");
  });

  it("the rail gives no sub-count when many more senders are waiting", async () => {
    stage(43);
    await settle();
    expect(railLabel()).toBe("Step 5 of 5, First decisions");
  });
});

it("leaves the standard inset inside the desktop sender group's focus ring", async () => {
  stage(1);
  await settle();
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const html = document.body.innerHTML;
    const root = 'data-device="desktop" data-scheme="light" data-touch="0"';
    await tab.setContent(pageOf({ html, root }, "", ["packages/app/src/mailboxes/first-run/placement.css"]));
    const group = tab.getByRole("group", { name: "Rig Sender" });
    await group.focus();
    expect(
      await group.evaluate((node) => {
        const style = getComputedStyle(node);
        return style.padding === style.gap && parseFloat(style.padding) > 0;
      }),
    ).toBe(true);
  } finally {
    await browser.close();
  }
}, 60_000);
