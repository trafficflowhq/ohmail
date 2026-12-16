import { MailboxesPane, type MailboxOperations } from "@ohmail/app/mailboxes";
import { NONE } from "@ohmail/app/host";
import { desktopMailboxWire } from "../src/local-mailboxes-wire.js";

/** Compatibility cases without a mounted frame still use the shared pane and the bridge. */
export function mailboxOperations(door: string | null) {
  const capabilities = door === "cloud"
    ? { mailboxes: "resyncAndOut", service: "managed" } as const
    : { mailboxes: "here", service: "ownComputer" } as const;
  const wire = desktopMailboxWire(door !== "cloud", NONE);
  const render: MailboxOperations["render"] = (controls, roster) => (
    <MailboxesPane
      controls={controls}
      wire={wire}
      capability={capabilities.mailboxes}
      service={capabilities.service}
      connect={NONE}
      factor={NONE}
      calendar={NONE}
      opened={null}
      stage={false}
      subscriptionPane={false}
      go={() => undefined}
      ground={{ roster, importing: false, refresh: () => undefined, sync: () => undefined }}
      hidden={() => false}
    />
  );
  return { capabilities, render };
}
