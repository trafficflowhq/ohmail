/** Send leads the compact foot. More holds the other actions when a reply offers a choice of sends. */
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
      {bare ? null : (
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
      {anchor ? (
        <Menu open portal anchor={anchor} label={more} onClose={close} anchored up right>
          <MenuItem
            icon="clock"
            disabled={going || !gate.mayGo || w.planWaits || reply.mode === "forward"}
            onPress={() => {
              close();
              gate.setAnchor(anchor);
            }}
          >
            {t("later.verb")}
          </MenuItem>
          {done && (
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
          )}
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
