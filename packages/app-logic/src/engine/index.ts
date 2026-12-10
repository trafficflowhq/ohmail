/** The door of `engine`: the context a shell's provider fills, and the hooks that read an engine. */
export * from "./context.js";
export { useChangesNeedingAttention } from "./outbox-attention.js";
export { isMissingOutboxTarget } from "@ohmail/client-engine";
