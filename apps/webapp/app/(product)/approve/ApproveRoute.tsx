"use client";

/**
 * `/approve` as the web serves it: the approval's page over the approval's own ceremony (`use-approve-door.ts`), which
 * settles whose browser this is first, reads the request and waits, keeps it across a sign-in, and retries the
 * confirm once a stale factor verifies in the one step-up dialog. The page draws what the ceremony holds and calls its
 * acts; the request id stays here.
 */
import { NONE } from "@ohmail/app/host";
import { ApprovePage, type ApproveDoor, type ApproveState } from "@ohmail/app/doors/approve";
import { apiConfigured } from "../../api-client";
import { WebDoor } from "../door-device";
import { useWebStepUp } from "../mailbox/StepUp";
import { useRefusalSentence } from "../refusal-sentence";
import type { ApprovalEntry } from "./approval-return";
import { useApproveDoor, type ApproveCeremony } from "./use-approve-door";

/** What the ceremony holds, as the page's state, in the order the card drew it. */
function stateOf(c: ApproveCeremony, request: string, entry: ApprovalEntry, say: (err: unknown) => string): ApproveState {
  if (!request) return { at: "bare" };
  const phone = c.asked ? c.asked.platform === "iOS" || c.asked.platform === "Android" : entry.phone === true;
  if (c.phase === "done" || c.phase === "tooLate") return { at: "done", phone, late: c.phase === "tooLate" };
  if (c.phase === "signingIn") return { at: "checking", phone, retryIn: null };
  if (c.phase === "declining" || c.phase === "checkingDecline") return { at: "declining", busy: c.busy, refusal: c.error };
  if (c.phase === "denied") return { at: "denied", phone };
  if (c.settled.kind === "refused") return { at: "refused", phone, said: say(c.settled.refusal) };
  if (c.settled.kind === "unchecked") return { at: "unchecked", phone };
  if (c.settled.kind === "none" && entry.afterSignIn) return { at: "gone", said: c.error, phone: true };
  const retryIn = c.retryAt !== null ? c.retryIn : null;
  if (c.loading || c.settled.kind !== "owner") return { at: "checking", phone, retryIn, canDeny: c.settled.kind === "owner" };
  if (c.phase === "readFailed") return { at: "unchecked", phone, canDeny: true };
  if (!c.asked) return { at: "gone", said: c.error, phone: entry.phone === true };
  if (c.asked.confirmedElsewhere) return { at: "handover", phone, elsewhere: true };
  if (c.browserCode && c.handingOver) return { at: "handover", phone };
  if (c.browserCode) return { at: "code", code: c.browserCode, remaining: c.remaining, busy: c.busy };
  if (c.asked.approved) return { at: "handover", phone, waitingForClaim: true };
  const label = c.asked.label?.replace(/^ohcal(?: · |$)/i, "") || (phone ? c.asked.platform : null);
  const minutes = Math.floor(Math.max(0, Date.now() - Date.parse(c.asked.requestedAt)) / 60_000);
  return {
    at: "ask",
    asked: {
      label: c.asked.codeRequired ? null : label || null,
      automatic: Boolean(c.asked.proofReturn),
      legacyApproval: c.asked.legacyApproval === true,
      codeRequired: c.asked.codeRequired === true,
      authenticator: c.authenticator,
      bindingRequired: c.asked.bindingRequired === true,
      browserCodeAvailable: c.asked.network === "different" && c.asked.browserCodeAvailable === true,
      networkUnknown: c.asked.network === "unknown",
      platform: c.asked.platform || null,
      minutes,
      network: c.asked.ipClass || null,
      // Only `different` says anything: an unknown or missing answer says nothing rather than guess.
      otherNetwork: c.asked.network === "different",
      account: c.named,
      remaining: c.remaining,
    },
    busy: c.busy,
    retryIn,
    refusal: c.error ?? c.note,
    factor: c.phase === "stepUp",
  };
}

type ApprovalProps = { request?: string } & ApprovalEntry;

export function ApproveRoute(props: ApprovalProps) {
  // A new request in this tab must never inherit the previous device, digits or pending press.
  return <RequestApproval key={props.request} {...props} />;
}

function RequestApproval({ request = "", ...entry }: ApprovalProps) {
  const c = useApproveDoor(request, entry);
  const say = useRefusalSentence();
  const stepUp = useWebStepUp(c.settled.kind === "owner" ? c.settled.accountId : null);
  const phone = c.asked?.platform === "iOS" || c.asked?.platform === "Android";
  const door: ApproveDoor = {
    app: c.app,
    state: stateOf(c, request, entry, say),
    ...(phone && c.browserCode ? { copyCode: c.copyCode, copied: c.copied } : {}),
    ...(c.asked?.totpProof && !c.asked.proofReturn ? { switchCode: c.switchCode } : {}),
    confirm: c.confirm,
    deny: c.deny,
    stepUp,
    factor: {
      onVerified: c.stepUpVerified,
      onCancel: c.stepUpCancelled,
      onDiscarded: c.stepUpDiscarded,
      onOwnerAbsent: c.settleAgain,
    },
  };
  return (
    <WebDoor>
      <ApprovePage door={apiConfigured() ? door : NONE} />
    </WebDoor>
  );
}
