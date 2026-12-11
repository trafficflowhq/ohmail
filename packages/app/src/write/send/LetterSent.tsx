/**
 * THE NEW LETTER, SENT: the column becomes the conversation it started, its subject as the heading and the message
 * as the one sheet under it, saying what its send says (`Outgoing`). Undo, inside its window, brings the letter
 * back as it was written.
 */
import { ReadingHead, Sheet } from "@ohmail/ui/mail";
import { COMPOSE_SEND_KEY } from "@ohmail/app-logic/writing/mail-send";
import { useFrame } from "../../frame/commands.js";
import type { PaneProps } from "../../frame/contract.js";
import { NONE } from "../../host/index.js";
import { LetterBody } from "../../reader/body/LetterBody.js";
import { PartsContext } from "../../reader/parts.js";
import type { ReaderParts } from "../../reader/ports.js";
import { useText } from "../../text/index.js";
import { useWriting } from "../above.js";
import { Outgoing } from "./Outgoing.js";

const standaloneParts: ReaderParts = {
  body: LetterBody,
  files: NONE,
  pictures: NONE,
  look: NONE,
  sentCopy: NONE,
  reply: NONE,
  invitation: NONE,
};
const useStandaloneParts = () => standaloneParts;

export function LetterSent({ plan }: PaneProps) {
  const t = useText("write");
  const w = useWriting();
  const { reader } = useFrame().host.features;
  const useReaderParts = reader === NONE ? useStandaloneParts : (reader.useHeldParts ?? useStandaloneParts);
  const parts = useReaderParts();
  const subject = w.outgoing(COMPOSE_SEND_KEY)?.subject?.trim();
  return (
    <Sheet
      kind="reading"
      extendTop={plan.device !== "phone"}
      flushFoot
      label={t("letter")}
      back={plan.device === "phone" ? { word: t("back"), onPress: w.closeCompose } : undefined}
      title={plan.device === "phone" ? subject : undefined}
      head={<ReadingHead reserveThreadRoom subject={plan.device === "phone" ? undefined : subject} />}
    >
      <PartsContext.Provider value={{ ...standaloneParts, ...parts }}>
        <Outgoing lane={COMPOSE_SEND_KEY} messageId={null} />
      </PartsContext.Provider>
    </Sheet>
  );
}
