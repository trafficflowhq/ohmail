"use client";

/**
 * THE DEMO'S SHELL: invented mail in the frame. The frame lays out by the window, which a server does not know, so
 * the server and the first client render draw an opening state. The provider and frame mount after hydration.
 */
import { NO_PANE_PARTS } from "@ohmail/app/mail";
import { useMemo, type ReactNode } from "react";
import { NONE, type HostDevice } from "@ohmail/app/host";
import { giveDemoWorld } from "@ohmail/app-logic/session/demo-world";
import { browserMailParts, MailFrame, useBrowserMail } from "../../shell/browser-mail";
import { EngineProvider, useEngine } from "../../shell/engine";
import { useAppLocale } from "../../shell/LocaleContext";
import { WebGeneralPane } from "../mailbox/WebGeneralPane";
import { WebRulesPane } from "../mailbox/WebRulesPane";
import { WebTagsPane } from "../mailbox/WebTagsPane";
import { DemoGate, useHydrated } from "./DemoGate";
import { DEMO_ABOUT, DemoNotificationsPane } from "./DemoSettings";
import { demoHost, inventedMail, type DemoSays } from "./host";

giveDemoWorld(inventedMail);

/** The anonymous browser's device choices and sections over its invented mail. */
const DEMO_MAIL_PARTS = browserMailParts({
  ...NO_PANE_PARTS,
  general: WebGeneralPane,
  notifications: DemoNotificationsPane,
  rules: WebRulesPane,
  tags: WebTagsPane,
  about: DEMO_ABOUT.render,
});

/** The demo's frame over the engine it stands on, with the mail ground: without an account. */
export function DemoFrame({ says }: { says: DemoSays }) {
  const engine = useEngine();
  const frame = useBrowserMail(NONE, DEMO_MAIL_PARTS);
  /* The language's controls the page wraps around the demo, as the host contract takes them. */
  const controls = useAppLocale();
  const drawnLocale = controls?.locale;
  const adoptLocale = controls?.adoptLocale;
  const language = useMemo(
    (): HostDevice["language"] =>
      drawnLocale === undefined || adoptLocale === undefined ? NONE : { locale: drawnLocale, adoptLocale },
    [drawnLocale, adoptLocale],
  );
  const host = useMemo(() => demoHost(engine, frame, says, language), [engine, frame, says, language]);
  return <MailFrame host={host} />;
}

export function DemoShell({ serverDemo, says, opening }: { serverDemo: boolean; says: DemoSays; opening?: ReactNode }) {
  if (!useHydrated()) return <DemoGate serverDemo={serverDemo} opening={opening} />;
  return (
    <EngineProvider demo={serverDemo}>
      <DemoFrame says={says} />
    </EngineProvider>
  );
}
