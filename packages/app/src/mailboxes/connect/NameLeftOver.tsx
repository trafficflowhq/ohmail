import type { ReactNode } from "react";
import { Button, RefusalLine } from "@ohmail/ui/base";
import { SettingActs } from "@ohmail/ui/mail";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import type { NameLeft } from "@ohmail/app-logic/mailboxes/connect/name-left";
import type { Text } from "../../text/index.js";

/** The mailbox is connected, under a name the person had cleared: said as it is, with the way to take it off again. */
export function NameLeftOver({ left, words }: { left: NameLeft; words: Text }): ReactNode {
  return (
    <div className="mbx-connect-part">
      <RefusalLine alert start>
        {words("nameLeft", {
          address: left.address === null ? "" : displayAddress(left.address),
          name: left.name,
        })}
      </RefusalLine>
      <SettingActs>
        <Button size="l" busy={left.busy} onPress={left.retry}>
          {words("nameLeftRetry")}
        </Button>
        <Button kind="quiet" size="l" wrap disabled={left.busy} onPress={left.keep}>
          {words("nameLeftKeep", { name: left.name })}
        </Button>
      </SettingActs>
    </div>
  );
}
