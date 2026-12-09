import { createRoot } from "react-dom/client";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import type { FirstRunGround } from "@ohmail/app-logic/mailboxes/first-run/ground";
import { Frame } from "../../../src/frame/Frame.js";
import { NONE, type FirstRunWire } from "../../../src/host/index.js";
import { firstRunStage } from "../../../src/mailboxes/first-run/stage.js";
import { TextProvider } from "../../../src/text/index.js";
import frame from "../../../messages/frame.en.json" with { type: "json" };
import mailboxes from "../../../messages/mailboxes.en.json" with { type: "json" };
import { fakeHost, NO_ENGINE } from "../../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../../support/fake-window.js";

const root = document.getElementById("app")!;
const phone = document.documentElement.dataset.device === "phone";
const name = "The local mail organizer on the shared home server and its backup installation";
const holder = root.hasAttribute("data-held")
  ? { kind: "local", name, since: new Date(Date.UTC(2026, 10, 1)).toISOString() }
  : null;

const ground: FirstRunGround = {
  rows: [
    {
      id: "box" as MailboxId,
      address: "box@example.invalid",
      organizerRole: "reader",
      organizedBy: holder,
      ...(holder ? { holderSince: "1 November" } : {}),
      organizerState: null,
      organizerChecked: true,
      organizeConsentedAt: null,
      initialImportCompletedAt: null,
    },
  ],
  account: { onboardingCompletedAt: null },
  accountOrganizer: null,
  drawn: () => {},
  refresh: async () => {},
  about: () => ({
    queuedSenders: 0,
    pull: { screened: 0, history: 0, pulled: 0, whole: false },
    sender: null,
    queueSettling: false,
    rereadQueue: async () => {},
  }),
};
const verbs: FirstRunWire = {
  ai: "off",
  organize: async () => "stored",
  probeMessage: () => null,
  complete: async () => {},
};
const { host } = fakeHost({
  engine: NO_ENGINE,
  service: "self",
  scope: "test-account",
  address: fakeAddress("#/first-run"),
  window: fakeWindow(phone ? "phone" : "desktop"),
  stages: {
    firstRun: firstRunStage({
      factor: NONE,
      pair: NONE,
      aiProvider: NONE,
      calendar: NONE,
      ground: () => ground,
    }),
  },
});

createRoot(root).render(
  <TextProvider locale="en" messages={{ ...frame, ...mailboxes }} timeZone="UTC">
    <Frame
      host={{
        ...host,
        capabilities: { ...host.capabilities, firstRunDoor: "selfhost" },
        wires: { ...host.wires, firstRun: verbs },
      }}
    />
  </TextProvider>,
);
