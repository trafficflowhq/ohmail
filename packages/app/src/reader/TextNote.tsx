import type { MessageBody } from "@ohmail/wire";
import { DamageNote } from "./DamageNote.js";
import { useParts } from "./parts.js";
import { SealedNote } from "./SealedNote.js";

/** The one note over a text that is here: it arrived damaged, or its words are locked in the letter's files. */
export function TextNote({ messageId, body }: { messageId: string; body: MessageBody }) {
  const { files } = useParts();
  if (body.state !== "full") return null;
  if (body.damaged) return <DamageNote />;
  return <SealedNote messageId={messageId} body={body} files={files} />;
}
