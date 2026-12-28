"use client";

/**
 * WHAT EVERY BROWSER HOST MOUNTS FOR MAIL, the same on the web, the desktop's window and the page it serves a phone:
 * the frame over what the mail entry hands (`useMailSupplies`: each seated place, the stages, Settings over the
 * registered sections and the mail ground above them), made from this browser's window and the look of the theme the
 * host stands under. A host names what only it can hand (`MailHostParts`) once, as a constant of its own module, and
 * builds its own answer to the host contract around the supplies; nothing of a shell's composition stands above the
 * frame.
 *
 * THE READER is the same on the three: the letter's own renderer over the ground's two doors. No look at a file's
 * bytes is handed: a press on a file saves it, until the reader's own part draws the look.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Frame, isCalendarFragment, secondaryWindowAt, WindowHostProvider, type FocusComposer, type ReserveWindow, type SecondaryWindow } from "@ohmail/app/frame";
import { ohboxPicksKey } from "@ohmail/app-logic/ohbox";
import { OhboxShapeContext } from "@ohmail/app/ohbox";
import { PdfLookContext } from "@ohmail/app/reader";
import { usePdfLook } from "@ohmail/app/host/browser";
import { type FrameSupplies, type HostContract, type HostSession, type ReaderEntry } from "@ohmail/app/host";
import { browserClipboard, browserLinkOut } from "@ohmail/app/host/browser";
import {
  mailReader, NO_STAGE_PARTS, useMailSupplies, useThemeLook, type MailHostParts, type MailPaneParts, type MailReaderHost,
} from "@ohmail/app/mail";
import { mailboxesNotices } from "@ohmail/app/mailboxes";
import { letterBody } from "@ohmail/app/reader/body";
import { HelpContactPane, type HelpContactProps } from "@ohmail/app/settings/help";
import { BrowserChunkLoads } from "../chunk-loads.js";
import { BootSkeleton } from "./BootSkeleton";
import { TextFromIntl } from "./LocaleContext";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { detachedComposeEditorIsLive, receiveComposeWindowFiles, setComposerScope } from "@ohmail/app-logic/writing/compose";
import { navigatorOs } from "@ohmail/app-logic/writing/support";
import { ReaderInvitation } from "../components/ReaderInvitation";
import { invitationPart, readerInvitationVia, type InvitationReply } from "../components/ReaderInvitation";

export type { GapLettersWire, OrganizerNoticeWire } from "@ohmail/app/host";
export type { JunkWire } from "@ohmail/app-logic/screener/junk-window";
export type { AwayTransport } from "../api-client";

export { NO_STAGE_PARTS, type MailHostParts, type MailPaneParts } from "@ohmail/app/mail";
export { prepareWriting } from "@ohmail/app/mail";

const READER_LOOK = { usePdf: usePdfLook };
const readerInvitationFile: MailReaderHost["invitationFile"] = (message, files) => message.invitation
  ? invitationPart(message, files.eventsOf(message.id, { attachmentTiles: true }))?.partId
  : undefined;
const readerCopy = (text: string) => browserCopy(text);

/** A browser host's reader over the mail ground: one for the page's life. */
export const BROWSER_READER = mailReader({
  body: letterBody, look: READER_LOOK, invitation: ReaderInvitation,
  invitationFile: readerInvitationFile, copy: readerCopy,
});

/**
 * The same reader, its invitation answered over the host's own transport (the desktop's window has no web client).
 * One for the host's life: call it at its module scope.
 */
export function browserReaderVia(reply: InvitationReply): ReaderEntry {
  return mailReader({
    body: letterBody, look: READER_LOOK, invitation: readerInvitationVia(reply),
    invitationFile: readerInvitationFile, copy: readerCopy,
  });
}

/**
 * The parts of a browser host that hands the stages nothing of its own (the demo; the desktop's window and the page
 * it serves, until their own sections hand a pairing or a model form): its reader, and its doors of Settings'
 * sections. Call it once, at the host's module scope.
 */
export function browserMailParts(paneParts: MailPaneParts): MailHostParts {
  return { reader: BROWSER_READER, stageParts: NO_STAGE_PARTS, paneParts };
}

/**
 * WHAT A BROWSER HOST's MAILBOXES ENTRY SAYS in the frame's notice slot: the organizer's change and the gap's offer,
 * over the host's two wires and the ground's mail state. A host that lists the section hands it as the entry's
 * `notice`; one for the page's life.
 */
export const MAILBOXES_NOTICES = mailboxesNotices(useMailState);

/**
 * The way to an address the app itself makes (`device.openLink`): a new tab with no way back to this page. In the
 * desktop's window the same call is the new-window request its shell opens in the person's own browser, and only
 * inside the person's own press.
 */
export const browserOpenLink = (href: string): void => browserLinkOut(window)(href);

/** The clipboard (the reader's `copy`: a person's address from their card): `true` only once it took the text. */
export const browserCopy = (text: string): Promise<boolean> => browserClipboard(window)(text);

export type BrowserHelpContactProps = Omit<HelpContactProps, "os" | "copyText">;

export function BrowserHelpContactPane(props: BrowserHelpContactProps) {
  const os = navigatorOs(typeof navigator === "undefined" ? undefined : navigator);
  return <HelpContactPane {...props} os={os} copyText={(text) => navigator.clipboard ? browserCopy(text) : undefined} />;
}

/** What a browser host hands the frame for mail, over its own parts and its way back. Made where the frame mounts. */
export function useBrowserMail(recover: HostSession["recover"], own: MailHostParts): FrameSupplies {
  return useMailSupplies(window, useThemeLook(), recover, own);
}

const bootRows = <BootSkeleton active />;

/** The frame over a browser host's contract. */
function addressOf(current: URL, target: SecondaryWindow): string {
  const url = new URL(current.pathname, current);
  if (current.searchParams.get("demo") === "1") url.searchParams.set("demo", "1");
  url.searchParams.set("window", target.kind);
  url.searchParams.set("windowOwner", target.owner);
  if ("id" in target && target.id) url.searchParams.set("windowId", target.id);
  url.hash = (target.kind === "cal" || target.kind === "mail" || target.kind === "reader" ? target.route : undefined) ??
    (target.kind === "cal" ? (target.id ? "/cal/week?panel=new&from=letter" : "/cal/week") : "/ohbox");
  return url.href;
}

const opened = new Map<string, Window>();

function windowName(target: SecondaryWindow): string {
  return target.kind === "reader" || target.kind === "compose"
    ? `ohmail-${target.kind}-${encodeURIComponent(target.owner)}:${encodeURIComponent(target.id)}${target.kind === "reader" && target.route ? ":trash" : ""}`
    : "_blank";
}

const REFERENCE_FEATURES = "popup,width=760,height=720";

const focusBrowserComposer: FocusComposer = (owner, id) => {
  const target = { kind: "compose", owner, id } as const;
  const address = addressOf(new URL(window.location.href), target);
  try {
    const known = opened.get(address);
    if (known && !known.closed) {
      known.focus();
      return true;
    }
    const popup = window.open("", windowName(target), REFERENCE_FEATURES);
    if (!popup) return detachedComposeEditorIsLive(id);
    const href = popup.location.href;
    const current = secondaryWindowAt(new URL(href));
    if ((current?.kind === "compose" && current.owner === owner && current.id === id) ||
        (href === "about:blank" && popup.opener === null)) {
      popup.focus();
      return true;
    }
    // With no existing named window the browser returns a new blank one.
    if (href === "about:blank" && popup.opener === window) popup.close();
  } catch {
    // A window may have closed while focus was being restored.
  }
  return detachedComposeEditorIsLive(id);
};

export const reserveBrowserWindow: ReserveWindow = (target) => {
  const address = addressOf(new URL(window.location.href), target);
  const name = windowName(target);
  const existing = opened.get(address);
  if (existing && !existing.closed && matchesWindow(existing, target, address)) return raise(existing);
  const features = target.kind === "mail" || target.kind === "cal" ? "popup,width=1100,height=760" : REFERENCE_FEATURES;
  let popup: Window | null;
  try {
    // An empty URL raises a named window without navigating it. This also finds readers
    // opened by another Mail window in the same group, even after their opener is gone.
    popup = window.open(name === "_blank" ? "about:blank" : "", name, features);
    if (popup === null) return null;
    if (popup.location.href === address) return raise(popup);
    if (popup.opener === window) clearClonedPicks(popup, target.owner);
    popup.opener = null;
  } catch {
    return null;
  }
  return {
    open: (transferFiles) => {
      if (popup.closed) return false;
      const destination = new URL(address);
      if (transferFiles) destination.searchParams.set("windowFiles", "1");
      popup.location.replace(destination.href);
      opened.set(address, popup);
      return true;
    },
    cancel: () => popup.close(),
  };
};

function clearClonedPicks(popup: Window, scope: string): void {
  try {
    // The browser clones session storage when it creates the window, before we detach the opener.
    popup.sessionStorage.removeItem(ohboxPicksKey(scope));
  } catch {
    // A browser that blocks storage can still open the window.
  }
}

function matchesWindow(popup: Window, target: SecondaryWindow, address: string): boolean {
  if (target.kind !== "mail" && target.kind !== "cal") return true;
  try {
    const href = popup.location.href;
    // Still on about:blank: the window under this address has not navigated yet, so it is on its way.
    if (href === "about:blank") return true;
    // The map lookup already requires exactly the requested destination.
    if (target.route || (target.kind === "cal" && target.id)) return href === address;
    // A window that has moved to another page on the site, or to another account, is not the one this address asks for.
    if (href) {
      const [there, asked] = [new URL(href), new URL(address)];
      if (there.pathname !== asked.pathname) return false;
      if (there.searchParams.get("windowOwner") !== asked.searchParams.get("windowOwner")) return false;
    }
    return isCalendarFragment(popup.location.hash) === (target.kind === "cal");
  } catch {
    return false;
  }
}

function raise(popup: Window) {
  return { open: () => { popup.focus(); return true; }, cancel: () => {} };
}

function ComposerFileWindow({ target, close, children }: {
  target: SecondaryWindow & { kind: "compose" };
  close: () => void;
  children: ReactNode;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => receiveComposeWindowFiles(target.owner, target.id, (received) => {
    if (!received) { close(); return; }
    const address = new URL(window.location.href);
    address.searchParams.delete("windowFiles");
    try { window.history.replaceState(window.history.state, "", address); }
    finally { setReady(true); }
  }), [close, target.id, target.owner]);
  return ready ? children : bootRows;
}

export function MailFrame({ host, reserve, close, title, focusComposer }: {
  host: HostContract;
  reserve?: ReserveWindow;
  focusComposer?: FocusComposer;
  close?: () => void;
  title?: (value: string) => void;
}): ReactNode {
  const opener = reserve ?? (host.device.build.surface === "web" ? reserveBrowserWindow : null);
  const windows = useMemo(() => opener === null ? null : {
    reserve: opener,
    focusComposer: focusComposer ?? focusBrowserComposer,
    current: typeof window === "undefined" ? null : secondaryWindowAt(new URL(window.location.href)),
    close: close ?? (() => window.close()),
    title: title ?? ((value) => { window.document.title = value; }),
  }, [opener, close, title, focusComposer]);
  if (windows?.current?.kind === "compose") setComposerScope(windows.current.id, true);
  const current = windows?.current;
  const pane = <Frame host={host} />;
  const content = windows && current?.kind === "compose" && current.files && current.owner === host.session.scope
    ? <ComposerFileWindow target={current} close={windows.close}>{pane}</ComposerFileWindow>
    : pane;
  return (
    <TextFromIntl>
      <PdfLookContext.Provider value={usePdfLook}>
        <OhboxShapeContext.Provider value={bootRows}>
          <BrowserChunkLoads web={host.device.build.surface === "web"} paired={host.device.build.surface === "pairedPage"}>
            <WindowHostProvider host={windows}>
              {content}
            </WindowHostProvider>
          </BrowserChunkLoads>
        </OhboxShapeContext.Provider>
      </PdfLookContext.Provider>
    </TextFromIntl>
  );
}
