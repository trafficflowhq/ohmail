/**
 * THE NEW LETTER, SENT: the column becomes the conversation it started, its subject as the heading and the message
 * as the one sheet under it, saying what its send says (`Outgoing`). Undo, inside its window, brings the letter
 * back as it was written.
 */
import { ReadingHead, Sheet } from "@ohmail/ui/mail";
import { COMPOSE_SEND_KEY } from "@ohmail/app-logic/writing/mail-send";
import type { PaneProps } from "../../frame/contract.js";
import { useText } from "../../text/index.js";
import { useWriting } from "../above.js";
import { Outgoing } from "./Outgoing.js";

export function LetterSent({ plan, onBack }: PaneProps & { onBack?: () => void }) {
  const t = useText("write");
  const w = useWriting();
  const subject = w.outgoing(COMPOSE_SEND_KEY)?.subject?.trim();
  return (
    <Sheet
      kind="reading"
      label={t("letter")}
      back={plan.device === "phone" ? { word: t("back"), onPress: onBack ?? w.closeCompose } : undefined}
      head={
        <div className="write-out-head">
          <ReadingHead subject={subject || undefined} />
        </div>
      }
    >
      <Outgoing lane={COMPOSE_SEND_KEY} messageId={null} phone={plan.device === "phone"} />
    </Sheet>
  );
}
