/**
 * THE PHONE SHELL'S ANSWER TO THE HOST CONTRACT, in its four settings: a phone paired to the managed
 * service, to a server its operator runs, or to a desktop, and a phone whose own engine organizes its
 * mailbox. A pure reading of what native told the page (`ShellConfig`) and what the page built. Where
 * the plan names a target the phone does not reach yet (a read, a wire, a feature), the answer is the
 * contract's word for "cannot" until the change that wires it hands its transport in.
 */
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { suggestVia } from "@ohmail/app-logic/screener";
import {
  autoFiledVia, CANNOT, draftReplyVia, folderSummaryVia, gapLettersVia, pictureWireVia, junkVia, NONE,
  organizerNoticeVia, screeningVia, seedReviewVia, trashVia,
  type DeviceNotifications, type FrameSupplies, type HostContract, type HostSignals,
} from "@ohmail/app/host";
import { browserLinkOut } from "@ohmail/app/host/browser";
import type { FileShell } from "@ohmail/app-logic/reader/attachments";
import { liveBodyVia } from "@ohmail/app-logic/reading/live-body";
import { olderBodyVia } from "./engine-package";
import { consentVia } from "@ohmail/app-logic/consent/consent-wire";
import type { ShellSetting } from "../../src/shell/bridge-kinds";
import { accountFetch } from "./account-fetch";
import { phoneAwayWire } from "./account-data-panes";
import type { bridgeFetch } from "./bridge-fetch";
import { readPhoneMailboxes } from "./mailboxes-wire";
import { phoneStandingNotices } from "./standing-notice";

type Engine = HostContract["engine"];
type Supplied<T> = Exclude<T, typeof NONE>;

/** What the page knows before it mounts, from native's `config`. */
export interface PhoneFacts {
  readonly setting: ShellSetting;
  readonly serverName?: string;
  readonly scope: string;
  /** The account the server named at pairing; native asks the server again at every start. */
  readonly accountId: string;
  readonly build: { readonly version: string | null; readonly commit: string | null };
}

/** What the page hands in: the native ceremonies as acts, the notice reader, the frame's supplies, the bridge's signals. */
export interface PhoneSupplies {
  readonly calendarOnly?: boolean;
  readonly resumeSetup?: () => void;
  readonly bridgeEpoch?: string;
  /** Native's sign-out ceremony. Never the page's own: the credential is not the page's. */
  readonly signOut: () => Promise<void>;
  readonly notifications: DeviceNotifications;
  /** Native's own saving of a letter's file (`file-shell.ts`): the bytes go from the door to the system's picker. */
  readonly files?: FileShell;
  readonly calendar?: CalendarPort;
  /** What every shell hands the frame: the places it mounts, the address, the window, the look, the way back. */
  readonly frame: FrameSupplies;
  /** The page's existing scoped transport, to the phone's own engine or its paired server. */
  readonly mailFetch?: ReturnType<typeof bridgeFetch>;
  readonly confirmReplyWords?: (storageKey: string) => Promise<boolean>;
  readonly accountFetch?: ReturnType<typeof accountFetch>;
  readonly mailboxWires?: Pick<HostContract["wires"], "mailboxes" | "connect">;
  readonly search?: HostContract["capabilities"]["searchBy"];
  readonly signals: {
    readonly linkIn: Supplied<HostSignals["linkIn"]>;
    readonly posture: Supplied<HostSignals["posture"]>;
    readonly insets: Supplied<HostSignals["insets"]>;
    readonly keyboard: Supplied<HostSignals["keyboard"]>;
    readonly back: Supplied<HostSignals["back"]>;
    readonly wake: Supplied<HostSignals["wake"]>;
  };
}

/**
 * What one letter written here may carry in files, for the Cloud and an own server. The phone keeps a waiting letter
 * whole, its files in it, so its own memory is the bound and not the server's; a mailbox that takes less says so.
 */
const PHONE_FILES_MAX = 15_000_000;

const SERVICE = { managed: "managed", selfHosted: "self", desktopHost: "ownComputer", standalone: "ownComputer" } as const;

export function phoneHost(engine: Engine, facts: PhoneFacts, has: PhoneSupplies): HostContract {
  const { setting } = facts;
  const calendarOnly = has.calendarOnly === true;
  const { mailFetch, mailboxWires, accountFetch, search } = calendarOnly ? {} : has;
  const own = setting === "standalone";
  const calendar = has.frame.calendar !== NONE;
  const settings = mailboxWires !== undefined || calendar;
  const managesAccount = settings && (setting === "managed" || setting === "selfHosted");
  /*
   * A paired phone's pictures come through its server's own proxy (`GET /img`, the hosted door's gate), or the paired
   * desktop's engine. The phone's own engine fetches none in this release: no gate of the server's stands on the phone.
   */
  const pictures = mailFetch !== undefined && !own;
  const suggestionWire = setting === "managed" && mailFetch ? suggestVia(mailFetch, () => true) : NONE;
  // A paired phone drafts through its server's or its desktop's model; its own engine carries none.
  const draftReply = mailFetch && !own
    ? {
        ...draftReplyVia(mailFetch, () => setting !== "selfHosted", setting === "desktopHost" ? "noModelHost" : undefined, {
          recoverStored: true,
          fromText: setting !== "desktopHost",
        }),
        ...(setting === "selfHosted" ? { availability: "checking" as const } : {}),
        confirmReplyWords: has.confirmReplyWords,
      }
    : NONE;
  return {
    engine,
    setup: !calendarOnly && (setting === "managed" || setting === "selfHosted") && has.resumeSetup
      ? {
          setupHref: "/join",
          resume: has.resumeSetup,
          ...(has.bridgeEpoch ? { bootQuery: new URLSearchParams({ epoch: has.bridgeEpoch }).toString() } : {}),
        }
      : NONE,
    session: {
      resolve: NONE,
      confirmed: NONE,
      // A paired phone's session can be refused by its server; the phone's own mailbox has no server to refuse it.
      state: own || setting === "desktopHost" ? NONE : "live",
      scope: facts.scope,
      // A hosted account stands behind a phone paired to a server; a desktop's door and the phone's own engine have none.
      account: setting === "managed" || setting === "selfHosted" ? facts.accountId : null,
      // Paired for this account and checked against it at every start, so the scope is this account's.
      scopeAccount: setting === "managed" || setting === "selfHosted" ? facts.accountId : null,
      // The keeper scope names this installation. Synced letters carry the account checked by the adapter.
      mirrorAccount: facts.accountId,
      accountAddress: null, accountDisplayName: null,
      signOut: own ? NONE : has.signOut,
      recover: has.frame.recover,
      today: NONE,
    },
    reads: {
      mailboxes: mailFetch ? ({ counts } = {}) => readPhoneMailboxes(mailFetch, counts) : NONE,
      copyAge: NONE,
      access: NONE,
    },
    wires: {
      organizerNotice: mailFetch ? organizerNoticeVia(mailFetch) : NONE,
      gapLetters: mailFetch ? gapLettersVia(mailFetch) : NONE,
      liveBody: mailFetch ? liveBodyVia(mailFetch) : NONE,
      away: accountFetch ? phoneAwayWire(accountFetch) : NONE, profileImport: NONE,
      consent: mailFetch ? { ...consentVia(mailFetch), reportView: () => window } : NONE,
      images: pictures ? pictureWireVia(mailFetch) : NONE,
      olderBody: mailFetch ? olderBodyVia(mailFetch) : NONE,
      junk: mailFetch ? junkVia(mailFetch) : NONE,
      trash: mailFetch ? trashVia(mailFetch) : NONE,
      suggest: suggestionWire,
      draftReply,
      firstRun: NONE,
      screening: mailFetch ? screeningVia(mailFetch) : NONE,
      autoFiled: mailFetch ? autoFiledVia(mailFetch) : NONE,
      seedReview: mailFetch ? seedReviewVia(mailFetch) : NONE,
      folderSummary: mailFetch ? folderSummaryVia(mailFetch) : NONE,
      ownModelAutoSuggest: NONE,
      connect: mailboxWires?.connect ?? NONE, mailboxes: mailboxWires?.mailboxes ?? NONE,
      calendar: has.calendar ?? NONE,
    },
    capabilities: {
      service: SERVICE[setting],
      // A phone never links out to a purchase.
      prices: CANNOT.prices,
      sendCeiling: setting === "managed" || setting === "selfHosted" ? PHONE_FILES_MAX : CANNOT.sendCeiling,
      awayRunsOn: !accountFetch ? CANNOT.awayRunsOn
        : setting === "desktopHost" ? facts.serverName ? { host: facts.serverName } : CANNOT.awayRunsOn
        : own ? "thisPhone" : "service",
      rulesMarked: true,
      imagesFrom: !pictures ? CANNOT.imagesFrom : setting === "desktopHost" ? "computer" : "service",
      unsubscribeFrom: setting === "managed" || setting === "selfHosted" ? "service" : "computer",
      foldersStorable: mailboxWires !== undefined && mailFetch !== undefined,
      suggest: suggestionWire === NONE ? CANNOT.suggest : "pressed",
      pairing: managesAccount ? "account" : CANNOT.pairing,
      account: managesAccount ? "here" : own ? CANNOT.account : "signOutOnly",
      firstRunDoor: CANNOT.firstRunDoor,
      mailboxes: mailboxWires?.mailboxes && mailboxWires.mailboxes !== NONE
        ? own ? "here" : "resyncOnly"
        : CANNOT.mailboxes,
      language: "install",
      searchBy: search ?? (!calendarOnly && own ? "people" : CANNOT.searchBy),
      products: calendar ? "calendar" : CANNOT.products,
    },
    features: {
      account: managesAccount ? { name: "account", render: () => null } : NONE,
      mailboxes: mailboxWires ? { name: "mailboxes", render: () => null } : NONE,
      ai: managesAccount && mailboxWires ? { name: "ai", render: () => null } : NONE,
      subscription: managesAccount && !calendarOnly ? { name: "subscription", render: () => null } : NONE,
      storage: managesAccount && !calendarOnly ? { name: "storage", render: () => null } : NONE, storageCard: NONE,
      // The account's standing, where a hosted account stands behind the phone and the page can ask it.
      accountStrip: managesAccount && accountFetch
        ? { name: "accountStrip", render: () => null, notice: phoneStandingNotices(accountFetch, has.signals.wake) }
        : NONE,
      invites: managesAccount ? { name: "invites", render: () => null } : NONE,
      security: managesAccount ? { name: "security", render: () => null } : NONE,
      about: settings ? { name: "about", render: () => null } : NONE,
      desktop: NONE, devices: settings ? { name: "devices", render: () => null } : NONE,
      defaultMail: NONE, stageCard: NONE,
      screener: mailboxWires ? { name: "screener", render: () => null } : NONE,
      help: mailboxWires ? { name: "help", render: () => null } : NONE,
      places: has.frame.places,
      stages: has.frame.stages,
      overs: has.frame.overs,
      reader: has.frame.reader,
      above: has.frame.above,
      calendar: has.frame.calendar,
    },
    device: {
      build: {
        surface: "phone",
        version: facts.build.version,
        commit: facts.build.commit,
        mailtoLeaves: true,
        desktopDownload: null,
      },
      notifications: has.notifications,
      badge: NONE,
      language: NONE,
      // Called inside the person's press: the web view's own window door holds it and asks before it leaves.
      openLink: (href: string) => browserLinkOut(window)(href),
      pickFile: NONE,
      saveFile: !calendarOnly && has.files ? has.files : NONE,
      defaultMail: NONE,
      address: has.frame.address,
      window: has.frame.window,
      appearance: has.frame.appearance,
      textSize: NONE,
      fold: NONE,
      liveTheme: NONE,
    },
    signals: {
      hostConnection: NONE,
      linkIn: has.signals.linkIn,
      sessionState: NONE,
      copyAge: NONE,
      access: NONE,
      updateOffer: NONE,
      droppedFiles: NONE,
      posture: has.signals.posture,
      insets: has.signals.insets,
      keyboard: has.signals.keyboard,
      back: has.signals.back,
      wake: has.signals.wake,
    },
  };
}
