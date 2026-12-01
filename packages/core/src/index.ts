export const CORE_VERSION = "0.0.0";

export * from "./types.js";
export * from "./organizer-install.js";
export * from "./identity.js";
export * from "./mime.js";
export * from "./ics.js";
export * from "./invitation-mail.js";
export * from "./invitation-reply.js";
export * from "./html-storage.js";
export * from "./sensitive.js";
export * from "./rules.js";
// The drain's ceiling and run budget — here because the caller, the route and the pass are in
// three packages and core is the only one all three import.
export * from "./unsubscribe-drain-bounds.js";
// Counted turns a long organize walk hands the host's event loop (the desktop engine passes one).
export * from "./loop-turns.js";
export * from "./authserv-ids.js";
export * from "./ports.js";
export * from "./dedup.js";
export * from "./gone.js";
export * from "./reconciler.js";
export * from "./threading.js";
export * from "./pipeline.js";
export * from "./husk-restore.js";
export * from "./blank-repair.js";
// The search document (mail 0125): its parts, its one writer, the store-only backfill's page — and
// the html-to-text rendering an HTML-only message's words come from.
export * from "./html-text.js";
export * from "./message-search.js";
export * from "./model-declined.js";
export * from "./model-rules.js";
export * from "./ai/classify.js";
export * from "./ai/anthropic-client.js";
export * from "./ai/draft.js";
export * from "./workflow-shapes.js";
export * from "./ai/workflows/executor.js";
export * from "./ai/workflows/propose.js";
export * from "./ai/workflows/proposals.js";
export * from "./send.js";
export * from "./send-connections.js";
export * from "./sent-record.js";
export * from "./outbound-text.js";
export * from "./migrate-hey.js";
export * from "./crypto.js";
export * from "./oauth/microsoft.js";
export * from "./oauth/microsoft-device.js";
export * from "./oauth/google.js";
export * from "./log.js";
export { startProcessWatchdog } from "./process-watchdog.js";
export * from "./statement-fault.js";
export * from "./privacy/tracker-blocker.js";
