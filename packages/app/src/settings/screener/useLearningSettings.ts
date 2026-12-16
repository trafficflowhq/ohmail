import { liveMailboxes } from "@ohmail/app-logic/mail-state/mail-state";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state";
import { useDemoMode } from "@ohmail/app-logic/engine";
import { useFrame } from "../../frame/commands.js";
import { NONE } from "../../host/index.js";
import type { ScreenerLearner, ScreenerNeedsAction } from "./model.js";
import { useActionWire } from "../../action/wire.js";

export function useScreenerLearningSettings(): ScreenerLearner | null {
  const { host, commands } = useFrame();
  const mailboxes = liveMailboxes(useMailboxFacts());
  const demo = useDemoMode();
  const wire = host.wires.screening;
  if (demo || wire === NONE || !wire.readLearning || !wire.changeLearning) return null;
  return {
    read: wire.readLearning,
    change: wire.changeLearning,
    metered: host.capabilities.service === "managed",
    openAiSettings:
      host.features.ai === NONE ? undefined : () => commands.go({ place: "settings", sub: "ai" }),
    mailboxes: (mailboxes ?? []).map((mailbox) => ({ id: mailbox.id, label: mailbox.address })),
  };
}

/** Action's settings where the host's screening wire carries them; none in the demo. */
export function useNeedsActionSettings(): ScreenerNeedsAction | null {
  const { host, commands } = useFrame();
  const wire = useActionWire();
  if (wire === null) return null;
  return {
    read: wire.read,
    change: wire.change,
    metered: host.capabilities.service === "managed",
    openAiSettings:
      host.features.ai === NONE ? undefined : () => commands.go({ place: "settings", sub: "ai" }),
  };
}
