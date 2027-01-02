import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { readLetterBody } from "../reader/open-conversation.js";
import { writtenDateTime } from "../text/format.js";

export interface QuotedMessage {
  id: string;
  text: string;
}

export async function loadQuotedHistory(
  engine: OhmailEngine,
  messageId: string,
  forward: boolean,
): Promise<QuotedMessage[]> {
  const mirrored = engine.read().get<EngineMessage>("message", messageId);
  const parent = mirrored ?? engine.verbRead().get<EngineMessage>("message", messageId);
  if (!parent || engine.messageIsGone(messageId)) return [];
  if (!forward && parent.sensitivity?.no_forward === true) return [];
  if (!mirrored && parent.body === undefined) {
    const body = await engine.readBodyOffMirror(messageId);
    return body.state === "ready" && !body.withheld && !engine.messageIsGone(messageId)
      ? [quote(parent, body.text)]
      : [];
  }
  await engine.hydrateBodies([messageId], { urgent: true });
  if (engine.messageIsGone(messageId)) return [];
  const body = readLetterBody(engine, parent);
  return body.state === "full" ? [quote(parent, body.text)] : [];
}

function quote(message: EngineMessage, text: string): QuotedMessage {
  const from = message.from.name || message.from.address;
  const date = message.time ?? writtenDateTime(message);
  return { id: message.id, text: `${from}${date ? ` · ${date}` : ""}\n${text}` };
}
