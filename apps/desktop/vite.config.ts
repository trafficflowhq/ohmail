import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as viteBuild, defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { UPDATER_HTML, UPDATER_JS } from "./src/updater-window";
import { withWindowCsp } from "./src/window-csp";
import { buildPdfFrame, PDF_FRAME_PATH } from "../../packages/app/pdf-preview/build.mjs";
import { PDFJS_FILES } from "./src/window-pdfjs";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * WHICH OF THE TWO ARTIFACTS THIS BUILD IS.
 *
 * One directory, two outputs, and the difference is not a runtime switch:
 *
 *  · the WINDOW bundle (the default arm) is the desktop app's own UI: the real sync client over
 *    the bridge in `src/bridge-fetch.ts`, which is the only thing in either output that can
 *    address anything outside the page — and it addresses the shell, not the network. It belongs
 *    in a binary compiled with the Rust `local-engine` feature, whose commands it calls;
 *  · the HOST CLIENT (next constant) is the browser bundle the host door serves to a phone.
 *
 * There used to be a THIRD arm, and it was the default: an "interface preview" over fixture
 * mail, built and smoked but never shipped. Retired under the no-demo rule — the app has no
 * demo surface; the one demo lives on ohmail.app's landing page — so the window bundle is the
 * default now, `OHMAIL_LOCAL_ENGINE=1` remains as its explicit spelling (`scripts/build-ui.mjs
 * --engine` still sets it, and refuses a bare invocation so a build is always a named choice),
 * and a bare `vite` dev server gets the same arm: the real client, whose no-shell surface is
 * the door chooser rather than invented mail.
 *
 * The variable is set by the SCRIPT rather than by the caller's shell — see `scripts/build-ui.mjs`
 * — because `OHMAIL_LOCAL_ENGINE=1 vite build` is POSIX syntax that cmd.exe reads as a program
 * name, and Windows is one of the platforms this app ships to.
 */
const LOCAL_ENGINE = process.env.OHMAIL_HOST_CLIENT !== "1";

/**
 * THE THIRD ARTIFACT — the HOST CLIENT: the browser bundle the desktop's host door serves to a
 * phone on the user's own tailnet (Phase 3; the QR sends the phone's browser to
 * `https://<magicdns>/pair#<token>`, and the engine's static handler serves this dist).
 *
 * A third arm of THIS config rather than a config of its own, because the whole point is that it
 * is the SAME shared shell over the same aliases — the message filter, the react/tiptap/dompurify
 * pins, the ics seam — with exactly the deltas a real browser tab needs:
 *
 *  · entry `host.html` → `src/host-client/main.tsx`, outDir `dist-host` (the window's dist must
 *    stay byte-identical — the two artifacts never share an output directory);
 *  · `base: "/"` instead of `"./"` — the door serves `/pair` and every app route by INDEX
 *    FALLBACK, and a relative asset URL resolved against `/pair/` addresses nothing; this bundle
 *    has exactly one origin by construction, so absolute is both safe and required;
 *  · the REAL `http-adapter`, like the engine build — its transport is `fetch` in bearer mode
 *    over the served origin (the offline guard is NOT installed; that is the window entry's,
 *    and the reason the WINDOW dist can never be served);
 *  · `NEXT_PUBLIC_DESKTOP` stays UNDEFINED — this is a browser tab, and a hidden tab dropping to
 *    the slow sync cadence is the battery-correct behaviour the desktop define exists to disable;
 *  · no updater page — there is no updater window in a phone browser.
 *
 * Mutually exclusive with `OHMAIL_LOCAL_ENGINE` (`build-ui.mjs` refuses both), because an
 * artifact cannot be both the window bundle and the served one.
 */
const HOST_CLIENT = process.env.OHMAIL_HOST_CLIENT === "1";
if (HOST_CLIENT && process.env.OHMAIL_LOCAL_ENGINE === "1") {
  throw new Error("OHMAIL_HOST_CLIENT and OHMAIL_LOCAL_ENGINE select different artifacts — set one");
}

/**
 * The message namespaces the SHELL actually reads — and therefore the only ones
 * that belong in a desktop binary.
 *
 * `apps/webapp/messages/en.json` is one file for two products. It also holds the
 * marketing site's copy: the nav, the hero, the pricing table, the FAQ.
 * `main.tsx` imports it whole, so all of it was ending up inside the executable —
 * `strings ohmail_0.2.0_amd64.deb`'s binary printed `$9 a month`, which is a price
 * quoted by an app that cannot be subscribed to, in a build that has no account.
 * Wrong, and it dates the moment the price changes.
 *
 * Two provenances, because the shell reads translations two ways:
 *  · `useTranslations("<ns>")` — thirteen call sites across shell/ and views/;
 *  · `useTranslations()` in `AppShell.tsx`, unscoped, which then addresses
 *    `about.*`, `dock.*`, `palette.*` and `rail.*` by dotted key.
 * Miss the second kind and the app renders raw key names at runtime, so the list
 * is DERIVED FROM THE SOURCE by `test/desktop-messages.test.ts` and compared with
 * this array — adding a `useTranslations` to a view without adding its namespace
 * here fails the suite rather than the app.
 */
const BASE_MESSAGE_NAMESPACES = [
  // `body` holds the two sentences a reading surface says when the message text is being
  // fetched or could not be. The desktop compiles them and can never render
  // them (its `FixturesAdapter` serves no bodies, so `hydrateBody` short-circuits and no
  // surface ever sees `loading`/`failed`), and it is listed for the reason `sync` is: the
  // guard compares this array against what the sources READ, not against what they display.
  // Omitting it would put `body.loading` in the binary where a sentence belongs.
  "about", "body", "compose", "ohbox", "palette", "rail", "receipts",
  // `frame` is the frame's own sentences (`@ohmail/app/frame`, read through `@ohmail/app/text`): the rail's and the
  // dock's names, the notice slot's "N more", the connection's sentences. The window draws the frame.
  "frame",
  // The calendar's views and its event (`packages/app/src/calendar` and the six views beside it, read through
  // `@ohmail/app/text`). No shell hands the calendar in yet; listed for the reason `body` is: the guard compares what
  // the sources READ.
  "calendar", "event", "week", "day", "month", "year", "agenda", "calsearch",
  // The calendar's invitations, From mail, setup, settings panes and its parts beside mail (the folders of the same
  // names under `packages/app/src`), for the same reason.
  "invitations", "frommail", "calsetup", "calsettings", "calmail",
  // The new places' own words (`@ohmail/app/news`, `piles`, `tags`, `address`), read through `@ohmail/app/text`.
  "news", "later", "parked", "resurface", "tags", "address",
  // `attachments` and `mailBody` belong to the two components the reading pane is composed from —
  // the paperclip strip and the sanitized HTML body. They were listed here for two migrations
  // before either component read a catalogue: each rendered from a local `COPY` constant whose
  // header named the namespace it would one day take, and the derivation below counted the
  // namespace that COMMENT named. The swap has happened. Both now read the catalogue through
  // `liveCopy` (see `app/shell/locale.ts`), so the derivation counts a CALL, and the entries here
  // mean what the rest of this list means.
  //
  // Why the swap mattered rather than being tidy: both surfaces are unreachable in the
  // fixtures-only preview — no attachment bytes, no bodies — and reachable on every real message
  // with a file and every real HTML body in an engine-bearing build. A German reader of the shipped
  // binary is exactly the person who would have found them still in English.
  "attachments", "mailBody",
  // `folder` is the folder VIEW's namespace (the folders foundation, FOLDERS-SPEC.md) — three
  // sentences: a count and the empty state naming where the folder list comes from. It is NOT
  // the marketing "folders" namespace, which stays excluded below with the other site copy.
  "folder",
  // `attachmentPreview` and `away` joined the list with the German translation, and by the ROUTE the
  // header above warns about rather than by a new `useTranslations` call. Both were local `COPY`
  // constants — a surface the catalogue cannot reach is a surface that stays English for ever — and
  // both now read the catalogue: the preview modal through `liveCopy("attachmentPreview", …)`
  // (`app/shell/locale.ts`, the non-hook translator the bare-rendered reading components need), the
  // away responder through an ordinary `useTranslations("away")`. `place` arrived the same way, from
  // `format.ts`'s hardcoded view-name table — the badge on every search hit and the "Moved to
  // Receipts." in every move toast.
  //
  // The derivation in `test/desktop-messages.test.ts` counts `liveCopy("<ns>", …)` as a read for
  // exactly this reason: it is a read.
  "attachmentPreview", "away", "place",
  // `icsEvent` is the calendar event card the attachment strip promotes a parsed `text/calendar`
  // part into — read by `app/components/IcsEventCard.tsx` through `liveCopy("icsEvent", …)`, the
  // same non-hook route as `attachmentPreview`, and counted by the derivation for the same
  // reason. Unreachable in the fixtures-only preview today (the desktop tier serves no
  // attachment bytes), listed for the reason `body` is: the guard compares what the sources
  // READ, and omitting it would put `icsEvent.request` in the binary where "Einladung" belongs.
  "icsEvent",
  // `bodyText` is the quoted-history fold's copy ("Show history"/"Hide history"), read by
  // `app/shell/BodyText.tsx` through `liveCopy("bodyText", …)` since the fold landed — the same
  // non-hook route `attachmentPreview` takes, and counted by the derivation for the same reason:
  // it is a read. The fold renders on every message whose text carries a quoted tail, which the
  // desktop preview's fixture thread does, so this one is reachable in the binary today.
  "bodyText",
  // `relativeTime` is the young arm of the shared relative-time stamp ("just now"), read by
  // `app/shell/format.ts` through `liveCopy("relativeTime", …)` — the same non-hook route
  // `bodyText` takes, counted by the derivation for the same reason. The stamp renders wherever
  // a sync age does, so omitting it ships a binary whose German reader gets the English
  // fallback on every "Synced … ago" line.
  "relativeTime",
  // `quickFind` is the search field under every mail list's title (`packages/app/src/place-list/QuickFind.tsx`,
  // read through `@ohmail/app/text`): the window draws the lists, so it reads these sentences.
  "quickFind",
  // `draftReply`, `history` and `seed` are the three the shell started reading without this
  // array following, which is precisely the omission `desktop-messages.test.ts` exists to
  // catch — and it was catching it: the guard has been red since those surfaces landed.
  // `draftReply` is the AI drafter's offer, and the desktop is the one place its
  // `unavailable` sentence is the ONLY reachable branch — `apiConfigured()` is false there,
  // so a stranger who presses "Draft reply" in the binary gets the explanation rather than a
  // raw key. `history` and `seed` are listed for the reason `body` and `sync` are: the guard
  // compares this array against what the sources READ, not against what they can display.
  "draftReply", "history", "seed",
  // `reply`, `screening` and `shortcuts` arrived with the 2026-08-02 frontend slice
  // (inline reply, sender screening, the `?` overlay). They are listed here because the
  // desktop shell renders all three; without them the binary shows `reply.send` where a
  // word belongs, which is exactly the failure the abort below exists to prevent — and
  // `desktop-messages.test.ts` caught the omission rather than a user finding it.
  // `providerPicker` arrived with the desktop's own door chooser: the provider tiles are the
  // shared client's control, moved into `app/shell` so all three "connect a mailbox" surfaces
  // render one list rather than three copies of it. Two strings — the field's label and the
  // subtitle on the generic IMAP entry.
  "providerPicker",
  // `reader` is the narrow-width reading overlay's chrome — AppShell addresses `reader.back` by
  // dotted key through its unscoped `useTranslations()`, the second call shape the header above
  // warns about. The overlay renders on every message opened under 900px, so without this the
  // binary shows `reader.back` on the one control that leaves it.
  "reader",
  "readerInvitation",
  // `profileImport` is the "we found your ohmail settings on this mailbox" card
  // (`app/shell/ProfileImportCard.tsx`), read through an ordinary `useTranslations`. GENUINELY
  // REACHABLE in the engine-bearing binary since the desktop door wired its transport
  // (`local-profile-import.ts`, both doors): a mailbox that arrives carrying another install's
  // settings puts this card on the stage, so without the namespace the restore moment renders
  // `profileImport.title` where the one sentence that must land as words belongs.
  "profileImport",
  // `pairLanding` is the host client's /pair fragment landing (`src/host-client/PairScreen.tsx`)
  // — the page the desktop's pairing QR sends a phone to, read through an ordinary
  // `useTranslations("pairLanding")`. Reachable only in the HOST-CLIENT artifact (the window
  // never routes to it), and listed for the reason `body` and `sync` are: the guard compares
  // this array against what the sources READ, not against what each artifact can display.
  "pairLanding",
  // `host` is the Settings → Devices pane (`src/DesktopDevices.tsx`) — host mode's whole
  // surface: the enable ceremony, the guided Tailscale ladder, the pairing QR and the device
  // list. Reachable only in the engine-bearing build on the standalone door, and listed for the
  // reason `body` is: the guard compares this array against what the sources READ. Without it
  // the binary renders `host.lead` where the one sentence that sells the tier belongs.
  "host",
  // `cursor` is one sentence: the line the FIRST press of a message verb on a list with no
  // cursor shows, naming the verb the second press will run (`AppShell.placeCursor`). Read by
  // `AppShell` through its unscoped `useTranslations()`, so the derivation in
  // `test/desktop-messages.test.ts` counts it by the dotted key — the shape the header above
  // warns is the one a reader misses. Reachable on every door: any list opens without a cursor.
  "cursor",
  // `aiRefusal` is the three sentences an AI refusal says — no actions left, AI switched off,
  // AI unavailable right now — read by shared shell code (`screener-suggest.ts`,
  // `draft-reply.ts`) for BOTH surfaces that can be refused. They used to be the server's own
  // English, rendered verbatim on a German screen; rendering them from the catalogue is what
  // this namespace is for, so a build without it puts `aiRefusal.insufficientCredits` where
  // that sentence belongs.
  "aiRefusal",
  "reply", "screener", "screening", "search", "session", "settings",
  "settingsAbout", "settingsAi", "settingsAway", "settingsGeneral", "settingsMenu", "settingsNotifications",
  "settingsRules", "settingsScreener", "settingsSignatures", "settingsTags",
  // `sync` is the shell's failing-sync strip. The desktop compiles it and
  // can never render it (a fixtures engine is permanently settled), but the guard compares
  // this list against what the sources READ, not against what they display.
  // `mailboxes` is read by the shell's sync strip for its `err_<code>` lookup, so the desktop
  // build needs it compiled in. Listed for the reason `body` and `sync` are: this array is
  // compared against what the sources READ, not against what they can display. Without it the
  // binary ships a sync strip whose error line resolves to a raw `mailboxes.err_…` key, which is
  // exactly the failure the abort below exists to prevent.
  "mailboxes",
  // `mailboxFilings` is the shell's block of filings that wait (`shell/MailboxFilings.tsx`),
  // mounted in Settings → Mailboxes on every door (`DesktopGate.tsx`).
  "mailboxFilings",
  // `rules` is the surface that lets somebody see and revoke the rules the
  // Screener writes. The desktop shell renders it (SettingsView is published), and its
  // FixturesAdapter serves both rule verbs, so unlike `body` and `sync` this one is
  // genuinely reachable there: without it the pane shows `rules.revokeExplain` where a
  // sentence about not moving somebody's mail belongs.
  "rules",
  // `drafts` is the list of messages somebody started and has not sent. The desktop shell
  // renders it — `DraftsView` is published, and the rail carries its entry — and unlike `body`
  // or `sync` it is genuinely reachable there: the FixturesAdapter serves `draft_save` and
  // `draft_discard` out of `mutationEffects` like every other verb, so a preview build can
  // create a draft, list it and throw it away. Without the namespace the pane would render
  // `drafts.discardWhat` where the sentence explaining that a discard is not recoverable
  // belongs — which is the one string in it that must not arrive as a raw key.
  "drafts",
  // `message` is the reading pane's own header — the sender line, the timestamp and the
  // collapse control (`MessageCard`); `markAll` is the "mark everything read" action
  // (`MarkAllRead`). Both are shell surfaces the desktop renders, and both are present in
  // en.json. Listed for the same reason the rest are: this array is compared against what
  // the sources READ, not against what they display, so a `useTranslations` added to either
  // surface has to be followed here or the guard goes red rather than the app.
  // `viewError` is the shell's view-level error boundary — the three lines shown when a pane
  // fails to render (`AppShell`, via the unscoped `t("viewError.title|body|action")`), so it
  // is the second kind of read the header note warns about and is caught the same way.
  "markAll", "message", "viewError",
  // `stream` is the ONE sentence the two reading streams put over their count — "12 new since
  // you were here" (the streams in `packages/app/src/stream`, both header slots), the words the rail's
  // tooltip says too. It is its own namespace rather than a key in `reads` because Receipts
  // reads it as well, and a second copy of one sentence is how the two piles came to disagree
  // before. Genuinely reachable in the binary: the fixtures engine partitions a pile and the
  // header renders on first paint, so without this the desktop shows `stream.newSince` over
  // both streams.
  "stream",
  // `sendingLine` is the sidebar foot's line for a send that left its editor (`SendingLine.tsx`).
  "sendingLine", "shortcuts", "sync", "tag", "triage",
  // `sentCopy` is why a sent letter's Sent copy is missing or still owed, said under that line and in
  // the send toast; `mail-send.ts` computes the key and the unscoped `t` reads it.
  "sentCopy",
  // `write` is the new composer's own namespace (`packages/app/src/write`), read wherever a shell registers it.
  "write",
  // `trash` is the Trash view's own namespace — the list's empty and scope sentences, the
  // Restore verb, its four toasts and the "ohmail never erases mail" line the disabled delete
  // keys carry. The shared mail and reading surfaces read it, so
  // BOTH bundles need it. Whether the desktop can REACH the view is a different question and
  // deliberately not the one this array answers: the guard compares this list against what the
  // sources READ, and omitting it would put `trash.empty` in the binary where a sentence
  // belongs — the exact failure `columns` reached a release build with.
  "trash",
  // `update` is the app's own update, in both places it is said: Settings → About → Updates
  // (`src/DesktopUpdate.tsx`) and the rail's update line (`app/shell/UpdateLine.tsx`).
  // NO LONGER DESKTOP-ONLY, and the line that said so is worth correcting rather than deleting:
  // the browser client genuinely had no build to update, and now it does — a tab is a program
  // downloaded once and left running for weeks, and the line is how it is told the origin has
  // moved on. The namespace is read by shared shell code, so both bundles need it.
  // Genuinely reachable in the engine-bearing binary, and on the desktops where the compositor
  // owns the window frame the settings pane is the ONLY update affordance there is
  // (`src-tauri/src/frame.rs` — no menu bar, so no menu item), which makes a missing namespace
  // here worse than the usual raw key: it would render `update.upToDate` on the one control that
  // tells somebody whether their mail client is current.
  "update",
  // `help` is Settings → Help & contact (`app/shell/HelpContactPane.tsx`, `SupportDiagnostics.tsx`):
  // the support address, the mail to it and the block that names this build. Both doors' import
  // graphs reach the pane, so BOTH bundles need it; without it the pane throws `MISSING_MESSAGE`.
  "help",
] as const;

/**
 * NAMESPACES THE WINDOW CARRIES AND THE SERVED CLIENT MUST NOT — a privacy boundary, not a
 * size optimisation.
 *
 * `scan-artifact.mjs` refuses a served host client that carries the local-model surface, and
 * `aiProvider` IS that surface in copy: `choiceOllama`, `choiceAnthropicWhy`,
 * `verdictUnreachableOllama` and their German twins name `api.anthropic.com`, `api.openai.com`
 * and Ollama. The list above already called this "A DESKTOP-ONLY namespace: the browser client
 * has no local model to configure" — the comment was right and the mechanism never enforced it,
 * because one flat array fed both artifacts.
 *
 * ── WHY THE COPY AND NOT THE COMPONENT, WHICH IS WHERE THIS WAS FIRST LOOKED FOR ───────────
 *
 * The served bundle does NOT contain `AiProviderForm`, `providerProbe`, `modelList` or `apiKey`
 * — measured at zero occurrences in `dist-host` before this was written. The import boundary was
 * already clean; only the message catalogue crossed it, because `shellMessagesOnly()` filters by
 * namespace and both builds asked for the same namespaces. So this is fixed where the leak is,
 * and no component seam is moved to chase a leak that was never in one.
 *
 * `onboarding` is here for the same reason and was found the same way. Its cloud and self-host
 * FACT screens name the vendor whose key an operator has set ("the operator has set an Anthropic
 * key on this server"), which trips the same marker — and the served client never runs the flow
 * at all: `src/host-client/HostGate.tsx` mounts `AppShell` with no `firstRun` host, and no
 * host-client source reads the namespace. It was dead payload that happened to be incriminating.
 *
 * The phone the host door serves pairs with an install; it does not configure that install's
 * model and does not set it up, so nothing on that door reads these keys and nothing renders a
 * raw one.
 *
 * ── `desktopScreener` JOINED THEM, AND THE GUARD IS WHAT PUT IT HERE ────────────────────────
 *
 * It is Settings → Screener's own copy on this build — the posture switch, the
 * automatic-suggestion consent, the Ohbox sentence editor and the reader note above them
 * (`DesktopScreening.tsx`, `DesktopAutoSuggest.tsx`, `DesktopScreeningWords.tsx`), plus the two
 * sentences the Screener's suggest control shows when no model is set up (`local-suggest.tsx`).
 * Every one was a hardcoded English literal until the German half of the Screener was fixed,
 * which is why a German install read that pane half in English: the SHARED shell's screener copy
 * translated and the desktop's own did not, four rows apart on one pane.
 *
 * It was added to the BASE list first and `desktop-messages.test.ts` refused it in the same
 * minute — `no window-only namespace reaches the served client's catalogue` matched the marker
 * **"Set up a model"** in the kept payload. The refusal is correct and is the same one `join`
 * met for a price: `suggestSetUp` and `suggestNoModel` are the local-model surface in copy, and
 * a served host client must not carry it. Narrowing to a key subset was the other option and is
 * the wrong one here — the whole namespace belongs to surfaces the served client never mounts
 * (`host-client/HostGate.tsx` mounts `AppShell` with no injected Settings sections), so it is
 * dead payload there exactly as `onboarding` was, and being dead is not a reason to ship it.
 *
 * ── AND `desktopDoor` IS THE FOURTH, ON THE SAME ARGUMENT AS THE THIRD ──────────────────────
 *
 * It is the standalone WINDOW's own chrome, in words: the door chooser and its three sign-in
 * forms, the gate's apology, the boot line, Settings → Desktop, Settings → About, the mailto
 * ask. 153 keys, every one of them an English literal until the window was translated.
 *
 * Window-only is a PROVEN fact here rather than a judgement, and the proof is a case:
 * `test/desktop-messages.test.ts` walks the served client's import graph out of
 * `src/host-client/main.tsx` and asserts that not one file in it reads the namespace. Measured
 * at 165 files, and none of the eleven modules that read `desktopDoor` is among them — the
 * served bundle mounts `HostGate` over `AppShell`, and every one of those surfaces belongs to
 * the window's own entry point. So on that door the namespace is payload nothing can render.
 *
 * The BASE list is where it would have gone by default, and that is the mistake this line
 * prevents: it would have put a phone's copy of a desktop app's "Sign out of this mailbox?"
 * into the bundle served over somebody's tailnet. Dead, not incriminating — but the rule
 * `desktopScreener` established is that being dead is not a reason to ship it.
 */
export const WINDOW_ONLY_NAMESPACES = [
  "aiProvider", "onboarding", "desktopScreener", "desktopDoor",
  // `accessLock` is what the window shows INSTEAD of the mail when the service refuses the
  // account (`src/DesktopAccessLock.tsx`) — the same namespace the browser tab's wall reads, so
  // the two surfaces say one thing in every language and neither can drift a date. WINDOW-ONLY:
  // the served host client reaches a paired computer, not a hosted account, and has no refusal to
  // meet. Without it the one screen a refused account ever sees renders `accessLock.title`.
  "accessLock",
] as const;

/**
 * What THIS build carries. The window gets the window-only namespaces; the served client does
 * not. Everything else is common, and the union is what `desktop-messages.test.ts` compares
 * against the namespaces the sources actually read — so a namespace dropped from both lists is
 * still a raw key in front of a user, and still caught.
 */
export const SHELL_MESSAGE_NAMESPACES = [
  ...BASE_MESSAGE_NAMESPACES,
  ...(HOST_CLIENT ? [] : WINDOW_ONLY_NAMESPACES),
] as readonly string[];

/**
 * NAMESPACES SHIPPED AS A SUBSET — the named keys, and nothing else in them.
 *
 * ── WHY A SECOND LIST RATHER THAN A SECOND ENTRY ABOVE ────────────────────────────────────
 *
 * The list above is all-or-nothing, and for every namespace on it that is the right shape: the
 * shell either reads a surface or it does not. `join` is the first namespace the shell reads ONE
 * key out of. `FirstRun.tsx` composes the setup flow's "already connected" line from
 * `join.mailboxConnected` rather than writing a second sentence for a state the connect funnel had
 * already worded — one sentence, one translation — and the other 94 keys are the sign-up funnel's,
 * several of which name Cloud's prices and its metering unit.
 *
 * Adding `join` to the list above was tried and the guard refused it in the same minute: `no price
 * survives the filter` matched `/AI actions?/i` in the kept payload. That refusal is the whole
 * point of this file — a standalone binary sells nothing and must not carry the price of anything —
 * so the namespace is narrowed instead of admitted. Anything added here is scanned by the same
 * price guard, so a subset cannot be used to smuggle one in.
 *
 * It became load-bearing when the standalone door was given a first-run host
 * (`src/local-first-run.ts`): the stage's mailbox step withholds its form once a mailbox exists,
 * and on this door a mailbox ALWAYS exists by the time the stage can open, so that line is the
 * first thing standalone onboarding shows. Without it the screen reads `join.mailboxConnected`.
 */
export const SHELL_MESSAGE_KEYS: Record<string, readonly string[]> = {
  join: ["mailboxConnected"],
};

/**
 * Replace each catalogue module with just those namespaces, at build time.
 *
 * A runtime `pick()` would not do: a JSON import compiles to one object literal
 * and nothing tree-shakes the keys back out, so the strings would still be in the
 * artifact. This replaces the file's CONTENT before anything reads it, which is why
 * it is a `load` hook and cannot be an alias.
 *
 * It returns JSON, not an ES module, and that is deliberate: `vite:json` transforms
 * this id afterwards regardless of `enforce`, so emitting `export default …` here
 * gets handed to its `JSON.parse` and fails the build with "Failed to parse JSON
 * file". Returning the filtered document lets that plugin do the module conversion
 * it was going to do anyway.
 *
 * An absent namespace ABORTS the build. The alternative is a binary that renders
 * `rail.ohbox` where a word should be, discovered by a user.
 */
export function shellMessagesOnly(): Plugin {
  /**
   * EVERY catalogue, not just English. `src/DesktopLocale.tsx` imports both, so a filter that named
   * one file would put the marketing site's GERMAN copy — the pricing table, the FAQ — straight back
   * into the executable through the second import: the exact defect this plugin exists for,
   * reintroduced by the slice that added a language.
   *
   * Derived from the directory rather than listed, so a third catalogue is filtered the day it lands.
   * `LOCALES` in `app/shell/locale.ts` is the closed set the APP resolves; the question here is
   * different and broader — "which files under `messages/` could a bundle import" — and answering it
   * from the filesystem is what makes the filter total instead of as up to date as this file is.
   */
  const dir = r("../webapp/messages");
  const targets = new Map(
    fs.readdirSync(dir).filter((f) => f.endsWith(".json"))
      .map((f) => [path.resolve(path.join(dir, f)), f] as const),
  );
  if (targets.size === 0) {
    throw new Error("apps/webapp/messages holds no .json catalogue — the filter has nothing to do");
  }
  return {
    name: "ohmail-shell-messages-only",
    enforce: "pre",
    load(id) {
      const resolved = path.resolve(id.split("?")[0]!);
      const name = targets.get(resolved);
      if (name === undefined) return null;
      const all = JSON.parse(fs.readFileSync(resolved, "utf8")) as Record<string, unknown>;
      /**
       * A MISSING NAMESPACE ABORTS FOR `en.json` AND IS ACCEPTED FOR ANY OTHER — the fallback rule,
       * stated at build time. English is the base of every merge, so a namespace absent there is a
       * binary that renders `rail.ohbox` where a word belongs, which is what the abort was written
       * for. A namespace absent from a TRANSLATION is one that has not been translated yet, and
       * `fillFrom` resolves it to the English sentence; refusing the build over it would make an
       * incomplete translation unshippable rather than incomplete. Full key parity is asserted where
       * it can be reported usefully — the webapp's catalogue test names the missing keys — and not
       * by a bundler whose only vocabulary is "no".
       */
      if (name === "en.json") {
        const missing = [
          ...SHELL_MESSAGE_NAMESPACES.filter((ns) => !(ns in all)),
          /* A subset namespace is missing when the namespace is absent OR when the one key the
             shell reads out of it is — a renamed key is exactly as blank on screen as a renamed
             namespace, and the wholesale list cannot see the difference. */
          ...Object.entries(SHELL_MESSAGE_KEYS).flatMap(([ns, keys]) => {
            const held = all[ns] as Record<string, unknown> | undefined;
            if (!held) return [ns];
            return keys.filter((k) => !(k in held)).map((k) => `${ns}.${k}`);
          }),
        ];
        if (missing.length) {
          this.error(
            `apps/webapp/messages/en.json has no ${missing.join(", ")} — ` +
              `the shell reads ${missing.length > 1 ? "them" : "it"}. ` +
              `Renamed upstream? Update SHELL_MESSAGE_NAMESPACES in vite.config.ts.`,
          );
        }
      }
      const picked: Record<string, unknown> = {};
      for (const ns of SHELL_MESSAGE_NAMESPACES) {
        if (ns in all) picked[ns] = all[ns];
      }
      /* AND THE NARROWED ONES, key by key. A namespace absent from a TRANSLATION is skipped for
         the reason the abort above skips it: `fillFrom` resolves it to the English sentence. */
      for (const [ns, keys] of Object.entries(SHELL_MESSAGE_KEYS)) {
        const held = all[ns] as Record<string, unknown> | undefined;
        if (!held) continue;
        picked[ns] = Object.fromEntries(
          keys.filter((k) => k in held).map((k) => [k, held[k]]),
        );
      }
      return JSON.stringify(picked);
    },
  };
}

/**
 * THE BLOCKING PRE-PAINT SCRIPT — `src/boot-stamp.ts` compiled to its own `boot-stamp.js`.
 *
 * The document head loads it as a CLASSIC script (`<script src="./boot-stamp.js">`, no
 * `type="module"`, no `defer`, no `async`), which blocks the parser, so the theme, face and
 * cached-palette stamps are standing before the first frame. The app bundle stays a module
 * script and stays deferred, which is what it should be: the whole point of the split is that
 * the paint-blocking file is one storage read and a stylesheet write, and the mapping law and
 * React are on the other side of it.
 *
 * Built HERE rather than as a second Vite input because `inlineDynamicImports` allows exactly
 * one input, and emitted from a `.ts` under `src` rather than sitting in `public/` because the
 * publish payload ships `apps/desktop/src` (`scripts/publish-desktop.mjs`) — the same reason
 * the updater page is emitted from a module instead of a folder.
 *
 * Vite logs `<script src="./boot-stamp.js"> can't be bundled without type="module"` for the tag
 * in `index.html`. That is the warning saying out loud what this plugin is for; the URL is left
 * untouched by the HTML build and resolves against `index.html` in the bundle.
 */
const BOOT_STAMP_FILE = "boot-stamp.js";

async function bootStampCode(): Promise<string> {
  const out = await viteBuild({
    configFile: false,
    logLevel: "warn",
    root: r("."),
    build: {
      write: false,
      minify: true,
      lib: {
        entry: r("./src/boot-stamp.ts"),
        formats: ["iife"],
        name: "__ohmailBootStamp",
        fileName: () => BOOT_STAMP_FILE,
      },
    },
  });
  const bundle = Array.isArray(out) ? out[0] : out;
  const chunk = "output" in bundle ? bundle.output.find((o) => o.type === "chunk") : undefined;
  if (!chunk || chunk.type !== "chunk") {
    throw new Error("boot-stamp: the pre-paint build produced no chunk");
  }
  return chunk.code;
}

function bootStamp(): Plugin {
  return {
    name: "ohmail:boot-stamp",
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: BOOT_STAMP_FILE, source: await bootStampCode() });
    },
    /* THE DOCUMENT'S CSP, for the platform this bundle ships to — the platform it is built on, as
       `__OHMAIL_PLATFORM__` below. Written from `cspFor` (`src/window-csp.ts`), the source of the
       platform overlays too: Tauri's header and this meta are enforced together. */
    transformIndexHtml(html) {
      return withWindowCsp(html, process.platform);
    },
    /* The dev server serves the same file from the same source, so `ui:dev` renders the launch
       the installers render rather than a second arrangement nobody ships. Rebuilt per request:
       this is a handful of statements and the dev server asks for it once per reload. */
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || req.url.split("?")[0] !== `/${BOOT_STAMP_FILE}`) return next();
        bootStampCode().then(
          (code) => {
            res.setHeader("Content-Type", "text/javascript");
            res.end(code);
          },
          (err: unknown) => next(err),
        );
      });
    },
  };
}

/**
 * Emit the auto-updater's progress page (`updater.html` + `updater.js`) into the bundle.
 *
 * These are NOT a Vite input and NOT under a `public/` folder, both deliberately: an extra HTML
 * input conflicts with `inlineDynamicImports`, and a `public/` asset would be outside the publish
 * payload (`scripts/publish-desktop.mjs` ships `apps/desktop/src` as `.ts` only), so a released
 * binary built from the mirror would open a blank updater window. Emitting them from a published
 * `.ts` module gets the same two bytes into both trees. See `src/updater-window.ts`.
 *
 * The Rust updater (`src-tauri/src/updater.rs`) opens a window at `updater.html`; that window is the
 * only one granted `core:event:allow-listen`, and it reaches nothing else.
 */
function updaterProgressPage(): Plugin {
  return {
    name: "ohmail:updater-progress-page",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "updater.html", source: UPDATER_HTML });
      this.emitFile({ type: "asset", fileName: "updater.js", source: UPDATER_JS });
    },
  };
}

/**
 * pdf.js's library and worker at each desktop artifact's root, byte for byte from this package's
 * own `pdfjs-dist` build. `src/window-pdfjs.ts` imports the library from there on the first PDF
 * and starts the worker from there, so neither is in the boot chunk. Emitted from the install for
 * the updater page's reason: no `public/` folder reaches the publish payload.
 */
function windowPdfjs(): Plugin {
  return {
    name: "ohmail:window-pdfjs",
    generateBundle() {
      for (const file of PDFJS_FILES) {
        this.emitFile({ type: "asset", fileName: file, source: fs.readFileSync(r(`./node_modules/pdfjs-dist/build/${file}`)) });
      }
      this.emitFile({
        type: "asset",
        fileName: PDF_FRAME_PATH.slice(1),
        source: buildPdfFrame(r("./node_modules/pdfjs-dist")),
      });
    },
  };
}

/**
 * Emit the host client's document as `index.html`, whatever the INPUT file is called.
 *
 * The input has to be a second html file (`host.html` — two artifacts cannot share `index.html`
 * in one directory), and vite emits an html input under its own name. The static handler serves
 * `index.html` as the SPA fallback for `/`, `/pair` and every app route, so the rename happens
 * here, in the build, rather than as a special case in the server.
 */
function hostIndexName(): Plugin {
  return {
    name: "ohmail:host-index-name",
    enforce: "post",
    generateBundle(_opts, bundle) {
      const html = bundle["host.html"];
      if (html === undefined) {
        this.error("host.html was not emitted — the host-client build has no document to serve");
      }
      html.fileName = "index.html";
      bundle["index.html"] = html;
      delete bundle["host.html"];
    },
  };
}

/**
 * The desktop UI bundle: the SAME client shell app.ohmail.app renders, compiled to a
 * self-contained folder of files that Tauri embeds. No dev server, no CDN, no
 * remote origin, no Next.js.
 *
 * Four kinds of seam are aliased, and only four — everything else is the shared
 * source:
 *
 *  1. `next-intl` → `use-intl`. next-intl IS use-intl plus Next server plumbing
 *     (both are 3.26.5 here), and the thirteen shell/view files only ever call
 *     `useTranslations`. Aliasing the framework wrapper away keeps the ICU
 *     semantics byte-identical instead of re-implementing plurals in a shim.
 *
 *  2. `./adapters/fixtures-adapter.js` → `src/no-fixtures-adapter.ts`, IN BOTH ARTIFACTS.
 *     The shared shell keeps a demo arm because the landing page's demo is built
 *     from it; `engine-config.ts` therefore names `FixturesAdapter` in a branch a
 *     desktop build can never take — and a branch never taken still puts its
 *     import in the bundle, which here is the whole fixtures corpus: invented
 *     people and sample mail inside an app whose rule is that it opens EMPTY.
 *     So the module is replaced rather than merely unreached, and
 *     `scan-artifact.mjs` greps the output for the sample world in both
 *     directions.
 *
 *     (A sibling alias used to sit here the OTHER way round: the retired
 *     "interface preview" aliased the real `http-adapter` to a throwing stub.
 *     It once shipped a window that went blank the moment a mailbox served,
 *     because the published tree substituted the stub for the class the engine
 *     build constructs — the reason the scan asserts presence AND absence, and
 *     the reason no artifact aliases the sync client any more: both remaining
 *     artifacts are engine-bearing and carry the real one.)
 *
 *  3. `../api-client` → `src/no-api-client.ts`, IN BOTH ARTIFACTS. Neither has a
 *     Cloud account or a server; both talk to a local engine over a pipe. This one
 *     is unconditional because the PUBLISHED tree writes the same stub over
 *     `apps/webapp/app/api-client.ts`, so every shipped binary is already built
 *     against it — without the alias, the bundle built here is not the bundle that
 *     ships, and a module absent from the published tree (`app/session-refresh.ts`)
 *     put a CSRF-bearing request builder into a preview nobody could install.
 *
 *  4. Every third-party package the SHARED sources import is pinned to THIS
 *     package's copy by absolute path — react and react-dom, and the rich text
 *     editor and HTML sanitizer the compose, reply and reading surfaces use.
 *     `dedupe` is not enough, and neither is declaring them in package.json:
 *     resolution walks up from the IMPORTER, and in a published checkout there is
 *     no `node_modules` anywhere above `apps/webapp/app/` or `packages/ui/src/` to
 *     walk up into — the only install is this directory's. An absolute alias
 *     resolves identically in the monorepo and in a clone, and for react it also
 *     guarantees one instance for both.
 *
 *     This list has to move with `tsconfig.json`'s `paths`, which pins the same
 *     names for the same reason. They were out of step once: the editor and
 *     sanitizer were added to the manifest and to `paths`, so `tsc --noEmit`
 *     passed while `vite build` could not resolve them — one tool reading the
 *     pins and the other not.
 *
 * One further transform, and it is a `load` hook rather than an alias because it
 * rewrites a module's body: `shellMessagesOnly()` above keeps the marketing site's
 * copy — nav, pricing, FAQ — out of the executable. See its comment.
 *
 * `base: "./"` makes every emitted URL relative, so the bundle is origin-agnostic:
 * it works under `tauri://localhost`, `http://tauri.localhost` and `file://`
 * alike, and there is no absolute path for anything to escape through.
 */
export default defineConfig({
  /* The host client is served under real paths (`/pair`, deep links) by index fallback, so its
     asset URLs must be absolute; the two window artifacts stay origin-agnostic relative — see
     the HOST_CLIENT header above. */
  base: HOST_CLIENT ? "/" : "./",
  plugins: [
    shellMessagesOnly(),
    windowPdfjs(),
    ...(HOST_CLIENT ? [hostIndexName()] : [updaterProgressPage(), bootStamp()]),
    react(),
    {
      /* The webview loads the bundle as an ES module, where `import.meta` is valid; the smoke test
         loads it as a CLASSIC script in jsdom (which cannot run module scripts), where `import.meta`
         is a syntax error that aborts boot and renders nothing. With AttachmentPreview's
         `import("pdfjs-dist")` inlined (the window's `window-pdfjs.ts`, the served page's module), the
         only `import.meta.url` left is vite's dynamic-import preload-helper argument — and with no
         dependencies to resolve it is never read, in either load context. Neutralise it to an empty
         string so the classic-script load parses. */
      name: "ohmail:neutralise-unused-import-meta",
      enforce: "post",
      renderChunk(code) {
        return code.includes("import.meta.url") ? code.split("import.meta.url").join('""') : null;
      },
    },
  ],

  define: {
    /* apps/webapp/app/shell/engine.tsx branches on this to pick FixturesAdapter
       vs HttpAdapter. Folding it to `undefined` at build time makes the Cloud
       branch statically dead; alias (2) above makes it unreachable regardless. */
    "process.env.NEXT_PUBLIC_API_BASE": "undefined",
    /* THIS IS A DESKTOP BUILD, folded through `engine-config.ts` (`syncsWhileHidden`) so the shared
       sync scheduler is told to keep polling while the window is occluded or unfocused. A desktop
       window is not a browser tab: `document.visibilityState` reads `hidden` when the OS composites
       it out of view, which would stop the sync loop on a mail client that is supposed to keep the
       mailbox current in the background. Set for BOTH desktop WINDOW artifacts — and deliberately
       NOT for the host client, which IS a browser tab: a phone page in the background dropping to
       the slow cadence is the battery-correct behaviour this define exists to disable in a window.
       The Next web build never defines this var, so `syncsWhileHidden()` is false there and browser
       tabs keep their hidden-tab-zero-syncs behaviour unchanged — a web-side guard fails if the
       flag ever leaks on (grep `syncsWhileHidden` in the web app's test suite). */
    "process.env.NEXT_PUBLIC_DESKTOP": HOST_CLIENT ? "undefined" : JSON.stringify("1"),
    /* The storage project a WEB build's staged uploads go to, read by `engine-config.ts` beside the
       API base; no artifact here builds that engine, so it folds to `undefined` like the base. */
    "process.env.NEXT_PUBLIC_STAGING_ORIGIN": "undefined",
    /* `__OHMAIL_LOCAL_ENGINE__` was defined here while a fixtures-only preview artifact shared
       this entry — `main.tsx` branched on it and the bundler removed the arm not taken. The
       preview is retired, the entry has one arm, and the flag is gone with its last consumer
       (a define nothing reads is a knob that looks load-bearing and is not). */
    /* The version the installer is stamped with, for the About pane. Read from the manifest
       here rather than imported by the module that shows it: an import would compile the whole
       manifest — scripts, dependency ranges, the prose above them — into the artifact for one
       field. `tauri.conf.json` carries the same number and CI holds the two together. */
    __OHMAIL_VERSION__: JSON.stringify(
      (JSON.parse(fs.readFileSync(r("./package.json"), "utf8")) as { version: string }).version,
    ),
    /* The COMMIT the artifact was built from, for Settings → About. From the environment and not
       from git: the release workflow knows its own commit and a packaged build has no checkout to
       ask. A build with nothing set reports `dev`, and `build-id.ts` shows the version alone for
       any value that is not 40 hex — a partial identifier names no commit. */
    __OHMAIL_BUILD_SHA__: JSON.stringify((process.env.OHMAIL_BUILD_SHA ?? "").trim() || "dev"),
    /* The platform this bundle ships to — which is the platform it is BUILT on: the release
       workflow runs `tauri build` per platform (macos-15 / windows-latest / ubuntu-latest), one
       artifact each, and `ui:dev` runs on the machine in front of you. `src/platform.ts` maps it
       to the word the setup and settings copy uses ("this Mac" / "this PC" / "this computer");
       the webview's user agent is deliberately not consulted — WebKitGTK may present a Mac UA
       for site compatibility, which would keep the Linux build saying "Mac". */
    __OHMAIL_PLATFORM__: JSON.stringify(process.platform),
    /* HOW THIS ARTIFACT IS DISTRIBUTED — `direct` for the download page's DMG and every other
       build, `mas` for the Mac App Store one. A store copy is updated by the store and may not
       link out to a page where a subscription is bought, so the two surfaces that do either are
       withheld from it; `src/distribution.ts` owns the rule and the fallback. A DEFINE and not a
       runtime probe: a path, a receipt or a bundle id read at runtime answers differently under a
       test, a symlink or a copied app, and a store build that showed those surfaces because a
       probe returned the wrong thing is the failure this exists to make unrepresentable. */
    __OHMAIL_DISTRIBUTION__: JSON.stringify((process.env.OHMAIL_DISTRIBUTION ?? "").trim() || "direct"),
  },

  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      /* order matters: @rollup/plugin-alias matches `find` as a path prefix, so
         the longer specifier has to come first. */
      { find: "react-dom", replacement: r("./node_modules/react-dom") },
      { find: "react", replacement: r("./node_modules/react") },
      { find: "next-intl", replacement: r("./node_modules/use-intl") },

      /* The editor and the sanitizer, imported from apps/webapp/app/** rather than
         from anything under this directory — so they need pinning for the reason
         react does, and they are listed after it because a prefix match on "react"
         must not be given the chance to see "@tiptap/react". */
      { find: "@tiptap/react", replacement: r("./node_modules/@tiptap/react") },
      { find: "@tiptap/starter-kit", replacement: r("./node_modules/@tiptap/starter-kit") },
      { find: "@tiptap/extension-link", replacement: r("./node_modules/@tiptap/extension-link") },
      // Inline code, extended in `rich-editor-marks.ts` (`keepOnSplit`/`exitable`), pinned for
      // the same reason as the link extension beside it.
      { find: "@tiptap/extension-code", replacement: r("./node_modules/@tiptap/extension-code") },
      // The composer's heading and divider formats; declared in this manifest like the two above.
      { find: "@tiptap/extension-heading", replacement: r("./node_modules/@tiptap/extension-heading") },
      { find: "@tiptap/extension-horizontal-rule", replacement: r("./node_modules/@tiptap/extension-horizontal-rule") },
      /* The ProseMirror surface under the editor — RichEditor.tsx's line-scoped block
         commands import NodeSelection/TextSelection and the node/position types from
         these two subpaths, from apps/webapp/app/** like the entries above. This pair
         moves with tsconfig.json's `paths` (the header's rule): the editor slice added
         the manifest entry and neither pin, so in a published checkout `tsc --noEmit`
         failed on the types and, with that repaired alone, `vite build` still could not
         resolve the runtime import — one tool reading the pins and the other not, the
         exact drift the header warns about. The targets are the package's committed
         proxy dirs (`state/index.ts` re-exporting prosemirror-state, likewise `model/`). */
      { find: "@tiptap/pm/state", replacement: r("./node_modules/@tiptap/pm/state") },
      { find: "@tiptap/pm/model", replacement: r("./node_modules/@tiptap/pm/model") },
      // `rich-editor-marks.ts` reads `ReplaceStep` off the transform subpath; same proxy-dir rule.
      { find: "@tiptap/pm/transform", replacement: r("./node_modules/@tiptap/pm/transform") },
      { find: "@tiptap/pm/view", replacement: r("./node_modules/@tiptap/pm/view") },
      // The quoted history's Restore closes the undo group through the history subpath; same proxy-dir rule.
      { find: "@tiptap/pm/history", replacement: r("./node_modules/@tiptap/pm/history") },
      { find: "dompurify", replacement: r("./node_modules/dompurify") },
      { find: "parse5", replacement: r("./node_modules/parse5") },
      /* Each host loads the emitted pdf.js library and worker on the first PDF. tsconfig still
         resolves the real library's types. */
      { find: "pdfjs-dist", replacement: HOST_CLIENT ? r("./src/paired-pdfjs.ts") : r("./src/window-pdfjs.ts") },

      /* Anchored at both ends: a RegExp `find` replaces only the matched span,
         so a pattern that leaves the leading "./" behind yields a broken path.

         IN BOTH ARTIFACTS — see seam (2) in the header. The window bundle and the
         served host client each render the shared shell, whose demo branch names
         the fixtures adapter; neither may carry the sample world, so the module
         resolves to the refusing stub and the corpus behind it never enters the
         graph. (The sync client, by contrast, is aliased in NEITHER artifact:
         both are engine-bearing and construct the real `HttpAdapter`.) */
      { find: /^(?:.*\/)?adapters\/fixtures-adapter\.js$/, replacement: r("./src/no-fixtures-adapter.ts") },

      /* The Cloud API client, absent — IN BOTH ARTIFACTS, and the lack of a
         `LOCAL_ENGINE` condition is the whole point rather than an oversight.
         Neither desktop artifact has a Cloud account or a server to reach: both
         talk to a local engine over a pipe, and `src/cloud-suggest.ts` imports
         this module's types only (`import type`), taking its transport through
         `src/bridge-fetch.ts`. The ten shell and view modules that import it all
         ask `apiConfigured()` first, and the stub answers `false` exactly where
         the real client — with no API base compiled in — throws `api_unconfigured`.

         WITHOUT THIS ALIAS THE BUNDLE BUILT HERE IS NOT THE BUNDLE THAT SHIPS.
         The published tree writes this same stub over `apps/webapp/app/api-client.ts`
         (`DEST_ALIASES` in `scripts/publish-desktop.mjs`), so every released binary
         has always been built against it; only the monorepo compiled the real
         module. That divergence was not theoretical — it put a `POST /auth/refresh`
         with an `X-CSRF-Token` header into the preview built here, from
         `app/session-refresh.ts`, a module that does not exist in the published
         tree at all. `scan-artifact.mjs` read the header correctly and failed, on
         bytes that ship nowhere. Aliasing here makes the artifact under the guard
         the artifact under the installer.

         Anchored so `no-api-client` cannot match itself: the optional group must
         end in `/`, and the character before `api-client` there is `-`. */
      { find: /^(?:.*\/)?api-client$/, replacement: r("./src/no-api-client.ts") },

      { find: "@ohmail/tokens/omarchy-rule", replacement: r("../../packages/tokens/omarchy/rule.ts") },

      { find: "@ohmail/tokens/mono-palettes", replacement: r("../../packages/tokens/src/design/mono-palettes.ts") },
      { find: "@ohmail/tokens/tokens.css", replacement: r("../../packages/tokens/src/tokens.css") },
      { find: "@ohmail/tokens/faces.css", replacement: r("../../packages/tokens/src/faces.css") },
      { find: "@ohmail/tokens/mono.css", replacement: r("../../packages/tokens/src/mono.css") },
      // The design's sheets and values (the kit's), ABOVE the bare name: `find` matches as a path prefix.
      { find: "@ohmail/tokens/design.css", replacement: r("../../packages/tokens/src/design/tokens.css") },
      { find: "@ohmail/tokens/design/motion.css", replacement: r("../../packages/tokens/src/design/motion.css") },
      { find: "@ohmail/tokens/design/fonts.css", replacement: r("../../packages/tokens/src/design/fonts.css") },
      { find: "@ohmail/tokens/design", replacement: r("../../packages/tokens/src/design/tokens.ts") },
      { find: "@ohmail/tokens/pull-mark", replacement: r("../../packages/tokens/src/pull-mark.ts") },
      { find: "@ohmail/tokens", replacement: r("../../packages/tokens/src/index.ts") },
      /* The sample adapter's entry, which the shared shell's demo arm imports. It resolves to
         the real entry file, and that file's one statement re-exports from
         `./adapters/fixtures-adapter.js`: the stub alias above. */
      { find: "@ohmail/testing/adapter", replacement: r("../../packages/testing/src/adapter.ts") },
      /* `@ohmail/testing` needs no entry: its one importer was the real fixtures adapter, which
         the stub alias above takes out of the graph — so the corpus is unresolvable here by
         construction, not merely unimported. */
      /* The durable-write door, BEFORE the bare package name: `find` matches as a path prefix,
         so the barrel entry below would swallow this subpath if it came first. It is a real
         edge in this program — `packages/app-logic/src/storage/durable.ts` re-exports it and the desktop
         compiles that file — and the leaf keeps the engine barrel out of the marketing bundle
         over in the web app. `tsconfig.json`'s `paths` carries the same pair. */
      { find: "@ohmail/imap-admission-policy", replacement: r("../../packages/imap-admission-policy/src/index.ts") },
      { find: "@ohmail/client-engine/durable", replacement: r("../../packages/client-engine/src/durable.ts") },
      { find: "@ohmail/client-engine/send-fingerprint", replacement: r("../../packages/client-engine/src/send-fingerprint.ts") },
      { find: "@ohmail/client-engine/html-tree-budget", replacement: r("../../packages/client-engine/src/html-tree-budget.ts") },
      { find: "@ohmail/client-engine/calendar-acts", replacement: r("../../packages/client-engine/src/calendar-acts.ts") },
      { find: "@ohmail/client-engine/calendar-writes", replacement: r("../../packages/client-engine/src/calendar-writes.ts") },
      { find: "@ohmail/client-engine/providers", replacement: r("../../packages/client-engine/src/providers.ts") },
      { find: "@ohmail/client-engine", replacement: r("../../packages/client-engine/src/index.ts") },
      // The kit's doors and its squares window, ABOVE the old kit's bare name.
      { find: "@ohmail/ui/body-parts", replacement: r("../../packages/ui/src/body-parts.ts") },
      { find: "@ohmail/ui/file-size", replacement: r("../../packages/ui/src/format/file-size.ts") },
      { find: "@ohmail/ui/sender-sheet", replacement: r("../../packages/ui/src/sender-sheet.ts") },
      { find: "@ohmail/ui/viewport", replacement: r("../../packages/ui/src/ui-zoom.ts") },
      { find: "@ohmail/ui/text-field", replacement: r("../../packages/ui/src/primitives/TextField.tsx") },
      { find: "@ohmail/ui/date-picker-view", replacement: r("../../packages/ui/src/primitives/DatePicker.tsx") },
      { find: "@ohmail/ui/toast", replacement: r("../../packages/ui/src/primitives/toast-context.ts") },
      { find: "@ohmail/ui/base", replacement: r("../../packages/ui/src/base/index.ts") },
      { find: "@ohmail/ui/mail", replacement: r("../../packages/ui/src/mail/index.ts") },
      { find: "@ohmail/ui/squares-window", replacement: r("../../packages/ui/src/squares-window.ts") },
      { find: "@ohmail/ui/stream-estimate", replacement: r("../../packages/ui/src/composites/stream-estimate.ts") },
      { find: "@ohmail/ui/portal-renderer", replacement: r("../../packages/ui/src/base/Overlays/portal-renderer.ts") },
      // The kit's calendar parts: the reader's return menu picks its day with them.
      { find: "@ohmail/ui/calendar", replacement: r("../../packages/ui/src/calendar/index.ts") },
      { find: "@ohmail/ui/theme", replacement: r("../../packages/ui/src/theme/ThemeProvider.tsx") },
      { find: "@ohmail/ui", replacement: r("../../packages/ui/src/index.ts") },
      /* Behaviour without a screen: a folder's door, then a file by its own name. `tsconfig.json`'s
         `paths` carries the same pair, and the host contract's line under it. */
      // Calendar directories two levels down need explicit entries before the file pattern.
      { find: "@ohmail/app-logic/calendar/alerts", replacement: r("../../packages/app-logic/src/calendar/alerts/index.ts") },
      { find: "@ohmail/app-logic/calendar/beside", replacement: r("../../packages/app-logic/src/calendar/beside/index.ts") },
      { find: "@ohmail/app-logic/calendar/setup", replacement: r("../../packages/app-logic/src/calendar/setup/index.ts") },
      { find: "@ohmail/app-logic/calendar/found", replacement: r("../../packages/app-logic/src/calendar/found/index.ts") },
      { find: "@ohmail/app-logic/calendar/invitations", replacement: r("../../packages/app-logic/src/calendar/invitations/index.ts") },
      { find: /^@ohmail\/app-logic\/([a-z-]+)$/, replacement: `${r("../../packages/app-logic/src")}/$1/index.ts` },
      { find: /^@ohmail\/app-logic\/([a-z-]+(?:\/[a-z-]+)*\/[A-Za-z0-9-]+)$/, replacement: `${r("../../packages/app-logic/src")}/$1.ts` },
      // The letter's body: its three leaves ABOVE its door, each by its own file. `tsconfig.json`'s `paths` carries the same four.
      { find: "@ohmail/letter-body/links", replacement: r("../../packages/letter-body/src/rendered-links.ts") },
      { find: "@ohmail/letter-body/cache", replacement: r("../../packages/letter-body/src/mail-doc-cache.ts") },
      { find: "@ohmail/letter-body/words", replacement: r("../../packages/letter-body/src/words.ts") },
      { find: /^@ohmail\/letter-body$/, replacement: r("../../packages/letter-body/src/index.ts") },
      { find: "@ohmail/app/calendar", replacement: r("../../packages/app/src/calendar/index.ts") },
      { find: "@ohmail/app/account/way-out", replacement: r("../../packages/app/src/account/way-out/index.ts") },
      { find: "@ohmail/app/doors/signed-out", replacement: r("../../packages/app/src/doors/signed-out/index.ts") },
      { find: "@ohmail/app/doors/stage", replacement: r("../../packages/app/src/doors/stage/index.ts") },
      { find: "@ohmail/app/host/browser", replacement: r("../../packages/app/src/host/browser/index.ts") },
      { find: "@ohmail/app/host", replacement: r("../../packages/app/src/host/index.ts") },
      { find: "@ohmail/app/keys/sheet", replacement: r("../../packages/app/src/keys/sheet/index.ts") },
      { find: "@ohmail/app/mail-state", replacement: r("../../packages/app/src/mail-state/index.ts") },
      { find: "@ohmail/app/settings/browser", replacement: r("../../packages/app/src/settings/browser/index.ts") },
      { find: "@ohmail/app/mail", replacement: r("../../packages/app/src/mail/index.ts") },
      { find: "@ohmail/app/mailboxes/connect", replacement: r("../../packages/app/src/mailboxes/connect/index.ts") },
      { find: /^@ohmail\/app\/mailboxes$/, replacement: r("../../packages/app/src/mailboxes/index.ts") },
      { find: /^@ohmail\/app\/mailboxes\/connect$/, replacement: r("../../packages/app/src/mailboxes/connect/index.ts") },
      { find: /^@ohmail\/app\/doors\/signed-out$/, replacement: r("../../packages/app/src/doors/signed-out/index.ts") },
      { find: /^@ohmail\/app\/doors\/stage$/, replacement: r("../../packages/app/src/doors/stage/index.ts") },
      { find: "@ohmail/app/ohbox", replacement: r("../../packages/app/src/ohbox/index.ts") },
      { find: "@ohmail/app/profile-import", replacement: r("../../packages/app/src/profile-import/index.ts") },
      // The reader the seated Ohbox mounts, its letter's body above its door: the web shell's reader parts read both.
      { find: "@ohmail/app/reader/body", replacement: r("../../packages/app/src/reader/body/index.ts") },
      { find: "@ohmail/app/reader", replacement: r("../../packages/app/src/reader/index.ts") },
      // The letter editor's schema, marks and commands, each by its own file: the web shell's editor reads them.
      { find: "@ohmail/app/write/editor/schema", replacement: r("../../packages/app/src/write/editor/schema.ts") },
      { find: "@ohmail/app/write/editor/commands", replacement: r("../../packages/app/src/write/editor/commands.ts") },
      { find: "@ohmail/app/write/editor/marks", replacement: r("../../packages/app/src/write/editor/marks.ts") },
      { find: "@ohmail/app/write", replacement: r("../../packages/app/src/write/index.ts") },
      { find: "@ohmail/app/settings/ai/budget", replacement: r("../../packages/app/src/settings/ai/budget.ts") },
      { find: "@ohmail/app/settings/ai", replacement: r("../../packages/app/src/settings/ai/index.ts") },
      { find: "@ohmail/app/settings/browser", replacement: r("../../packages/app/src/settings/browser/index.ts") },
      { find: "@ohmail/app/settings/away", replacement: r("../../packages/app/src/settings/away/index.ts") },
      { find: "@ohmail/app/settings/folders", replacement: r("../../packages/app/src/settings/folders/index.ts") },
      { find: "@ohmail/app/settings/general", replacement: r("../../packages/app/src/settings/general/index.ts") },
      { find: "@ohmail/app/settings/help", replacement: r("../../packages/app/src/settings/help/index.ts") },
      { find: "@ohmail/app/settings/notifications", replacement: r("../../packages/app/src/settings/notifications/index.ts") },
      { find: "@ohmail/app/settings/rules", replacement: r("../../packages/app/src/settings/rules/index.ts") },
      { find: "@ohmail/app/settings/screener", replacement: r("../../packages/app/src/settings/screener/index.ts") },
      { find: "@ohmail/app/settings/signatures", replacement: r("../../packages/app/src/settings/signatures/index.ts") },
      { find: "@ohmail/app/settings/tags", replacement: r("../../packages/app/src/settings/tags/index.ts") },
      { find: "@ohmail/app/screener", replacement: r("../../packages/app/src/screener/index.ts") },
      { find: "@ohmail/app/settings/travelled-change", replacement: r("../../packages/app/src/settings/browser/TravelledChangeLine.tsx") },
      { find: "@ohmail/app/settings", replacement: r("../../packages/app/src/settings/index.ts") },
      { find: "@ohmail/app/search", replacement: r("../../packages/app/src/search/index.ts") },
      { find: "@ohmail/app/palette", replacement: r("../../packages/app/src/palette/index.ts") },
      /* The text reader, and the translator it builds on, from this install: no root install stands beside the package
         when the platform jobs build this window. */
      { find: "@ohmail/app/text/fill", replacement: r("../../packages/app/src/text/fill.ts") },
      { find: "@ohmail/app/frame/boot", replacement: r("../../packages/app/src/frame/boot-stamp.ts") },
      { find: "@ohmail/app/frame/scope", replacement: r("../../packages/app/src/frame/scope.tsx") },
      { find: "@ohmail/app/frame", replacement: r("../../packages/app/src/frame/index.ts") },
      { find: "@ohmail/app/text", replacement: r("../../packages/app/src/text/index.ts") },
      { find: /^use-intl\/core$/, replacement: r("./node_modules/use-intl/dist/esm/core.js") },
      // The calendar's core: the zone rules and the series' expansion the shell's calendar alerts are made with.
      { find: "@ohmail/cal-core", replacement: r("../../packages/cal-core/src/index.ts") },
      /* Types only, so no import of it survives to be bundled; listed because `tsconfig.json`'s
         `paths` carries it and the two maps are held to each other. */
      { find: "@ohmail/wire", replacement: r("../../packages/wire/src/index.ts") },

      /* The calendar reader — with `folder-name` and `drain-policy` below, one of the THREE
         `@trafficflow/*` specifiers that reach this bundle.
         It is imported by `packages/client-engine/src/engine.ts` and by the attachment strip
         and event card under `apps/webapp/app/components/`, all three of which are published.
         In THIS tree the specifier resolves without help, through the workspace link and
         `packages/core`'s own exports map — which is exactly why its absence here was
         invisible until the published tree built it: over there `packages/core/src/ics.ts` is
         a single published FILE with no package.json beside it and no workspace to link, so
         Rollup could not resolve the import and every platform job died at `vite build` while
         the engine bundle (which has its own resolver) went green beside them. Same reason the
         four entries above exist; listed after them because it is the same kind of seam. */
      { find: "@trafficflow/core/ics", replacement: r("../../packages/core/src/ics.ts") },
      { find: "@trafficflow/core/mailbox-address", replacement: r("../../packages/core/src/mailbox-address.ts") },
      { find: "@trafficflow/core/url-escapes", replacement: r("../../packages/core/src/url-escapes.ts") },
      { find: "@trafficflow/core/image-dimensions", replacement: r("../../packages/core/src/image-dimensions.ts") },
      { find: "@trafficflow/core/away-scope", replacement: r("../../packages/core/src/away-scope.ts") },
      { find: "@trafficflow/core/calendar-privacy", replacement: r("../../packages/core/src/calendar-privacy.ts") },
      { find: "@trafficflow/core/screener-acknowledgements", replacement: r("../../packages/core/src/screener-acknowledgements.ts") },
      /* The organized six and the retro-move question — `@ohmail/client-engine` re-exports
         `retroPassWouldMove` from this leaf, so the shell's screening sheet pulls it into the
         renderer bundle. Aliased in BOTH files or the mirror's build fails where nothing here
         can (`test/desktop-shell.test.ts`). */
      { find: "@trafficflow/core/destinations", replacement: r("../../packages/core/src/destinations.ts") },
      /* The folder-name validator (FOLDERS-SPEC.md stage 2) — the rail's Folders group
         validates a create/rename BEFORE the wire with the same rules the server runs, and
         `FoldersRailGroup.tsx` is published shell. A browser-safe leaf (`types.ts` re-export,
         zero imports), resolved here for exactly `ics`'s reason. */
      { find: "@trafficflow/core/folder-name", replacement: r("../../packages/core/src/folder-name.ts") },
      /* The mirrors' shared drain policy (INSTANT-ARCH §6.7) — the staleness threshold, the
         dense-page limit and the three freshness states, held in ONE module so the client engine
         and the desktop sidecar's mirror cannot drift. `packages/client-engine/src/engine.ts`
         imports it, and that file is in this bundle, so the specifier has to resolve HERE for the
         same reason `ics` does: in the published tree there is no workspace link and no
         package.json beside the file, and Rollup would die at `vite build` on every platform.
         A browser-safe leaf like the two above — zero imports, no store, no clock, no DOM. */
      { find: "@trafficflow/core/drain-policy", replacement: r("../../packages/core/src/drain-policy.ts") },
      /* `Re: ` exactly once — the FOURTH such specifier, and it reaches this bundle by the most
         direct route of any of them: `packages/client-engine/src/mutations.ts` imports it, and
         that file is the compose window's own mutation layer.
         It moved out of `mutations.ts` because a SECOND surface composes replies now — the away
         responder, which is reply-only and runs in `packages/services` on three hosts, none of
         which may import the browser engine. Two copies of this rule is how `Re: RE: Re:` ships on
         the one reply in the product that no human reads before it leaves.
         Listed here for `ics`'s exact reason, which is worth restating because the failure is
         invisible in this tree: the specifier resolves fine through the workspace link and core's
         own exports map HERE, and in the published tree `reply-subject.ts` is a single file with
         no package.json beside it and no workspace to link, so Rollup would die at `vite build` on
         every platform job while the engine bundle went green beside them. A browser-safe leaf
         like the three above — one regex, zero imports. */
      { find: "@trafficflow/core/reply-subject", replacement: r("../../packages/core/src/reply-subject.ts") },
      /* The search ranking rule — the FIFTH such specifier, reaching this bundle through
         `packages/client-engine/src/search.ts`, which is the local index this shell searches on
         every keystroke. It holds which tier an answer is, when the typo-tolerant tier may be
         shown at all, and the relevance/recency/identity key sequence that orders it — shared
         with `packages/services`' SQL search so the desktop and the hosted archive cannot order
         one question two ways. Listed here for `ics`'s exact reason, restated once more because
         the failure is invisible in this tree: the workspace link and core's own exports map
         resolve it HERE, and in the published tree `search-rank.ts` is a lone file with no
         package.json beside it, so Rollup would die at `vite build` on every platform job. A
         browser-safe leaf like the four above — zero imports. */
      { find: "@trafficflow/core/search-rank", replacement: r("../../packages/core/src/search-rank.ts") },
      { find: "@trafficflow/core/consent-placement", replacement: r("../../packages/core/src/consent-placement.ts") },
      /* The pairing link's grammar — the SIXTH admitted leaf. It reaches this bundle through
         `packages/client-engine/src/pair-link.ts`, which is now a re-export of core's copy: the
         file moved because a THIRD graph parses these links. `apps/sidecar` pastes one printed
         by another machine's desktop, and that process may not link the client-engine barrel
         (the sidecar's own one-pipeline census asserts it). Dependency-free source like the
         five above — no node builtin, no DOM, no store, no clock. */
      { find: "@trafficflow/core/pair-link", replacement: r("../../packages/core/src/pair-link.ts") },
      { find: "@trafficflow/core/mailto", replacement: r("../../packages/core/src/mailto.ts") },
      { find: "@trafficflow/core/attachment-limits", replacement: r("../../packages/core/src/attachment-limits.ts") },
      { find: "@trafficflow/core/sender-headers", replacement: r("../../packages/core/src/sender-headers.ts") },
      { find: "@trafficflow/core/rule-order", replacement: r("../../packages/core/src/rule-order.ts") },
      { find: "@trafficflow/core/conversation-fold", replacement: r("../../packages/core/src/conversation-fold.ts") },
      { find: "@trafficflow/core/reader-refusal", replacement: r("../../packages/core/src/reader-refusal.ts") },
      { find: "@trafficflow/core/outbound-text", replacement: r("../../packages/core/src/outbound-text.ts") },
      { find: "@trafficflow/core/suggestion-consent", replacement: r("../../packages/core/src/suggestion-consent.ts") },
      { find: "@trafficflow/core/model-name", replacement: r("../../packages/core/src/model-name.ts") },
      { find: "@trafficflow/core/suggestion-consent", replacement: r("../../packages/core/src/suggestion-consent.ts") },
      /* The diagnostic file's one builder (Settings → About), shared with the phone. Its files
         import each other and core's logger allowlist, and nothing outside core. */
      { find: "@trafficflow/core/diagnostics", replacement: r("../../packages/core/src/diagnostics/index.ts") },
    ],
  },

  build: {
    /* Two output directories, never shared: the WINDOW dist is what Tauri embeds and what the
       publish pins, and a host build writing into it would hand the artifact censuses a bundle
       they were not written for. `dist-host` is what `tauri.engine.conf.json` packages as the
       `host-client` resource and the engine's static handler serves. */
    outDir: HOST_CLIENT ? "dist-host" : "dist",
    emptyOutDir: true,
    /* Vite's modulepreload polyfill is the one line of the output that calls
       `fetch()` — it re-requests preload hrefs on browsers without native
       support. Every webview ohmail runs in (WKWebView, WebView2, WebKitGTK)
       has had modulepreload for years, and a bundle that grep-cleanly contains
       no `fetch(` at all is worth more here than a polyfill for browsers this
       app cannot be opened in. */
    modulePreload: false,
    /* Tauri ships the sources' shape, not their names — but a bundle that
       cannot be read back is not verifiable, so keep the module graph legible
       in the artifact inspection step. */
    sourcemap: false,
    target: "es2022",
    assetsInlineLimit: 0,
    /* THE PAIRED HALF of the window bundle's declared IIFE format (`output.format` below).
       Vite emits a separate stylesheet only for the `es` and `cjs` output formats; for every
       other format it folds the whole sheet into the chunk as a script-created <style>, which
       would mean the window paints unstyled until 1.5 MB of JavaScript has parsed and run —
       a white flash on a cold start, and a dark-theme one at that. With ONE chunk
       (`inlineDynamicImports`) there is nothing to code-split anyway, so a single stylesheet is
       the honest spelling of what this build already produces: `assets/style-<hash>.css`, whose
       content is byte-identical to the `assets/index-<hash>.css` it replaces (same content
       hash). The host arm keeps Vite's default. */
    ...(HOST_CLIENT ? {} : { cssCodeSplit: false }),
    /* Emit ONE chunk, no dynamic-import split. The shared shell's only dynamic import is
       AttachmentPreview.tsx's `import("pdfjs-dist")`, which resolves to a small module here
       (`window-pdfjs.ts`, or the served page's module). Vite otherwise code-splits it and wraps the call in a preload helper
       that references `import.meta.url`; the smoke loads the bundle as a CLASSIC script (jsdom cannot
       run module scripts), where `import.meta` is a syntax error that aborts the whole boot and
       renders nothing. Inlining removes the split and the `import.meta`, so the bundle boots as one
       file. The library itself is not in the chunk: `window-pdfjs.ts` imports the dist's own
       `pdf.min.mjs` at runtime, the one dynamic import the smoke admits. */
    rollupOptions: {
      /* The host client enters through its own document; the window artifacts keep the implicit
         root `index.html`. `hostIndexName()` renames the emission — see the plugin. */
      ...(HOST_CLIENT ? { input: r("./host.html") } : {}),
      output: {
        inlineDynamicImports: true,
        /* THE WINDOW BUNDLE IS A CLASSIC, SELF-CONTAINED SCRIPT — AND NOW IT IS DECLARED,
           NOT INCIDENTAL. `scripts/smoke.mjs` drops the `type="module"` attribute and runs the
           chunk in jsdom, which has no ESM loader; that substitution is a no-op only while the
           chunk really carries no top-level `import`/`export`. Nothing DECLARED that, so one
           new import took it away, and the failure is worth writing down because it is not
           where anyone looks:

             `packages/tokens/omarchy/mapping.js` is the palette law, pinned byte-identical to
             the prototype spec by two tests, and its UMD body assigns `module.exports` at the
             top level. Once it entered this graph the single chunk had NO ESM syntax left of
             its own — while carrying that one CommonJS marker. Vite's `vite:esbuild-transpile`
             runs esbuild over the whole rendered chunk with `format: "esm"`; esbuild therefore
             read the chunk as CommonJS and CONVERTED it, emitting
             `var m = __commonJS(…); … export default m();`. jsdom then died on the `export`
             before React mounted: 33 of 43 checks, on all three platform jobs at once, with no
             artifact to attach to a release.

           Vite's CommonJS interop is NOT what did this — its `include` is `[/node_modules/]`
           and it never sees this file. Measured, not inferred: excluding the file from
           `commonjsOptions` changed the output not at one byte, and `esbuild.transform` of a
           UMD body with `format: "esm"` reproduces the `__commonJS` + `export default` pair on
           its own.

           `format: "iife"` closes both halves by construction. Rollup wraps the chunk in a
           function expression, so no CommonJS marker is top-level any more; and Vite maps no
           esbuild format for `iife`, so esbuild is never asked to convert a format in the
           first place. The output is `(function(){"use strict"; … })();` — zero `import`,
           zero `export`, zero `import.meta` — which is what the smoke's comment always claimed
           and can now rely on.

           The HOST arm stays an ES module deliberately: it is served over HTTP to a real
           browser, nothing loads it as a classic script, and `mapping.js` is not in its graph
           (zero `MONO_MAP` in `dist-host`) — so it never had this defect to fix. */
        ...(HOST_CLIENT ? {} : { format: "iife" as const }),
      },
    },
  },

  server: { port: 5174, strictPort: true },
});
