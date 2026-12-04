import type { EngineMessage } from "@ohmail/wire";
import type { OutgoingPress } from "./shell-compose.js";

export function composeLandingMessage(
  landingId: string,
  press: OutgoingPress,
  scope: string,
  fromAddress: string | null,
  attachmentCount: number,
): EngineMessage {
  return {
    id: landingId,
    accountId: scope,
    mailboxId: press.mailboxId ?? "",
    threadId: null,
    messageIdHeader: null,
    subject: press.subject ?? "",
    from: { name: null, address: fromAddress ?? "" },
    to: [...press.to],
    cc: [...press.cc],
    date: new Date(press.at).toISOString(),
    folder: "Sent" as EngineMessage["folder"],
    snippet: press.body.slice(0, 240),
    unread: false,
    hasAttachments: attachmentCount > 0,
    attachmentCount,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: new Date(press.at).toISOString(),
    local: true,
  };
}
