/**
 * `@trafficflow/core/mail` — the mail half of core, described without the model half: the default
 * barrel minus `ai/*`. Everything that reads, parses, threads, dedups, routes, reconciles and
 * stores mail, plus the crypto and the redacting logger. A second entry point, not a
 * reorganisation: the default barrel is `export *` over twenty-odd modules — free inside a server
 * we deploy whole, and not once the package is compiled into something handed to a stranger: the
 * local engine configures no model and carried the verbatim prompts. ADDITIVE: `./index.js` keeps
 * every export. The port is here; the implementation is not — a consumer can describe a pipeline
 * and cannot build a model client.
 */
export const CORE_VERSION = "0.0.0";

export * from "./types.js";
export * from "./identity.js";
export * from "./mime.js";
export * from "./mime-sections.js";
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
// The one rule for reading a sender-written header as identity or as rank. Mail-half by the
// same test as the modules above: no model, no store, no clock.
export * from "./sender-headers.js";
// The one `List-Post` parser (mail 0150): ingest, the backfill and the census read list addresses
// through it. Pure: headers in, addresses out.
export * from "./list-address.js";
export * from "./pipeline.js";
// The junk-husk verify/rewrite BOTH restore doors share — the API's "Not junk" rescue and the
// worker's convergence pass. Mail-half by the same test as `pipeline.js` beside it: it names no
// model and imports only the mail schema and this package's own identity/mime vocabulary.
export * from "./husk-restore.js";
// What a blank message is and what its repair does at one place — pure, shared by the worker's pass
// and its operator command.
export * from "./blank-repair.js";
// The search document (mail 0125): its parts, its one writer, the store-only backfill's page — and
// the html-to-text rendering an HTML-only message's words come from.
export * from "./html-text.js";
export * from "./message-search.js";
// The seams only — see the header. Never `./ai/classify.js` or `./ai/draft.js`, which are the
// implementations: those name a model, carry the prompts, and are the private half wholesale.
// A consumer of this entry point can be HANDED a classifier or a drafter and can describe one;
// it cannot construct one, and nothing here tells it what model would answer.
export type { ClassifierInput, ClassifierResult, ClassifierPort } from "./classifier-port.js";
export type { AiCallOptions, AnthropicCallReport } from "./ai-call-report.js";
export type {
  DraftIncoming, DraftContext, DraftInput, DraftOwnWords, DraftResult, DraftPort, DraftCallOptions,
} from "./draft-port.js";
// The token-source port, from the auth-assembly seam (`adapters/imap-auth.js`) where it is
// defined — the same line as the two ports above: a consumer of this entry point can be handed
// an OAuth token provider and can describe one, and the Microsoft client that implements it
// (`oauth/microsoft.js`) is deliberately not here.
export type { OAuthTokenProvider } from "./adapters/imap-auth.js";
/**
 * And the QUESTION, which is mail-half code: `classify-prompt.js` and `draft-prompt.js` are
 * leaves outside `ai/` — the routing taxonomy, the reply policy, the schemas, the sensitivity
 * sink, the redaction allow-list, the coercion. They name no model. They are here — unlike the
 * implementations, which never will be — because a standalone install runs against a model
 * belonging to its user and must ask the SAME question a hosted deployment asks: a second copy of
 * the taxonomy is how two installs file one message into two folders, and a second copy of the
 * allow-list is how one sends a raw body. A consumer can ask the question and still cannot
 * construct a client.
 */
export * from "./classify-prompt.js";
// A MODEL'S DECLINE, by class: the services catch it beside the question they ask, so the error
// lives with the question and not with the model half that raises it.
export * from "./model-declined.js";
// WHAT EACH MODEL ACCEPTS: the desktop's own-key client shapes its request from the same table
// the hosted builders read, so a model chosen there is sent the thinking value it takes.
export * from "./model-rules.js";
// WHO THE MAIL IS REALLY FROM — the deterministic sender check that runs before the model and
// bounds what its answer may say, plus the curated brand dictionary it compares against.
// Mail-half by the same test as `pipeline.js`: it names no model, reads no store and no clock,
// and imports nothing but this package's own types. It belongs BESIDE the prompt because the
// question and the facts the question is asked WITH are one contract: a deployment asking the
// screening question without them is the state this file exists to end.
export { peopleOfHeader } from "./address-header.js";
export * from "./sender-check.js";
export * from "./screener-advice.js";
export * from "./brands.js";
export * from "./draft-prompt.js";
export { draftWithoutEcho, echoGuard, wordsBesideLetters } from "./draft-echo.js";
export { inSentFolderSql, sentReplyParents } from "./correspondent.js";
// The WORKFLOW SHAPES and their validators — the step/trigger grammar plus the two validators the
// rules engine checks a stored workflow against. `workflow-shapes.js` is a LEAF outside `ai/` on
// purpose: it names no model and carries no prompt, so it is mail-half code the local engine may
// carry, and keeping it out of `ai/` lets `core/dist/ai/` be the private model half without
// exception. The module that calls the classifier and the workflow runner beside it (which calls
// the drafter) both live under `ai/` and are deliberately NOT here — a consumer of this entry point
// can validate and store a workflow, and cannot generate one.
export * from "./workflow-shapes.js";
export * from "./send.js";
export * from "./send-connections.js";
export * from "./sent-copy-parts.js";
// `Re: ` exactly once — the reply subject, promoted out of the client engine because the away
// responder is REPLY-ONLY and composes from `packages/services`, which may not import the browser
// engine. A leaf with its own source subpath (`@trafficflow/core/reply-subject`) for the graphs
// that cannot load this barrel; see the module header and `//reply-subject` in the manifest.
export * from "./reply-subject.js";
// The away responder's whole suppression set, as one pure function over one row, plus the text
// hash `throttle='per_message'` is keyed by. Mail-half by the same test as `pipeline.js`: it names
// no model, and its only imports are this package's own `rules.js` and `node:crypto`.
export * from "./away-eligibility.js";
export * from "./sent-record.js";
export * from "./outbound-text.js";
export * from "./crypto.js";
export * from "./mailbox-credential-binding.js";
export * from "./log.js";
// Whose fault a store's refusal of one statement is: the worker's ingest classifier and a writer
// that keeps a letter without one of its rows read the same classes.
export * from "./statement-fault.js";
export * from "./privacy/tracker-blocker.js";

export { askScreenerRewrite, screenerLearnedReason, SCREENER_WEBINAR_REASON, type ScreenerRewriteInput, type ScreenerRewriteReference } from "./screener-learning-rewrite.js";
export * from "./needs-action.js";
