/**
 * THE DOCK'S OWN SEND, where no panel stands under it (a short window, a phone): the one ink capsule in the
 * composer's foot, first as in the panel of a new letter, with the rest of the reply's verbs behind More after it.
 * Where Discard is the only other verb it stands after Send itself, and no More is drawn. It wears the same gate as the
 * panel's Send: off while the reply may not go or is on its way; past the draft ceiling and with nothing to send it
 * stays pressable and its press says why.
 */
import { useState } from "react";
import { Button, Menu, MenuItem } from "@ohmail/ui/base";
import { SEND_IN_FLIGHT_PHASES } from "@ohmail/app-logic/writing/mail-send";
import { useText } from "../../text/index.js";
import { useWriting } from "../above.js";
import type { WriteReply } from "../ports.js";
import type { useReplyGate } from "../reply-gate.js";
import { sendWaits } from "../verbs/Verbs.js";

export function DockSend({
  reply,
  gate,
  onSend,
  bare = false,
}: {
  readonly reply: WriteReply;
  readonly gate: ReturnType<typeof useReplyGate>;
  readonly onSend: () => void;
  /** Send alone: the line a reply is put aside as has no room for More. */
  readonly bare?: boolean;
}) {
  const t = useText("write");
  const tr = useText("reply");
  const more = useText("frame")("dock.more");
  const w = useWriting();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const going = SEND_IN_FLIGHT_PHASES.has(reply.send.phase);
  const waits = sendWaits(reply.send.phase);
  const says = gate.tooLong || gate.empty.empty;
  const done = w.sendReplyAndDone(reply.messageId);
  const close = (): void => setAnchor(null);
  const discard = (): void => (waits ? w.closeReply : w.discardReply)();
  return (
    <>
      <Button
        kind="ink"
        icon="send"
        sends={says ? "refused" : true}
        disabled={going || (!gate.mayGo && !says)}
        busy={reply.send.phase === "sending"}
        onPress={onSend}
      >
        {t("send")}
      </Button>
      {bare ? null : done === null ? (
        <Button kind="quiet" size="s" icon="trash" disabled={going && !waits} onPress={discard}>
          {t("discard")}
        </Button>
      ) : (
        <Button
          kind="quiet"
          size="s"
          icon="more"
          label={more}
          opens="menu"
          expanded={anchor !== null}
          onPress={(event) => setAnchor(event.currentTarget)}
        />
      )}
      {anchor && done !== null ? (
        <Menu open portal anchor={anchor} label={more} onClose={close} anchored up right>
          <MenuItem
            icon="check"
            disabled={going || !gate.mayGo}
            onPress={() => {
              close();
              done();
            }}
          >
            {tr("sendAndDone")}
          </MenuItem>
          <MenuItem
            icon="trash"
            disabled={going && !waits}
            onPress={() => {
              close();
              discard();
            }}
          >
            {t("discard")}
          </MenuItem>
        </Menu>
      ) : null}
    </>
  );
}
