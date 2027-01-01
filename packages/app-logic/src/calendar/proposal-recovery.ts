/** A counterproposal an earlier calendar copy left behind, sent again under its own key once the person agrees. */
import type { CalendarWriteQueue, CalendarWriteTransport } from "@ohmail/client-engine/calendar-writes";

export function proposalRecovery(queue: CalendarWriteQueue, transport: CalendarWriteTransport) {
  return transport.recoverProposal
    ? {
        recoveredProposals: () => queue.recoveredProposals(),
        reviewProposal: (key: string, send: boolean) => queue.reviewProposal(key, send),
      }
    : {};
}
