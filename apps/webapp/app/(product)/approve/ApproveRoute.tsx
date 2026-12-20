"use client";

/**
 * `/approve` as the web serves it: the approval's page over the approval's own ceremony (`use-approve-door.ts`), which
 * settles whose browser this is first, reads the request and waits, keeps it across a sign-in, and retries the
 * confirm once a stale factor verifies in the one step-up dialog. The page draws what the ceremony holds and calls its
 * acts; the request id stays here.
 */
import { useState } from "react";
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
  const phone = c.asked?.platform === "iOS" || c.asked?.platform === "Android";
  if (c.phase === "done") return { at: "done", phone };
  if (c.phase === "denied") return { at: "denied", phone };
  if (c.settled.kind === "refused") return { at: "refused", said: say(c.settled.refusal) };
  if (c.settled.kind === "unchecked") return { at: "unchecked" };
  if (c.settled.kind === "none" && entry.afterSignIn) return { at: "gone", said: c.error, phone: true };
  const retryIn = c.retryAt !== null ? c.retryIn : null;
  if (c.loading || c.settled.kind !== "owner") return { at: "checking", retryIn };
  if (!c.asked) return { at: "gone", said: c.error, phone: entry.phone === true };
  if (c.browserCode) return { at: "code", code: c.browserCode, remaining: c.remaining, busy: c.busy };
  const minutes = Math.floor(Math.max(0, Date.now() - Date.parse(c.asked.requestedAt)) / 60_000);
  return {
    at: "ask",
    asked: {
      label: c.asked.codeRequired ? null : c.asked.label || null,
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

export function ApproveRoute({ request = "", ...entry }: { request?: string } & ApprovalEntry) {
  const c = useApproveDoor(request, entry);
  const say = useRefusalSentence();
  const stepUp = useWebStepUp();
  const [copied, setCopied] = useState<boolean>();
  const phone = c.asked?.platform === "iOS" || c.asked?.platform === "Android";
  const door: ApproveDoor = {
    state: stateOf(c, request, entry, say),
    ...(phone && c.browserCode ? {
      copyCode: async () => {
        try { await navigator.clipboard.writeText(c.browserCode!); setCopied(true); }
        catch { setCopied(false); }
      },
      copied,
    } : {}),
    ...(c.asked?.totpProof ? { switchCode: c.switchCode } : {}),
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
