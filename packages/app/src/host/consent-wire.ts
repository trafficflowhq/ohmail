import type { ScreenerAcknowledgement } from "@ohmail/app-logic/consent";
import type { ConsentReadFailure, ConsentState, TravelledChange } from "./payloads.js";

/**
 * The consent row and its switches. The shell's `ConsentTransport`, without the fact it carries
 * beside its verbs: whether folders can be stored is the capability `foldersStorable`.
 */
export interface ConsentWire {
  watchReportCapability?: (listener: (enabled: boolean) => void, check: () => void) => () => void;
  reportView?: () => Window;
  reportFetch?: (path: string, init?: RequestInit) => Promise<Response>;
  setFaultReports?: (enabled: boolean) => Promise<{ faultReports: boolean; faultReportsAsked: boolean }>;
  retryColdRead?: boolean;
  state: (relayGrant?: string | null) => Promise<ConsentState>;
  setAutoSuggest: (enabled: boolean) => Promise<{ autoSuggestAt: string | null; autoActAt?: string | null }>;
  setAutoAct?: (enabled: boolean) => Promise<{ autoActAt: string | null }>;
  setDormancyDays: (
    days: number | null | undefined,
    scope?: "window" | "all_time",
  ) => Promise<{
    dormancyDays?: number;
    screeningScope?: "window" | "all_time";
    dormancyChange?: TravelledChange;
  }>;
  setBlockRemoteImages: (blocked: boolean) => Promise<{ blockRemoteImagesAt: string | null }>;
  setBlockTrackingPixels: (blocked: boolean) => Promise<{ loadTrackingPixelsAt: string | null }>;
  setBlockAutoUnsubscribe: (blocked: boolean) => Promise<{ blockAutoUnsubscribeAt: string | null }>;
  setFoldersEnabled: (enabled: boolean) => Promise<{ foldersEnabledAt: string | null }>;
  setMailboxFoldersEnabled: (
    mailboxId: string,
    enabled: boolean,
  ) => Promise<{ folderMailboxesOff: Record<string, string> }>;
  setMailboxSignature: (
    mailboxId: string,
    signature: string | null,
    signatureHtml?: string | null,
  ) => Promise<{
    signatures: Record<string, string>;
    signaturesHtml?: Record<string, string>;
    signatureSources?: Record<string, "organizer" | "local">;
    signatureChanges?: Record<string, TravelledChange>;
  }>;
  setThemeFace?: (themeFace: string | null) => Promise<{ themeFace: string | null }>;
  acknowledgeScreener?: (kind: ScreenerAcknowledgement) => Promise<{ screenerAcknowledgements: number }>;
  setResurfaceTime?: (resurfaceTime: string | null) => Promise<{ resurfaceTime: string | null }>;
  readFailed?(report: ConsentReadFailure): void | Promise<void>;
}
