"use client";

import { useConsent } from "@ohmail/app-logic/consent";
import { useShellSetup } from "@ohmail/app-logic/doors/setup-resume";
import { useResolvedDemoMode } from "@ohmail/app-logic/engine";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { useFrame } from "../../frame/index.js";
import { NONE } from "../../host/index.js";

/** The resume, once per tab; answers where a person with no mailbox connects one on this host, or null. */
export function useSetupAtBoot(): string | null {
  const { host } = useFrame();
  const demo = useResolvedDemoMode();
  const { mailboxes: facts } = useMailState();
  const consent = useConsent();
  const { firstRun } = host.wires;
  const door = host.setup === NONE ? firstRun : host.setup;
  return useShellSetup(door === NONE ? undefined : door, demo, facts, consent) ?? null;
}

export { SetupHrefContext } from "../../mailboxes/connection.js";
