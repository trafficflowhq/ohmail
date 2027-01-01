/**
 * ohmail Desktop — the entry point of the embedded UI. There is no desktop fork of the
 * interface: this window renders the same `AppShell` app.ohmail.app renders, every view from
 * `apps/webapp/app/{shell,views}` and `@ohmail/ui`. Different here is only what a window needs
 * and a browser tab does not: providers wired by hand instead of by Next, the offline guard,
 * and `DesktopGate` around the shell — the door chooser, an honest notice, or the mail client
 * against the engine on this machine. Deliberately NO other mount: two states — not connected
 * and connected — with no sample mailbox and no demo (the one demo lives on ohmail.app's
 * landing page). Loaded outside the app there is no shell to ask; the gate shows not-connected.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { ThemeProvider } from "@ohmail/ui";
import { FrameReports, secondaryWindowAt } from "@ohmail/app/frame";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import { handOffComposer } from "@ohmail/app-logic/writing/compose";
import { leaveSaved } from "./update.js";
import { localStorageDoor } from "@ohmail/client-engine/durable";

import { enableDesktopAttachments } from "../../webapp/app/shell/open-attachment";
import { enableDesktopDroppedFiles, installFileDropGuard } from "@ohmail/app-logic/write/dropped-files";
import { enableExternalLinks, interceptLinkClicks } from "@ohmail/app-logic/session/open-external";
import { setRenderedLinksBatchSink, watchDocumentLinks } from "@ohmail/letter-body/links";
import { stampColumns } from "@ohmail/app-logic/lists/column-store";
import { armDesktopTextSize } from "./text-size-windows.js";
import { setUiVitalsInterval, setUiVitalsSink } from "@ohmail/app-logic/session/ui-vitals";
import { DesktopLocale } from "./DesktopLocale.js";
import { RendererReloaded, takeReloadedMark } from "./renderer-reloaded.js";
import { UpdateClosing } from "./update-closing.js";
import "../../webapp/app/app.css";
// After app.css for the webapp door's reason: the Zero layout ladder (data-layout="zero",
// stamped by this file's boot block below) re-arranges the same shell in this window too.
import "../../webapp/app/zero-layout.css";

import { bridgeAvailable, bridgeFetch, connectLocalEngine, engineStatus } from "./bridge-fetch.js";
import { startNetworkReturnRelay } from "./network-return.js";
import { startWindowAttentionRelay } from "./window-attention.js";
import { omarchyFollowSource, omarchySchemeSource, startOmarchyFeed } from "./omarchy.js";
import { BUILD_PLATFORM } from "./platform.js";
import { configureSchemeTransitions } from "./scheme-platform.js";
import { startLeaveSave, startUpdateCadence } from "./update-cadence.js";
import { shareHeldFiles } from "./held-files.js";
import { DOOR_COPY } from "./door-copy.js";
import { desktopRootErrors, GateBoundary } from "./GateBoundary.js";
import { GateNotice } from "./GateNotice.js";
import { DesktopBootStatus, DesktopGate } from "./DesktopGate.js";
import { installOfflineGuard } from "./offline-guard.js";
import { openLetterMenu, shutEnginePageMenu } from "./engine-menu.js";
import { LinkMenu } from "./LinkMenu.js";
import { claimCalendarFile, onCalendarFile, onLetterMenu, reportRenderedLinksToShell, reportUiVitals, reportWindowReady, watchWindowCanvas } from "./native.js";
import { acceptCalendarDrag, isCalendarType } from "./calendar-drag.js";

const secondary = secondaryWindowAt(new URL(window.location.href));

function offerCalendarFile(text: string): void {
  (globalThis as { __ohmailCalendarFile?: string }).__ohmailCalendarFile = text;
  window.dispatchEvent(new CustomEvent("ohmail:calendar-file", { detail: text }));
}

if (!secondary) {
  void onCalendarFile((text) => {
    offerCalendarFile(text);
    void claimCalendarFile().catch(() => undefined);
  });
  void claimCalendarFile().then((text) => { if (text !== null) offerCalendarFile(text); });
}

if (!secondary) window.addEventListener("drop", (event) => {
  const files = Array.from(event.dataTransfer?.files ?? []).filter(
    (file) => /\.(ics|ical)$/i.test(file.name) || isCalendarType(file.type),
  );
  // A file the hover accepted but this filter refuses is not offered; cancel anyway so the
  // window does not navigate on the drop.
  if (files.length === 0) return acceptCalendarDrag(event);
  event.preventDefault();
  for (const file of files) {
    if (file.size > 512 * 1024) {
      offerCalendarFile("x".repeat(512 * 1024 + 1));
      continue;
    }
    void file.text().then(offerCalendarFile, () => offerCalendarFile(""));
  }
});

if (!secondary) window.addEventListener("dragover", acceptCalendarDrag);

installOfflineGuard();
/* A right-click no ohmail menu answered opens nothing (no Reload in a mail app); a link or a picture gets
   ohmail's own menu (`engine-menu.ts`, `LinkMenu.tsx`). Inside a letter's frame, which runs no script, the shell
   shuts the engine's menu and asks for the page's (`letter_menu.rs`). */
shutEnginePageMenu();
void onLetterMenu((at) => openLetterMenu(document, at)).catch(() => undefined);

/* THE WINDOW'S CANVAS, TO THE SHELL. The head's stamps have run and every stylesheet has loaded
   (a module script waits for both), so this is the colour the first frame is composed on: a first
   launch's hidden window is painted it and shown, and every launch keeps it for the next. The
   watch reports it again whenever the theme, scheme or face moves it. */
if (!secondary) {
  reportWindowReady();
  watchWindowCanvas();
}

/* ── THE WINDOW'S OWN VITALS GO INTO `engine.log` ────────────────────────────────────────────
   The shared shell times itself on every door and reports every five minutes; in a browser tab
   the report goes to `console.debug` and no further. This window has somewhere better: the log
   the engine and the shell already write, where a slow install's evidence is all in one file.
   Armed HERE, before the first render, so the very first report has somewhere to go — and
   outside the app `reportUiVitals` finds no shell and does nothing. The shell ANSWERS with the
   cadence it wants, which is how a measurement run shorter than five minutes gets a report at
   all; with no knob set it answers the same five minutes and nothing re-arms. */
setUiVitalsSink((report) => {
  void reportUiVitals(report).then(setUiVitalsInterval);
});

// The gate uses the same status answer that verifies the native bridge and real sync adapter.
const initialStatus = bridgeAvailable() ? connectLocalEngine() : undefined;

/** Word the boot failure inside the locale provider. */
function BootFailure() {
  return (
    <GateNotice
      reason={DOOR_COPY.gateReload}
      actionLabel={DOOR_COPY.reload}
      onAction={() => location.reload()}
    />
  );
}

/* ── LINKS GO TO THE USER'S OWN BROWSER, AND THIS IS WHERE THAT IS SWITCHED ON ──────────────
   In a tab, `target="_blank"` opens a tab. In this window there is no tab: a `_blank` click is
   a new-window REQUEST, and a webview whose host registered no handler for one answers it with
   no window — silently, correctly, and with no error anywhere. Every link in the app did
   nothing, in a mail body and out of it. `open-external.ts` carries the mechanism — the click
   becomes the webview's own new-window request, which the shell opens only on the person's own
   click — and this is the one call that arms it, on this document. A message frame's links
   reach the shell as the new-window request itself (`popup_route` in `engine.rs`). */
/* AND AN ATTACHMENT SAVES THROUGH THE SHELL, SWITCHED ON HERE FOR THE SAME REASONS. In a tab, a
   hidden `<a download>` saves the file. In this window the webview asks its host to perform the
   download and, finding no handler registered, cancels it — so every attachment press did
   nothing, silently, exactly as every link did. `open-attachment.ts` carries the mechanism: a
   Download saves by id into the person's Downloads folder, and the in-app preview has the shell
   stage a picture or a text, while a PDF is drawn by pdf.js (`window-pdfjs.ts`). Outside the app
   both arms find no shell and refuse per their own contracts. */
enableExternalLinks();
interceptLinkClicks(document, { trustSameOrigin: true });
/* …AND THE LINKS ON SCREEN GO TO THE SHELL AS THEY ARE DRAWN. The shell's new-window door opens
   only a link a renderer reported, or one of the shell's own (`rendered-links.ts`). Armed here,
   before the first render, so a message's links are on the shell's list before anybody can
   press one; in batches, one bridge call per frame's worth of reports. */
setRenderedLinksBatchSink(reportRenderedLinksToShell);
watchDocumentLinks(document);
enableDesktopAttachments();
/* …AND A FILE MANAGER'S DROP. WebKitGTK withholds its files from the page and the shell holds them
   for the compose they landed on (`dropped-files.ts`); anywhere else the guard keeps WebKit from
   inserting the path. */
enableDesktopDroppedFiles();
installFileDropGuard(window);

/* THE OMARCHY THEME FEED, armed here for the same reason the two arms above are: it is a
   capability of the WINDOW, not of any one view. On an Omarchy desktop the shell answers the
   active theme's raw material and pushes a fresh set whenever `omarchy theme set` completes;
   `omarchy.ts` maps it and holds the tokens where the mono face wears them. Everywhere
   else — and outside the app — the start is one refused ask and silence. Not awaited: the
   theme feed must never hold the first paint, and its failure mode is "static defaults",
   which is not a failure a person should wait on. */
void startOmarchyFeed();

/* THE APP'S OWN UPDATE, ON A CLOCK. The native process checks the signed release feed shortly
   after this window opens and whenever somebody asks it to; nothing asked again while the window
   stayed open, and a mail client is the archetype of a window nobody closes. This arms the hourly
   re-ask — wall-clock, so a suspended laptop does not postpone it — and it is a capability of the
   WINDOW, like the three arms above, not of any view. It presses the same button a person
   presses and can install nothing; `update-cadence.ts` carries the whole reasoning. The teardown
   it hands back is dropped deliberately: this window's life IS the cadence's life. */
if (!secondary) startUpdateCadence();
/* …and only it speaks for the whole app, so the other windows tell it while a letter in them holds files. */
shareHeldFiles(!secondary);
/* …and a quit or a close asks the open editors to save first (`update-cadence.ts`). */
startLeaveSave(secondary ? { saved: async () => { handOffComposer(); await leaveSaved(); } } : undefined);

/* THE NETWORK'S RETURN, TO THE LOCAL ENGINE — a capability of the WINDOW, like the arms above.
   The engine's re-dial ladder otherwise holds a dead connection for up to five minutes after the
   network is back; `network-return.ts` carries the reasoning. Asked per event, because the door
   can change while the window stays open, and outside the app there is no bridge to ask. */
if (secondary?.kind !== "reader" && secondary?.kind !== "compose") startNetworkReturnRelay({
  target: window,
  isLocalDoor: async () => bridgeAvailable() && (await engineStatus()).mode === "local",
  post: (path, init) => bridgeFetch(path, init),
});

/* A PERSON'S INPUT, TO THE CLOUD DOOR: reading held mail asks it nothing, and its poll slows while
   nobody asks (`window-attention.ts`). */
startWindowAttentionRelay({
  target: window,
  isCloudDoor: async () => bridgeAvailable() && (await engineStatus()).mode === "cloud",
  post: (path, init) => bridgeFetch(path, init),
});

/* THE PRE-PAINT STAMP IS NOT HERE ANY MORE. This file is loaded as a MODULE script, and module
   scripts are DEFERRED — the theme, face and cached-palette stamps ran after the document had
   parsed, so the first frame was the app's own default face rather than the person's (measured
   on the Omarchy guest: 278 ms of the paper canvas before the mono one). They live in
   `boot-stamp.ts`, which the document head loads as a blocking script ahead of this bundle.
   What stays here is everything that cannot be paint-blocking: the columns stamp reaches React
   through `persisted-ui.ts`, and a framework in the head would cost every launch more than the
   reflow it saves. */
/* THE THREE COLUMNS' widths, from the device's own store. This window's localStorage is the
   app's own data directory, which is where the face pin the boot stamp reads already survives a
   relaunch — so a rail somebody widened is the width the next launch opens at, without a round
   trip to the sidecar (window chrome is not a mailbox fact). Before `createRoot`. */
stampColumns();
/* Settings → Text size reaches this window as the shell's page zoom (`text-zoom.ts`), and a size
   chosen in another window is followed through the same door (`text-size-windows.ts`). The boot
   stamp already applied the stored size before the first frame. */
armDesktopTextSize();
/* Before the provider mounts and arms the crossfade: Linux fades by class (issue #9). */
configureSchemeTransitions();
/* WebKitGTK can advertise a different platform in the user agent. */
if (BUILD_PLATFORM === "linux") document.documentElement.setAttribute("data-webkit-gtk", "");

/**
 * THE THEME'S WRITE DOOR — one per window, at module scope so it is not rebuilt per frame.
 *
 * `packages/ui` declares the shape and implements none of it, so the provider that stamps
 * `<html data-theme>` reports a refused write through the SAME window event the shared shell's
 * notice already listens for.
 */
const THEME_DOOR = localStorageDoor("theme");

/* THE SHELL'S MARK AFTER A DEAD WEB PROCESS, taken before the first render so the address is
   clean again before anything routes on it. `renderer-reloaded.ts` says the sentence. */
const RENDERER_RELOADED = takeReloadedMark();

const root = document.getElementById("root");
if (!root) throw new Error("ohmail Desktop: #root is missing from index.html");

/** Open the engine and draw the opening frame while the mailbox views load. */
const reactRoot = createRoot(root, desktopRootErrors);

const paint = (bootFailed: boolean): void =>
  reactRoot.render(
    <StrictMode>
      {/* THE LANGUAGE, wired by hand for the reason every provider here is: there is no Next.
          `DesktopLocale` is this window's `IntlProvider` plus the locale state the shared
          Settings row writes through. `localStorage` is the whole of the persistence — a
          standalone install has no account — and it is read before the first paint, so a
          German window opens in German rather than flipping. */}
      <DesktopLocale>
        {/* `systemScheme`: on Omarchy "the system" is the ACTIVE DESKTOP THEME's mode, which
            `prefers-color-scheme` learns only through the GTK portal. The feed answers it; off
            Omarchy the source says null and the media query answers, exactly as before. */}
        <ThemeProvider
          storageKey="ohmail.theme"
          faces
          storage={THEME_DOOR}
          systemScheme={omarchySchemeSource}
          monoFollows={omarchyFollowSource}
        >
          <portalRenderer.Provider value={createPortal}>
            <FrameReports>
              <RendererReloaded reloaded={RENDERER_RELOADED} />
              <UpdateClosing />
              <LinkMenu />
              {/* THE BOUNDARY IS OUTSIDE THE GATE, and it has to be: a component cannot catch its
                  own render, and the throw this exists for comes from `DesktopGate` building the
                  client engine. `GateBoundary.tsx` has the released build that went white for want
                  of it. */}
              <GateBoundary>
                {bootFailed ? (
                  <BootFailure />
                ) : (
                  <DesktopBootStatus.Provider value={initialStatus}>
                    <DesktopGate />
                  </DesktopBootStatus.Provider>
                )}
              </GateBoundary>
            </FrameReports>
          </portalRenderer.Provider>
        </ThemeProvider>
      </DesktopLocale>
    </StrictMode>,
  );

paint(false);
void initialStatus?.then(
  () => console.info("ohmail: the local engine answered"),
  () => {
    console.warn("ohmail: no local engine");
    paint(true);
  },
);
