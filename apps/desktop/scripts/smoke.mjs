#!/usr/bin/env node
/**
 * smoke.mjs — the render check for the embedded UI bundles.
 *
 * It deliberately checks the ARTIFACT rather than the sources —
 * `dist/index.html` and the emitted chunks, exactly the bytes the installers
 * carry — because a bundle that builds and renders nothing is the failure mode
 * a compile step cannot catch.
 *
 * What it proves, per run:
 *   1. the bundle parses and executes to completion, with zero console errors
 *      and zero uncaught exceptions;
 *   2. it draws: the rail, its app controls, the views' entry points and real
 *      mail are in the DOM, not an empty <div id="root">;
 *   3. nothing collapsed: no "N more" style placeholder stands in for mail
 *      (all mail is always rendered, never summarised into a count);
 *   4. it is offline: the document requested only files in the window bundle,
 *      and calling `fetch` from inside the page throws.
 *
 * jsdom, not a real browser: this runs on every runner with no download and no
 * display, and layout is not what is at risk here — the Blanc geometry is
 * verified against the design system in packages/ui's own suite.
 *
 * ── ONE WINDOW BUNDLE, AND THE OFFLINE AUDIT IT INHERITED ─────────────────
 *
 * `--expect engine` names the artifact under test: the window bundle that goes
 * inside a binary compiled with the Rust `local-engine` feature, which reaches
 * a mail engine on this machine over the shell's command channel
 * (`src/bridge-fetch.ts`). It is the only value, and it is still REQUIRED —
 * the artifact is declared, not sniffed, and the flag once distinguished a
 * second, fixtures-only "interface preview" (retired under the no-demo rule;
 * a caller passing `--expect preview` is told it is gone rather than handed
 * these checks under an old name).
 *
 * Four sections:
 *
 *   · 1–3: it executed cleanly, it drew, nothing collapsed. The two assertions
 *     that matter most, "no uncaught exceptions" and "no console errors", catch
 *     exactly the released defect this mode exists for — a build whose sync
 *     client threw inside a React render and showed a blank white window the
 *     moment a mailbox served.
 *   · 4, THE OFFLINE AUDIT — inherited from the retired preview and now run on
 *     the artifact that SHIPS, which is strictly more than it proved before:
 *     `installOfflineGuard()` is in this bundle's entry, the page's whole reach
 *     is the shell's command channel, and fetch/XHR/WebSocket/EventSource/
 *     sendBeacon must all refuse. The bridge is `invoke`, not `fetch`, so the
 *     engine build passes this audit BY DESIGN rather than by exemption.
 *   · 5: a stub command channel stands in for the shell, serves one small
 *     mailbox, and the checks assert the window asked for it, reached it over
 *     the bridge and drew it — with no demo ribbon over somebody's own mail.
 *
 *   node scripts/smoke.mjs [--dist dist] --expect engine
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM, ResourceLoader } from "jsdom";

// jsdom provides the window and Node evaluates the actual module graph in that window.
if (typeof vm.SourceTextModule !== "function") {
  const run = spawnSync(process.execPath, ["--experimental-vm-modules", ...process.argv.slice(1)], {
    stdio: "inherit",
  });
  if (run.error) throw run.error;
  process.exit(run.status ?? 1);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..");

const args = process.argv.slice(2);
const distArg = args.indexOf("--dist");
const DIST = path.resolve(APP, distArg >= 0 ? (args[distArg + 1] ?? "dist") : "dist");

/* The artifact under test, still DECLARED rather than defaulted or sniffed, and with one valid
   value now. `preview` used to be one — the retired fixtures artifact — and is refused with its
   own sentence so a stale caller learns what happened instead of getting these checks under an
   old name. */
const expectArg = args.indexOf("--expect");
const EXPECT = expectArg >= 0 ? args[expectArg + 1] : undefined;
if (EXPECT !== "engine") {
  process.stderr.write(
    EXPECT === "preview"
      ? `smoke: the interface preview is retired — the app has no demo artifact to smoke.\n` +
        `  The window bundle is the one artifact: npm run ui:build:engine && npm run smoke\n`
      : `smoke: --expect takes "engine"; got ${EXPECT === undefined ? "nothing" : `"${EXPECT}"`}\n`,
  );
  process.exit(1);
}

const failures = [];
let checks = 0;
const check = (label, ok, detail = "") => {
  checks++;
  if (!ok) failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
};

/* A check that CANNOT LOOK and a check that finds nothing must never be the same
   output, so a missing bundle is a non-zero exit before a single assertion runs
   — never a green run over an empty check list. */
if (!fs.existsSync(path.join(DIST, "index.html"))) {
  process.stderr.write(
    `smoke: no ${EXPECT} bundle at ${DIST}\n` +
      `  Build it first:  npm run ui:build:engine\n`,
  );
  process.exit(1);
}

/* ─────────────────────────────────────────────── the recording loader ── */
/* Every byte the document asks for passes through here. A request for anything
   that is not a file inside dist/ is refused AND recorded, so "zero network"
   is an assertion about observed behaviour, not a claim about the source. */
const requested = [];
class DistOnlyLoader extends ResourceLoader {
  fetch(url, options) {
    requested.push(url);
    if (!url.startsWith("file://")) return Promise.reject(new Error(`refused: ${url}`));
    const file = fileURLToPath(url);
    if (!file.startsWith(DIST + path.sep)) return Promise.reject(new Error(`outside dist: ${url}`));
    return super.fetch(url, options);
  }
}

/* ────────────────────────────── the shell, stubbed (engine mode only) ── */
/**
 * `window.__TAURI_INTERNALS__` is the WHOLE seam. `src/bridge-fetch.ts` reads
 * that one global and nothing else — `shell()` and `bridgeAvailable()` both look
 * for `invoke` on it — and `src/native.ts` additionally wants
 * `transformCallback` for the menu listener. So two functions are the entire
 * stand-in for the Rust side, and the bundle under test is the real one.
 *
 * THE WIRE IS THE SHELL'S AND IS NOT INVENTED HERE. `engine_request` answers one
 * byte string:
 *
 *     [ 4 bytes big-endian: metadata length ][ metadata JSON ][ body bytes ]
 *
 * with the metadata `{ status, statusText, h: [[name, value], …] }`. The bytes go
 * back as an ArrayBuffer, which is what the runtime's in-process command scheme
 * answers a raw response with — the transport this window's CSP admits. The
 * runtime's JSON fallback (a plain array of byte values) still works, and is
 * counted and warned about by `asBytes`; section 4 asserts it never ran here.
 */
const invoked = [];
/** `engine_request` URLs this stub has no answer for. Asserted empty — see below. */
const unmodelled = [];
/**
 * THE `/health` VERDICT IS HELD BY THIS HARNESS, and released on its say-so — not by the stub, and
 * not by a timer. Every `/health` ask awaits the CURRENT `healthHeld`; the two-run block below says
 * who releases it and when: run A's gate is NEVER released (its DOM is closed still waiting), and
 * run B's is released the moment the gate asks. `armHealthGate` mints a fresh, unreleased gate per
 * run, and `releaseHealth` stamps the position in `invoked` at which the verdict landed (-1 until
 * then). An instant answer could not tell "waited for the verdict" from "mounted optimistically
 * while it was pending" — a request is recorded before its promise settles — and any timed release
 * inside ONE DOM leaves the band past the timer for an optimistic mount to land in unnoticed,
 * which is why there are two runs rather than a longer timer.
 */
let healthReleasedAt = -1;
let releaseHealth = () => {};
let healthHeld = Promise.resolve();
const armHealthGate = () => {
  healthReleasedAt = -1;
  healthHeld = new Promise((resolve) => {
    releaseHealth = () => {
      if (healthReleasedAt === -1) healthReleasedAt = invoked.length;
      resolve();
    };
  });
};
armHealthGate();

const encoder = new TextEncoder();
function frame(status, statusText, body) {
  const payload = encoder.encode(JSON.stringify(body));
  const meta = encoder.encode(
    JSON.stringify({ status, statusText, h: [["content-type", "application/json"]] }),
  );
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out.buffer;
}

/**
 * THE ONE MAILBOX THE STUB SERVES, and why it is not an empty page.
 *
 * An empty `/sync` page renders the "Nothing in your Ohbox" state, which draws no
 * rows in its named lists at all — so the bundle would be asserted against the emptiest surface it
 * has, which is close to asserting nothing. Real rows exercise the selectors, the
 * consent projection, the row components and the reading pane's empty state.
 *
 * THE RULE IS LOAD-BEARING AND IS NOT DECORATION. `consent-cutline.ts` presents an
 * INBOX message from a sender with NO rule in the Screener, not the Ohbox — sitting
 * in the INBOX is not consent. Without the rule below these two messages would
 * render as a Screener count and the row checks would be asserting an empty Ohbox.
 *
 * Addresses are under `.invalid`, which is reserved and resolves nowhere.
 */
const SENDER = { name: "Renate Kowalski", address: "renate@ohmail.invalid" };
const MAILBOX_ID = "mb_smoke";
const SERVED = [
  {
    id: "msg_smoke_1",
    subject: "The lease renewal, and the two dates it turns on",
    snippet:
      "Both dates are in the second half of the month, so there is time — but the notice " +
      "period starts from the earlier one and not from the signature.",
    unread: true,
  },
  {
    id: "msg_smoke_2",
    subject: "Re: the survey, and what the surveyor actually wrote",
    snippet:
      "The report is shorter than the summary made it sound. The one paragraph that matters " +
      "is about the roof, and it is not the paragraph the listing quoted.",
    unread: false,
  },
];
/**
 * A SENTENCE ONLY THE BATCH BODY READ CAN PUT ON THE WIRE.
 *
 * `/sync` already carries each message's snippet, so a body that WAS the snippet made the two
 * routes indistinguishable downstream: every check below passed on the sync payload alone, and
 * the batch route could have gone unasked — or been answered by a laxer stub — with nothing
 * saying so. A real body contains its snippet and continues past it, so appending is the
 * faithful shape as well as the distinguishable one.
 */
const HYDRATED_TAIL = "The rest of this paragraph exists only in the fetched body.";

/** The served mail as `GET /messages/timeline` answers it: dated as `syncPage` dates it. */
function servedTimeline(url) {
  const zone = new URLSearchParams(url.split("?")[1] ?? "").get("zone") ?? "UTC";
  const monthOf = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit" });
  const months = new Map();
  SERVED.forEach((m, i) => {
    const date = new Date(Date.now() - (20 + i * 40) * 60_000).toISOString();
    const month = monthOf.format(new Date(date)).slice(0, 7);
    const had = months.get(month);
    if (had) had.count++;
    else months.set(month, { month, count: 1, first: { date, id: m.id } });
  });
  return { total: SERVED.length, months: [...months.values()], undated: 0 };
}

function syncPage() {
  /* Relative to now rather than a fixed date: the Ohbox groups by recency, and a
     row minted at a hard-coded instant would drift into a different group as the
     file aged — a check that changes meaning with the calendar. */
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const now = at(0);
  const message = (m, i) => ({
    id: m.id,
    accountId: "acc_smoke",
    mailboxId: MAILBOX_ID,
    threadId: null,
    messageIdHeader: `<${m.id}@ohmail.invalid>`,
    subject: m.subject,
    from: SENDER,
    to: [{ name: null, address: "you@ohmail.invalid" }],
    cc: [],
    date: at(20 + i * 40),
    folder: "INBOX",
    snippet: m.snippet,
    unread: m.unread,
    hasAttachments: false,
    attachmentCount: 0,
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
    updatedAt: at(20 + i * 40),
  });

  return {
    changes: {
      creates: [
        {
          type: "rule",
          op: "create",
          id: "rule_smoke",
          seq: 1,
          updatedAt: now,
          entity: {
            id: "rule_smoke",
            kind: "sender",
            match: SENDER.address,
            destination: "INBOX",
            priority: 100,
            provenance: "manual",
            enabled: true,
            stats: { hits: SERVED.length, lastHitAt: now, demotions: 0 },
            createdAt: now,
            updatedAt: now,
          },
        },
        ...SERVED.map((m, i) => ({
          type: "message",
          op: "create",
          id: m.id,
          seq: 2 + i,
          updatedAt: now,
          entity: message(m, i),
        })),
      ],
      updates: [],
      moves: [],
      deletes: [],
    },
    /* base64url of "3" — the cursor the engine commits after this page. */
    cursor: "Mw",
    hasMore: false,
    serverTime: now,
  };
}

/**
 * `GET /mailboxes` — THE SECOND ROUTE THE ENGINE-BEARING WINDOW ASKS FOR AT BOOT.
 *
 * `DesktopMailboxes.tsx` reads it twice over: the sync line at the foot of the rail starts its
 * ladder with "can we see this account's mailboxes at all?", and Settings → Mailboxes lists what
 * this install is connected to. Both doors serve it out of the database on this machine, so a
 * window that asks for it is behaving correctly and a stub that 404s it is simply out of date —
 * which is the sentence the `unmodelled` list exists to say, and it said it: the check went red
 * the moment that surface landed, with `GET /mailboxes` named.
 *
 * The answer is deliberately a HEALTHY, SETTLED mailbox rather than a bare `{ items: [] }`:
 *
 *  · an EMPTY list is a fact of its own — the ladder renders "No mailbox connected, so nothing can
 *    arrive" over it — and that sentence across a window the rest of these checks assert is full
 *    of somebody's mail would be a contradiction the run could not read;
 *  · `lastSyncAt` set and `initialImportCompletedAt` set is what makes the line settle instead of
 *    holding "Syncing your mail" over a mailbox with nothing left to fetch. The distinction is
 *    load-bearing in the component — an ABSENT `initialImportCompletedAt` means "this engine
 *    predates the column", a null means "not known to have finished" — so the field is present.
 *
 * The identity matches the world the rest of the stub serves: {@link MAILBOX_ID}, the account the
 * `engine_status` answer names, and the address the served messages were sent to.
 */
function mailboxList() {
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  return {
    items: [
      {
        id: MAILBOX_ID,
        accountId: "acc_smoke",
        address: "you@ohmail.invalid",
        status: "active",
        errorCode: null,
        disabledReason: null,
        syncBlockedReason: null,
        syncBlockedSince: null,
        lastSyncAt: at(1),
        initialImportCompletedAt: at(90),
        createdAt: at(60 * 24 * 7),
      },
    ],
  };
}

/**
 * `GET /consent` — THE THIRD ROUTE THE ENGINE-BEARING WINDOW ASKS FOR AT BOOT.
 *
 * It arrived with the hosted door's settings wire: `local-consent.ts` sends the shared shell's
 * consent read down the bridge, `consentDoorFor` wires it on the hosted door only, and the engine
 * FORWARDS it to the account rather than answering it out of the local mirror. This stub answers
 * `mode: "cloud"` from `engine_status`, so it is that door the run exercises — the window is
 * behaving correctly and a stub that 404s the route is out of date, which is exactly what the
 * `unmodelled` list said when it named `GET /consent`. Same shape as the two routes above it.
 *
 * ── THE ANSWER IS THE SHELL'S OWN RESTING STATE, DELIBERATELY ──────────────────────────────
 *
 * Every field below is the value the shell already holds when the read has NOT happened, so
 * modelling the route removes the 404 without moving one product decision in the window these
 * checks then assert:
 *
 *  · `autoSuggestAt: null` — off, and it is the one setting that authorises spending;
 *  · `blockRemoteImagesAt` SET, because `blockRemoteImagesAt !== null` is what "blocked" means on
 *    this wire and blocked is the shell's resting value — a stub that sent null would quietly
 *    answer a privacy question in the permissive direction;
 *  · `blockAutoUnsubscribeAt: null`, which is `autoUnsubscribe` ON — again the resting value, and
 *    the flag only decides whether a consequence is DISCLOSED;
 *  · `locale: null` — the account states no preference, so the window keeps its own language.
 *
 * What the read does change is `known`, which is the point: the controls gated on it stop being
 * withheld. None of them is on screen at boot, so no check here depends on that.
 *
 * `dormancyDays` is the product default (60) and `screeningBaselineAt` is the instant the mailbox
 * above finished its first import, which is the same event. The pair is the cutline arithmetic —
 * `cutoff = screeningBaselineAt - dormancyDays` — and it cannot move the served mail: both
 * messages come with a rule for their sender, so they present in that rule's destination whatever
 * the cutline says. The counts describe that same world: one decided sender, nothing undecided.
 */
function consentState() {
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  return {
    seedConfirmedAt: at(60 * 24 * 7),
    screeningResetAt: null,
    dormancyDays: 60,
    screeningBaselineAt: at(90),
    autoSuggestAt: null,
    blockRemoteImagesAt: at(60 * 24 * 7),
    blockAutoUnsubscribeAt: null,
    locale: null,
    counts: { decidedSenders: 1, activeUndecidedSenders: 0, dormantUndecidedSenders: 0 },
  };
}

/**
 * Four platform globals a webview has and jsdom does not, borrowed from this Node process.
 *
 * THIS IS NOT PER-ARTIFACT, and it used to live inside `installShellStub` where it was. The
 * bridge is the reason the list was written — it builds a `Response` out of the frame it was
 * handed and decodes the metadata with a `TextDecoder` — but "which of these a bundle happens to
 * touch" is not a fact the harness gets to assume. It was wrong the first time something else
 * touched one: the fixtures adapter sizes a servable attachment with
 * `new TextEncoder().encode(...)` while it builds the demo world, which runs in the PREVIEW,
 * where the stub is deliberately absent — so the preview died at first render with
 * `ReferenceError: TextEncoder is not defined` and reported twenty failed checks that all said
 * "nothing drew". A real webview has all four in both artifacts; jsdom has none of them; so both
 * artifacts got them, and the lesson outlived the preview: the harness supplies the
 * platform globals a real webview supplies, unconditionally.
 *
 * jsdom's own `Headers` is left alone — the bridge's `toHeaders` builds one and hands it to the
 * borrowed `Response`, which reads it as an iterable, and that pairing is exercised on every
 * request the shell stub answers.
 */
function installPlatformGlobals(window) {
  for (const name of ["Response", "Request", "TextEncoder", "TextDecoder"]) {
    if (typeof window[name] === "undefined" && typeof globalThis[name] !== "undefined") {
      window[name] = globalThis[name];
    }
  }
}

function installShellStub(window) {
  window.__TAURI_INTERNALS__ = {
    /* The runtime hands back a numeric callback id; `native.ts` only passes it
       on to `plugin:event|listen`, which this stub answers with null. */
    transformCallback: () => 1,
    invoke(command, payload) {
      invoked.push({ command, payload });
      if (command === "engine_status") {
        return Promise.resolve({
          state: "serving",
          mode: "cloud",
          address: "you@ohmail.invalid",
          mailboxId: MAILBOX_ID,
          accountId: "acc_smoke",
          credentialState: "ready",
        });
      }
      if (command === "engine_request") {
        const url = String(payload?.url ?? "");
        if (url.startsWith("/sync")) return Promise.resolve(frame(200, "OK", syncPage()));
        /* `GET /health` — THE FIRST ROUTE THE CLOUD-DOOR WINDOW ASKS FOR, BEFORE ANY MAIL.
           The gate keys its signed-in answer to the engine behind the bridge and withholds the
           whole mail app until that engine's own first `/health` lands — so a stub that 404s
           this is not a laxer world, it is a window that never opens: the fast pre-answer loop
           retries forever and every check below starves. This entry was added AFTER the check
           named it red, which is the drift the `unmodelled` list exists to say out loud.
           The answer is the engine's own signed-in resting shape (`cloud-engine.ts`'s handler):
           `signedIn: true` because the rest of this stub serves a mailbox full of somebody's
           mail — a pre-auth or expired answer would render the sign-in surface over a world
           these checks then assert is on screen, a contradiction the run could not read. */
        if (url === "/health" && (payload?.method ?? "GET") === "GET") {
          const answer = frame(200, "OK", {
            ok: true,
            mode: "cloud",
            schemaTier: "mail",
            mailboxId: MAILBOX_ID,
            signedIn: true,
            online: true,
            sessionExpired: false,
          });
          /* HELD until the harness releases it — see `healthHeld`. The hold is what lets the gate
             check tell a window that waited for the verdict from one that mounted optimistically
             while it was pending. */
          return healthHeld.then(() => answer);
        }
        /* Exact, or with a query — and NOT a `startsWith("/mailboxes")`, which would also swallow
           `/mailboxes/:id` and the organizer, takeover and resync routes under it. Those are
           mutations this window has no business making at boot, and a prefix match would answer
           them 200 instead of naming them here. */
        if (url === "/mailboxes" || url.startsWith("/mailboxes?")) {
          return Promise.resolve(frame(200, "OK", mailboxList()));
        }
        /* The away-responder notice reads its state at boot the same way the mailbox
           list is read: one GET, render-only, parsed as `{enabled, audience}`. A
           disabled responder is the honest stub and keeps
           the boot free of 404s. */
        if (url === "/away-responder") {
          return Promise.resolve(
            frame(200, "OK", { enabled: false, audience: "screened_in", body: "" }),
          );
        }
        /* Exact, and GET only. The four writes go to `/consent/settings` and a PATCH there is a
           user action this boot never takes — so a prefix match would answer a mutation 200 and
           hide it, where naming it is the whole job of the list below. */
        if (url === "/consent" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", consentState()));
        }
        /* THE FRESHNESS PROBE — `GET /mirror/freshness`, the Freshness Contract's verdict for
           the engine's own mirror, asked at mount by the shared shell so the "As of <time> ·
           catching up" label is driven by the stamp that actually ages. The honest resting
           answer here is `current` with a now-stamp and no drain in flight: this stub serves a
           settled mailbox, and a `stale` answer would render the catch-up label over the very
           world the checks below assert is on screen — the same contradiction the `/health`
           entry refuses. GET only, exact match. This entry was added AFTER the check named it
           red — the freshness wiring landed without the stub following, which is exactly the
           drift the `unmodelled` list exists to say out loud. */
        if (url === "/mirror/freshness" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(
            frame(200, "OK", { state: "current", asOf: new Date().toISOString(), draining: false }),
          );
        }
        /* HELD RELEASES — `GET /screener/held-releases`, asked at mount by the Screener so the
           "release what your rules already hold" card knows whether it has anything to offer.
           The honest resting answer for this stub's settled mailbox is no groups and no held
           mail, with the REAL ceiling: the client reads `max` rather than carrying a constant,
           and a zero there would say "this door cannot press" about a door that can. GET only —
           the press is a POST and a user action this boot never takes. Added AFTER the check
           named it red, like the two entries above it. */
        if (url === "/screener/held-releases" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { groups: [], total: 0, max: 200 }));
        }
        /* UNDECIDED SENDERS — `GET /screener/unscreened`, asked at mount by the Screener so the
           "screen the Ohbox mail nobody decided about" card knows whether it has anything to
           offer. Same resting answer and the same reason as the entry above: no groups, no mail,
           and the server's REAL ceiling (`OHBOX_UNSCREENED_GROUPS_MAX`, 200). GET only — the
           press is a POST this boot never takes. Added AFTER the check named it red. */
        if (url === "/screener/unscreened" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { groups: [], total: 0, max: 200 }));
        }
        /* AUTO-FILED — `GET /screener/auto-filed`, read once per mount by the Screener's
           impersonation line. This stub's mailbox had nothing filed on its own: an empty page in
           the route's real shape. GET only; Put back is a POST this boot never takes. Added AFTER
           the check named it red. */
        if (url === "/screener/auto-filed" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { items: [], more: false }));
        }
        /* The profile-import PROBE — the "we found your ohmail settings on this mailbox" card
           asks once per mailbox at mount (`useProfileImport`), on both doors, since the desktop
           wired its transport. `state: "none"` is the honest resting answer — this stub's
           mailbox carries no travelling settings document — and it is what keeps the card
           absent, which is the surface's own resting state. GET only, exact shape: the apply
           and decline POSTs are user actions this boot never takes, and the `unmodelled` list
           below is where they would rightly land. This entry was added AFTER the check named it
           red — the wiring landed without the stub following, which is exactly the drift the
           list exists to say out loud. */
        if (url === `/mailboxes/${MAILBOX_ID}/profile-import` && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { state: "none" }));
        }
        /* `GET /messages/bodies?ids=…` — THE BATCH BODY READ, asked for at boot now that recent
           mail hydrates in the BACKGROUND rather than only when a message is opened. Nothing about
           the window changed here; the engine simply started warming the newest run, and this stub
           had never been taught the route, so all four platform jobs went red on this one check
           out of thirty-nine — which is precisely the drift the `unmodelled` list exists to name,
           doing its job.

           Modelled, not prefix-matched: `/messages/:id/…` mutations (`load-remote`, `unsubscribe`)
           live under the same first segment and are user actions this boot never takes, so a
           `startsWith("/messages")` would answer them 200 and hide them. Query only, GET only.

           THE ANSWER IS THE SAME SHAPE THE REAL ROUTE SERVES — `{ items: [...] }`, one row per id
           with `messageId` ON the row, because position is meaningless on this wire: the server
           answers only the ids it owns and omits the rest. Each body is the served snippet PLUS
           {@link HYDRATED_TAIL}: it still contains the snippet, so the stub's world stays
           consistent and the snippet check below reads the same text, but it is no longer a
           sentence `/sync` could have supplied — see the check that this route was asked at all.
           Every privacy-shaped field stays at its resting value: `html: null`, no remote content
           loaded, no unsubscribe header, and no `withheld` key — that key exists only when a
           server says it, and inventing one would make this boot exercise the storage-cap
           surface instead of the ordinary one. */
        if (url.startsWith("/messages/bodies?") && (payload?.method ?? "GET") === "GET") {
          const asked = new Set(
            new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("ids")?.split(",") ?? [],
          );
          return Promise.resolve(frame(200, "OK", {
            /* Only the ids this stub owns, and silently no row for anything else — the real
               route's omission rule, kept so the check cannot pass against a laxer stub. */
            items: SERVED.filter((m) => asked.has(m.id)).map((m) => ({
              messageId: m.id,
              text: `${m.snippet} ${HYDRATED_TAIL}`,
              html: null,
              loadedRemoteContent: false,
              unsubscribe: "no_header",
              unsubscribeUrl: null,
            })),
          }));
        }
        /* `POST /account/manage-link` — WHERE THIS ACCOUNT MANAGES ITS SUBSCRIPTION, asked once at
           mount by `useDesktopManageLink` on the account door. The engine forwards it rather than
           answering from the mirror, which holds nothing about an account's standing.

           404 IS A MODELLED ANSWER HERE, NOT AN OMISSION, and it is the self-hosted server's own:
           whoever operates the service serves that page, and a stub engine with no such operator
           behind it has no page to name. The hook reads a non-ok answer as "nowhere", so the pane
           withholds itself and the nav grows no Subscription entry — which is the resting state of
           the surface these checks then assert. Answering 200 with a URL would instead draw a row
           and a nav entry, moving a product decision inside the asserted DOM; the `/consent` entry
           above states the same rule. POST only and exact: there is no other verb on this route.
           This entry was added AFTER the check named it red, which is the drift the `unmodelled`
           list exists to say out loud. */
        if (url === "/account/manage-link" && payload?.method === "POST") {
          return Promise.resolve(frame(404, "Not Found", {
            error: { code: "not_found", message: "no manage page is served here" },
          }));
        }
        /* `GET /account/access` — WHETHER THIS ACCOUNT'S DOOR OPERATES A METERED PROGRAM, asked
           once at mount by `useDesktopManageOffer` on the account door, which is what decides
           whether the Subscription pane is built at all.

           `metered: false` IS THE MODELLED ANSWER, NOT A CONVENIENCE. It is the product's own
           stated contract: DesktopSubscription.tsx says "a managed door whose program is absent
           answers `metered: false`", and a stub engine has no entitlements program behind it. The
           hook reads 402 as offered, a non-ok as nowhere, and ok as `metered === true` — so this
           answer withholds the pane and grows no nav entry, which is the resting state the rest of
           these checks assert. Answering 402, or 200 with `metered: true`, would draw a pane and a
           nav entry and move a product decision inside the asserted DOM; the manage-link entry
           above withholds for the same reason.

           IT WAS ADDED AFTER THE CHECK NAMED IT RED, exactly like the entry above, and the drift is
           worth naming: the desktop began asking this route in the 0.19.1 range (the subscription
           link is minted on the press now) and the stub was not taught it, so the render gate
           refused with `the stub was asked for no route it does not serve`. That is the
           `unmodelled` list doing its job, and a double that answered differently from the real
           API would have hidden the change instead of reporting it. GET only and exact. */
        /* `GET /cloud/session/wait` — THE WINDOW'S HELD SESSION QUESTION (`session-watch.ts`). The
           engine answers it only when its reading differs from the one named, and holds it while
           the reading is the same; this stub's `/health` names no session, so `state=none` is its
           resting reading and is held for the run, exactly as the engine would hold it. Added after
           the check named it red; the consumer check below keeps it asked. GET only. */
        if (url.startsWith("/cloud/session/wait?") && (payload?.method ?? "GET") === "GET") {
          const named = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("state");
          if (named === "none") return new Promise(() => {});
          return Promise.resolve(frame(200, "OK", { changed: true, session: null }));
        }
        if (url === "/account/screening?needsAction=1" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", {
            on: false, screened: false, aiEnabled: true, excluded: [], recent: [],
          }));
        }
        if (url === "/account/access" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { metered: false }));
        }
        /* `GET /auth/session` — asked once on the account door by `useHostedAccountId`, for Help &
           contact's diagnostics. The real route's shape (`user.accountId`) with a fixture id; added
           after the check named it red. GET only and exact. */
        if (url === "/auth/session" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { scope: "full", user: { accountId: "acct-smoke-fixture" } }));
        }
        /* THE WINDOW'S OUTBOX — `GET /local/window/outbox?scope=…`, read at boot so changes queued
           while Cloud was unreachable are sent at this launch (`window-outbox-store.ts`). A fresh
           profile has none: the door's own empty page, `{ rows: [], next: null }`
           (`apps/sidecar/src/window-outbox.ts`). GET only — a POST is a queued change, which this
           boot never makes. Added AFTER the check named it red. */
        if (url.startsWith("/local/window/outbox?") && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { rows: [], next: null }));
        }
        /* THE SCREENER'S WAITING QUEUE — `GET /screener?limit=…`, read at boot by the engine's store
           queue and by the suggestion hydrate. This world's one sender has a rule to the Inbox, so
           nobody waits: the empty page with its count. GET only. Added after the check named it red. */
        if (url.startsWith("/screener?") && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { items: [], nextCursor: null, total: 0, pendingDecisions: [] }));
        }
        /* History can probe below the oldest row before the timeline confirms coverage.
           The mirror holds every served message. Only this one-row read has an empty page. */
        const queryAt = url.indexOf("?");
        if ((payload?.method ?? "GET") === "GET" && queryAt > 0 && url.slice(0, queryAt) === "/messages") {
          const query = new URLSearchParams(url.slice(queryAt + 1));
          if (
            query.size === 4 && query.get("view") === "all" && query.get("limit") === "1" &&
            query.get("beforeId") === "00000000-0000-0000-0000-000000000000" &&
            Number.isFinite(Date.parse(query.get("beforeDate")))
          ) {
            return Promise.resolve(frame(200, "OK", { items: [], nextCursor: null }));
          }
        }
        /* THE STORE'S TIMELINE — `GET /messages/timeline?zone=…`, read at boot to learn what the store
           holds beyond the window. The served mail, counted per month in the asked zone, newest first:
           the mirror holds all of it, so no older mail is offered. Added after the check named it red. */
        if ((url === "/messages/timeline" || url.startsWith("/messages/timeline?")) && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", servedTimeline(url)));
        }
        /* WHAT WAITS ON THE ORGANIZER — `GET /organizer-requests`, read at boot by the engine's
           waiting list (the Rules page and its strip). This world's install organizes its own
           mailbox and sent nothing, so nothing waits: the route's own empty answer. GET only.
           Added after the check named it red. */
        if (url === "/organizer-requests" && (payload?.method ?? "GET") === "GET") {
          return Promise.resolve(frame(200, "OK", { items: [] }));
        }
        /* RECORDED, not silently 404'd into a console error the checks would then
           report as a product defect. A surface that starts calling a second route
           at boot has to be modelled here; until it is, this says so by name. */
        unmodelled.push(`${payload?.method ?? "GET"} ${url}`);
        return Promise.resolve(
          frame(404, "Not Found", {
            error: { code: "not_found", message: `the smoke stub serves no ${url}` },
          }),
        );
      }
      /* `plugin:event|listen`, `set_badge`, `notify` — the shell answers each with
         nothing, and so does this. */
      return Promise.resolve(null);
    },
  };
}

const html = fs.readFileSync(path.join(DIST, "index.html"), "utf8");
const documentUrl = pathToFileURL(path.join(DIST, "index.html")).href;

function localModule(specifier, parent) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    throw new Error("a module must import a relative path");
  }
  const url = new URL(specifier, parent);
  if (url.protocol !== "file:" || !fileURLToPath(url).startsWith(DIST + path.sep)) {
    throw new Error("a module must stay inside the window bundle");
  }
  return url.href;
}

const entries = [...html.matchAll(/<script\b([^>]*)>/g)].flatMap(([, attributes]) => {
  if (!/\btype="module"/.test(attributes)) return [];
  const src = attributes.match(/\bsrc="([^"]+)"/)?.[1];
  if (!src) throw new Error("the window module needs a local source");
  return [localModule(src, documentUrl)];
});
check("index.html names a module to run", entries.length > 0);

const moduleSources = new Map(
  fs.readdirSync(path.join(DIST, "assets"))
    .filter((name) => name.endsWith(".js"))
    .map((name) => {
      const file = path.join(DIST, "assets", name);
      return [pathToFileURL(file).href, fs.readFileSync(file, "utf8")];
    }),
);

const dependencies = new Map();
const DYNAMIC_IMPORT = /\bimport\s*\(/g;
const LOCAL_CHUNK = /^import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/;
const OWN_PDFJS = /^import\(\s*new URL\(\s*"pdf\.min\.mjs"\s*,\s*document\.baseURI\s*\)\.href\s*\)/;

let pdfImports = 0;
for (const [url, code] of moduleSources) {
  const name = path.basename(fileURLToPath(url));
  try {
    const module = new vm.SourceTextModule(code);
    const imports = module.dependencySpecifiers.map((specifier) => localModule(specifier, url));
    dependencies.set(url, imports);
    check(`${name} has local static imports`, imports.every((dep) => moduleSources.has(dep)));
    const calls = [...code.matchAll(DYNAMIC_IMPORT)];
    pdfImports += calls.filter(({ index }) => OWN_PDFJS.test(code.slice(index))).length;
    const valid = calls.every(({ index }) => {
      const expression = code.slice(index);
      const specifier = expression.match(LOCAL_CHUNK)?.[1];
      if (specifier) return moduleSources.has(localModule(specifier, url));
      return OWN_PDFJS.test(expression) && fs.existsSync(path.join(DIST, "pdf.min.mjs"));
    });
    check(`${name} has local dynamic imports`, valid);
  } catch (error) {
    check(`${name} parses as a local module`, false, String(error));
  }
}

check("at most one call site imports the bundled PDF module", pdfImports <= 1, String(pdfImports));

const startup = new Set();
function addStartup(url) {
  if (startup.has(url)) return;
  startup.add(url);
  for (const dep of dependencies.get(url) ?? []) addStartup(dep);
}
entries.forEach(addStartup);
check("each entry is present in the bundle", entries.every((url) => moduleSources.has(url)));
check(
  "the desktop sign-in gate is available without a dynamic import",
  [...startup].some((url) => moduleSources.get(url)?.includes('"join-note"')),
);
/* Settings asks for a row's way to the web at every start; an import beside it once brought the whole page along. */
check(
  "the mailboxes page and its connect form are outside the startup module graph",
  [...moduleSources].some(([url, code]) => !startup.has(url) && code.includes("mbx-manual-ports")) &&
    [...startup].every((url) => !moduleSources.get(url)?.includes("mbx-manual-ports")),
);
check(
  "the rich editor is outside the startup module graph",
  [...moduleSources].some(([url, code]) => !startup.has(url) && code.includes("ProseMirror")) &&
    [...startup].every((url) => !moduleSources.get(url)?.includes("ProseMirror")),
);

async function runModules(dom) {
  const modules = new Map();
  const imports = new Map();
  const context = dom.getInternalVMContext();
  let linked = Promise.resolve();
  const linker = (specifier, parent) => sourceModule(localModule(specifier, parent.identifier));

  function sourceModule(url) {
    if (modules.has(url)) return modules.get(url);
    const source = moduleSources.get(url);
    if (source === undefined) throw new Error("module missing from the window bundle");
    requested.push(url);
    const module = new vm.SourceTextModule(source, {
      context,
      identifier: url,
      initializeImportMeta: (meta) => { meta.url = url; },
      importModuleDynamically: (specifier, parent) => runModule(localModule(specifier, parent.identifier)),
    });
    modules.set(url, module);
    return module;
  }

  function runModule(url) {
    if (imports.has(url)) return imports.get(url);
    const module = sourceModule(url);
    const ready = linked.then(() => module.status === "unlinked" ? module.link(linker) : undefined);
    linked = ready.catch(() => {});
    const evaluated = ready.then(async () => {
      await module.evaluate();
      return module;
    });
    imports.set(url, evaluated);
    return evaluated;
  }

  // The HTML owns the paint stamp and the stylesheet, as in the window.
  if (dom.window.document.readyState !== "complete") {
    await new Promise((resolve) => dom.window.addEventListener("load", resolve, { once: true }));
  }
  await Promise.all(entries.map(runModule));
}

const consoleErrors = [];
const consoleWarnings = [];
const uncaught = [];
/** Anything the page managed to send before the guard sealed the API. */
const leaked = [];

const makeWindow = () => new JSDOM(html, {
  url: documentUrl,
  runScripts: "dangerously",
  resources: new DistOnlyLoader(),
  pretendToBeVisual: true,
  beforeParse(window) {
    // This fixture checks the full desktop rail.
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    /* The three observer APIs jsdom lacks and the design system uses. Stubbed,
       not faked: the seen-on-scroll waterline simply never fires here. */
    window.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    if (!window.matchMedia) {
      window.matchMedia = (query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      });
    }
    window.Element.prototype.scrollIntoView = function () {};
    window.HTMLElement.prototype.scrollTo = function () {};
    if (!window.crypto?.randomUUID) {
      Object.defineProperty(window, "crypto", {
        value: { ...(window.crypto ?? {}), randomUUID: () => globalThis.crypto.randomUUID() },
        configurable: true,
      });
    }
    /* jsdom ships no fetch, EventSource or sendBeacon, and the offline guard
       only replaces what a host actually has — so without this the guard checks
       below would pass vacuously. Install a *working* set first: a real webview
       has all of them, and now a call that slips through is recorded here
       instead of disappearing into a ReferenceError. */
    for (const name of ["fetch", "EventSource"]) {
      window[name] = function () {
        leaked.push(`${name}(${[...arguments].map(String).join(", ")})`);
        return { then() {}, catch() {}, finally() {} };
      };
    }
    window.navigator.sendBeacon = function () {
      leaked.push("navigator.sendBeacon");
      return true;
    };
    for (const name of ["XMLHttpRequest", "WebSocket"]) {
      const real = window[name];
      window[name] = function (...a) {
        leaked.push(`new ${name}(${a.map(String).join(", ")})`);
        return new real(...a);
      };
    }

    /* Both artifacts run in a webview, so both get the webview's platform globals. See the
       docblock: putting these behind the branch below made a jsdom gap look like a product that
       could not draw. */
    installPlatformGlobals(window);

    /* The stand-in for the Rust side. Without it the bundle would find no shell and honestly
       draw the door chooser (`doors.ts` routes no-shell to not-connected); WITH it, the run
       proves the whole path this artifact ships for — status, bridge, mail on screen. */
    installShellStub(window);

    window.addEventListener("error", (e) => uncaught.push(String(e.error ?? e.message)));
    window.addEventListener("unhandledrejection", (e) => uncaught.push(String(e.reason)));
    const err = window.console.error.bind(window.console);
    window.console.error = (...a) => {
      consoleErrors.push(a.map(String).join(" "));
      err(...a);
    };
    const warn = window.console.warn.bind(window.console);
    window.console.warn = (...a) => {
      consoleWarnings.push(a.map(String).join(" "));
      warn(...a);
    };
  },
});

function bootWindow() {
  const dom = makeWindow();
  void runModules(dom).catch((error) => uncaught.push(String(error)));
  return dom;
}

/* ── THE TWO RUNS, AND WHY TWO ─────────────────────────────────────────────
   The gate check needs a NEGATIVE observation (no mail while the /health verdict is pending) and a
   POSITIVE one (mail on screen once the verdict lands), and one DOM cannot host both honestly: the
   release moment splits its timeline, and work an optimistic mount started before the release
   inherits the post-release render budget as a place to land unnoticed. Two runs cover every band:
   a mount that would ask for mail within the render budget is caught in RUN A, whose verdict is
   never released; one that would ask later than the render budget cannot draw mail inside RUN B's
   render wait either, and fails its render checks. There is no delay that slips both.

   RUN A — the pending-verdict window. Boot the bundle, wait for the gate's own first /health ask
   (a gate that never asks is the first red), then observe for the full render budget with the
   verdict still pending, and count the mail asks. Counted BEFORE anything is released; the DOM is
   then closed, and every recorder it shared is reset for run B. Timer turns throughout, not a wall
   clock, so a loaded runner stretches them along with everything else. */
const RENDER_TURNS = 80;
const isHealthAsk = (i) => i.command === "engine_request" && String(i.payload?.url ?? "") === "/health";
const isMailAsk = (i) => i.command === "engine_request" && String(i.payload?.url ?? "").startsWith("/sync");
const pendingRun = bootWindow();
for (let i = 0; i < RENDER_TURNS && !invoked.some(isHealthAsk); i++) await new Promise((r) => setTimeout(r, 25));
const askedHealth = invoked.some(isHealthAsk);
for (let i = 0; i < RENDER_TURNS; i++) await new Promise((r) => setTimeout(r, 25));
const mailWhilePending = invoked.filter(isMailAsk).length;
/* RUN A'S OWN EVIDENCE, snapshotted BEFORE the close so the teardown's noise is not in it — and
   before the reset below erases it unread. A defect specific to the pending state — the
   connecting surface throwing, a guarded API leaking, a route the stub has never seen — happens
   only while the verdict is held, and run B (released at once) may never reproduce it. Asserted
   beside the gate check in section 5. */
const pendingFaults = [...uncaught, ...consoleErrors];
const pendingLeaks = [...leaked];
const pendingUnmodelled = [...unmodelled];
pendingRun.window.close();
/* Run A's traffic and teardown noise must not reach run B's checks: its /health asks are still
   pending by design, and closing a window can log. Reset every shared recorder. */
for (const list of [invoked, unmodelled, leaked, uncaught, consoleErrors]) list.length = 0;
armHealthGate();

/* RUN B — the served window. The verdict is released the moment the gate asks, its position in the
   log recorded, and the render checks below hold the bundle to the same budget run A observed for.
   The engine boots in an effect and drains its first page asynchronously — a status call, the
   client engine's hydrate, then a full drain over the bridge — so the wait is timer turns, not a
   guess. */
const dom = bootWindow();
const { window } = dom;
for (let i = 0; i < RENDER_TURNS && !invoked.some(isHealthAsk); i++) await new Promise((r) => setTimeout(r, 25));
releaseHealth();

for (let i = 0; i < RENDER_TURNS; i++) await new Promise((r) => setTimeout(r, 25));

const doc = window.document;
const root = doc.getElementById("root");
const text = doc.body.textContent ?? "";
/* The list a person reads: named lists of the place (the Ohbox's groups), each open button named by its letter. */
const lists = [...doc.querySelectorAll('[role="list"][aria-label]')];
const options = lists.flatMap((l) => [...l.querySelectorAll('.oh-row-open[role="button"][aria-label]')]);
const rows = options.length;

/* ── 1 · it executed cleanly ───────────────────────────────────────────── */
/* THESE TWO ARE THE ONES THAT CATCH A BROKEN ENGINE BUILD. A copy of the client
   whose HTTP adapter throws on construction fails both, because the constructor
   runs inside a React render: the exception escapes to `window.onerror` and
   React logs it. That is the released blank-window build, caught here. */
check("no uncaught exceptions", uncaught.length === 0, uncaught.slice(0, 3).join(" | "));
check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

/* ── 2 · it drew ───────────────────────────────────────────────────────── */
check("#root exists", root != null);
check("#root is not empty", (root?.children.length ?? 0) > 0);
/* The Places landmark identifies the rail in the installed frame. Its foot offers Pull new mail
   for the connected mailbox, and its head offers Write. */
const rail = doc.querySelector('nav[aria-label="Places"]');
check("the rail rendered", rail != null);
check("the rail's foot rendered", rail?.querySelector(':is(.oh-railfoot, .fr-railfoot) button[aria-label="Sync activity"]') != null);
check("the rail's Write rendered", rail?.querySelector(".oh-rail-write button") != null);
check("a list pane rendered", lists.length > 0, `${lists.length} named lists`);
/* The floor follows the dataset — whatever the stub served — and is still far
   above "an empty shell rendered its chrome". */
check("body text is substantial", text.length > 400, `${text.length} chars`);

for (const label of ["Ohbox", "Screener", "News", "Receipts", "Search", "Settings"]) {
  check(`rail names "${label}"`, text.includes(label));
}

check('rail names "Later"', rail?.querySelector('[data-rail-id="later"] .oh-railentry-name')?.textContent?.trim() === "Later");

/* ── 3 · nothing collapsed: every message renders in full ──────────────── */
/* Ordered before the per-artifact sections so the shared checks read together;
   the placement in the output is what changed, not the assertion. */
const collapsed = text.match(/\b\d+\s+(more|others?|collapsed|hidden)\b/i);
check("no collapsed-mail placeholder", collapsed == null, collapsed?.[0] ?? "");

/* ── 4 · it is offline ─────────────────────────────────────────────────── */
/* INHERITED FROM THE RETIRED PREVIEW AND NOW RUN ON THE ARTIFACT THAT SHIPS —
   which is strictly the stronger audit: `installOfflineGuard()` is this bundle's
   own entry line, the page's whole reach is the shell's command channel
   (`invoke`, not `fetch`), and every network-capable API must refuse. Not
   weakened, not widened, and deliberately not made conditional inside each
   check: an offline assertion with an escape hatch in it is an assertion nobody
   trusts. */
{
  const foreign = requested.filter((u) => !u.startsWith("file://"));
  check("no non-file request was made", foreign.length === 0, foreign.slice(0, 3).join(" | "));
  const outside = requested
    .filter((u) => u.startsWith("file://"))
    .filter((u) => !fileURLToPath(u).startsWith(DIST + path.sep));
  check("no request left dist/", outside.length === 0, outside.slice(0, 3).join(" | "));

  check("nothing was sent before the guard ran", leaked.length === 0, leaked.slice(0, 3).join(" | "));

  const refuses = (expr) => {
    try {
      window.eval(expr);
      return false;
    } catch (e) {
      return /offline by construction/.test(String(e?.message ?? e));
    }
  };
  check("the offline guard makes fetch() throw", refuses("fetch('https://example.invalid')"));
  check("the offline guard makes navigator.sendBeacon() throw", refuses("navigator.sendBeacon('/x')"));
  for (const api of ["XMLHttpRequest", "WebSocket", "EventSource"]) {
    check(`the offline guard makes ${api} throw`, refuses(`new ${api}('wss://example.invalid')`));
  }

  /* THE ONE ADDRESS HANDED ON, AND THE POLICY THAT ADMITS IT, for the platform this job built on:
     its spelling of the app's command scheme reaches the page's own fetch (the recorder above, which
     the guard captured), the other spelling is refused, and dist/index.html carries that platform
     overlay's policy, whose connect-src names that spelling alone. */
  const SCHEME = { prefix: "ipc://localhost/", source: "ipc:", conf: null };
  const WINDOWS = { prefix: "http://ipc.localhost/", source: "http://ipc.localhost", conf: "tauri.windows.conf.json" };
  const channel = {
    linux: { ...SCHEME, conf: "tauri.linux.conf.json" },
    darwin: { ...SCHEME, conf: "tauri.macos.conf.json" },
    win32: WINDOWS,
  }[process.platform];
  const otherPrefix = channel === WINDOWS ? SCHEME.prefix : WINDOWS.prefix;
  if (channel) {
    const before = leaked.length;
    window.eval(`fetch(${JSON.stringify(`${channel.prefix}engine_status`)}, { method: "POST" })`);
    const handed = leaked.slice(before);
    check("the guard hands this platform's command channel to the page's own fetch",
      handed.length === 1 && handed[0].startsWith(`fetch(${channel.prefix}engine_status`), handed.join(" | "));
    leaked.length = before;
  }
  check("the guard refuses the other platform's spelling of it", refuses(`fetch(${JSON.stringify(`${otherPrefix}engine_status`)})`));

  const conf = channel?.conf ?? "tauri.conf.json";
  const header = JSON.parse(fs.readFileSync(path.join(APP, "src-tauri", conf), "utf8")).app.security.csp;
  const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/g)].map((m) => m[1]);
  const policy = metas[0] ?? "";
  check("dist/index.html carries one CSP meta", metas.length === 1, `${metas.length}`);
  check(`dist/index.html carries ${conf}'s policy`,
    policy === header.split("; ").filter((d) => !d.startsWith("frame-ancestors ")).join("; "), policy);
  const connect = policy.split("; ").find((d) => d.startsWith("connect-src ")) ?? "absent";
  check("its connect-src names this platform's command scheme alone",
    connect === `connect-src ${channel?.source ?? "'none'"}`, connect);

  /* Every raw answer crossed as bytes. The stub answers as the in-process scheme does, so the
     bridge's JSON-array branch — counted and warned once — must never have run. */
  const fallback = consoleWarnings.filter((w) => /crossed the command channel as a JSON array/.test(w));
  check("no raw answer took the JSON fallback", fallback.length === 0, fallback[0] ?? "");
}

/* ══ 5 · it reached the engine, and drew what it was served ══════════════ */
{
  const commands = invoked.map((i) => i.command);
  const asked = invoked.filter((i) => i.command === "engine_request");

  /* The window asked the shell what the engine is doing. Everything downstream —
     the door routing, the mail mount, the client engine — hangs off this answer,
     so a bundle that never asks has nothing to draw a mailbox from. */
  check("the window asked the shell about the engine", commands.includes("engine_status"));

  /* THE CHECK THE BLANK-WINDOW BUILD COULD NOT HAVE PASSED. A request over
     `engine_request` means a real `HttpAdapter` was constructed and used: the
     stub that shipped in its place throws in its constructor, so nothing ever
     reaches the bridge. */
  check(
    "the client engine reached the bridge",
    asked.some((i) => String(i.payload?.url ?? "").startsWith("/sync")),
    commands.join(", "),
  );

  /* THE MODEL ABOVE IS ASSERTED TO HAVE A CONSUMER, not merely to exist. A stub route nobody
     asks for is a 404 that stopped being reported, and the difference between the two is
     invisible in `unmodelled` — an empty list means both "everything was modelled" and "nothing
     was asked". So the mailbox read is named: it is what the rail's sync line and Settings →
     Mailboxes both start from, and a bundle that stopped making it would draw a window that can
     no longer say which mailbox it is opening. */
  check(
    "the window asked the engine which mailboxes this install opens",
    asked.some((i) => String(i.payload?.url ?? "") === "/mailboxes"),
    asked.map((i) => i.payload?.url).join(", "),
  );

  /* THE SAME RULE FOR THE BATCH BODY READ, and it needs saying separately because this route
     was ADDED to the stub in response to `unmodelled` naming it. An added route is exactly the
     kind that quietly stops being asked: `unmodelled` cannot tell "the bundle no longer warms
     recent mail" from "everything was modelled", and the eager-hydration path would then be
     broken with thirty-nine green checks above it. Named, so the two are different sentences. */
  check(
    "the window warmed recent mail through the batch body read",
    asked.some((i) => String(i.payload?.url ?? "").startsWith("/messages/bodies?")),
    asked.map((i) => i.payload?.url).join(", "),
  );

  /* AND FOR THE FRESHNESS PROBE, the same rule again: its stub route was added after
     `unmodelled` named it red, and an added route is exactly the kind that quietly stops being
     asked. The probe is the desktop's honest "as of" — the WINDOW engine drains the sidecar's
     local feed and is always current relative to it, so a bundle that stopped asking
     `/mirror/freshness` would fall back to its own locally-current stamp and hide a stale
     hosted mirror behind a window with no catch-up label. `unmodelled` cannot tell that
     regression from "everything was modelled"; a resting `current` verdict draws nothing
     distinguishable to assert on. Named, so losing the consumer is a red with this sentence. */
  check(
    "the window asked the engine's own mirror how fresh it is",
    asked.some((i) => String(i.payload?.url ?? "") === "/mirror/freshness"),
    asked.map((i) => i.payload?.url).join(", "),
  );

  /* AND FOR THE HELD SESSION QUESTION: a window that stopped keeping it open would learn of a
     refused session only on its minute's `/health` probe — the defect the question exists to end —
     and every check above would stay green. Named, so losing the consumer is a red. */
  check(
    "the window keeps the engine's held session question open",
    asked.some((i) => String(i.payload?.url ?? "").startsWith("/cloud/session/wait?")),
    asked.map((i) => i.payload?.url).join(", "),
  );

  /* AND FOR THE CLOUD DOOR'S GATE, which is the sharper case of the same rule. `GET /health` is the
     route the window asks BEFORE any mail: the gate keys its signed-in answer to the engine behind
     the bridge and withholds the mail app until that engine's own first `/health` lands. Its stub
     route was added after this check named the 404 red — so a gate that is removed or bypassed
     mounts the app at once, asks nothing, and leaves every render check above green over a window
     that no longer re-earns its auth answer per engine. `unmodelled` cannot see an unused route.
     Named, and ORDERED AGAINST THE ANSWER, not the ask: run A held the verdict for the whole
     render budget and counted the mail asks made while it was pending (see the two-run block for
     why one DOM cannot make this observation honestly); run B released it at the gate's first ask
     and recorded where in the log that landed. The count must be zero and run B's first `/sync`
     must sit at or after its release. Ordering the asks alone would not do — a gate that mounts
     optimistically while the verdict is pending still asks `/health` first (a request is recorded
     before its promise settles), and a bypassed gate still probes `/health` once a minute from
     inside the mounted app. Watched red by releasing run A's verdict at boot — the mail the mount
     then asks for lands squarely in the pending count. */
  /* `invoked` indices, not `asked` ones: `healthReleasedAt` is a position in the FULL log. */
  const firstSyncAt = invoked.findIndex(isMailAsk);
  check(
    "the window asked for no mail while the engine's /health verdict was pending",
    askedHealth && mailWhilePending === 0 && firstSyncAt !== -1 && firstSyncAt >= healthReleasedAt,
    `asked /health: ${askedHealth}; mail asks while pending: ${mailWhilePending}; `
      + `released at #${healthReleasedAt}, first /sync at #${firstSyncAt}: `
      + asked.map((i) => i.payload?.url).join(", "),
  );

  /* AND THE PENDING STATE RAN CLEAN — run A's own recorders, snapshotted before its close. The
     connecting surface is a real surface: an exception, a console error, a guarded-API leak or an
     unmodelled route that happens only while the verdict is held would otherwise be erased by the
     reset between the runs and never reproduced by run B, which releases at once. */
  check(
    "the pending-verdict window ran clean",
    pendingFaults.length === 0 && pendingLeaks.length === 0 && pendingUnmodelled.length === 0,
    [...pendingFaults, ...pendingLeaks, ...pendingUnmodelled].slice(0, 3).join(" | "),
  );

  /* A route the stub does not model would be answered 404 and would surface as a
     product failure in section 1. Named here instead, so "the stub is out of
     date" and "the bundle is broken" are different sentences. */
  check("the stub was asked for no route it does not serve", unmodelled.length === 0,
        unmodelled.slice(0, 3).join(" | "));

  /* THE APOLOGY CARD IS A FAILING RUN'S BEST WITNESS, so it is asserted rather
     than left to be inferred from a thin body and a missing rail.

     The bundle draws it whenever the boot check or the error boundary catches
     something, and its text IS that something — for the released build whose
     sync client was a throwing stub, the stub's own refusal. Reporting the
     sentence here is the difference between a list of checks that failed and a
     list of checks that failed BECAUSE there is no sync client in this build. */
  const notice = doc.querySelector(".gate-card");
  check(
    "the window drew mail rather than an apology",
    notice == null,
    notice?.textContent?.replace(/\s+/g, " ").trim().slice(0, 200) ?? "",
  );

  /* It drew the served mailbox, not merely the chrome around one. */
  check("message rows rendered", rows >= SERVED.length, `${rows} rows`);
  for (const m of SERVED) {
    check("each served letter names a row of the list",
      options.some((o) => (o.getAttribute("aria-label") ?? "").includes(m.subject)), m.subject);
  }
  check(`the served sender "${SENDER.name}" is on screen`, text.includes(SENDER.name));
  for (const m of SERVED) {
    check("the served subject is on screen", text.includes(m.subject), m.subject);
  }
  check("a served snippet is on screen", text.includes(SERVED[0].snippet.slice(0, 40)));

  /* AND IT IS NOT PRETENDING TO BE THE DEMO. `demo` is structurally false in
     this artifact — the ribbon and the frozen clock belong to the landing
     page's demo, and both would be lies about somebody's own mail. The fixtures
     adapter behind them is aliased to a refusing stub in this bundle
     (`src/no-fixtures-adapter.ts`), so a ribbon here means that alias came off. */
  check(
    "no demo ribbon over a served mailbox",
    !/invented mail/i.test(text) && !/nothing leaves this tab/i.test(text),
  );
}

/* ── verdict ───────────────────────────────────────────────────────────── */
window.close();

if (failures.length) {
  process.stderr.write(`\nSMOKE FAILED (${failures.length}/${checks}, --expect ${EXPECT})\n`);
  for (const f of failures) process.stderr.write(`  ✗ ${f}\n`);
  process.exit(1);
}
process.stdout.write(
  `SMOKE OK (${checks} checks, engine) — ${rows} rows, ${text.length} chars, ` +
    `${invoked.length} shell command(s) over the bridge, ` +
    `${requested.length} local file request(s), 0 network\n`,
);
