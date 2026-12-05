import screenerLabels from "@ohmail/app/screener-labels.en.json";
import { DRAFT_REPLY_COST_CREDITS } from "@ohmail/app-logic/writing/draft-reply";
/**
 * Every string the chrome says, in one place — the phone's copy deck, in English. Blanc's rule
 * is factual microcopy only: no slogans, no praise, no invented numbers; each line is the
 * canonical product wording or a literal statement of what the app just did, which keeps the
 * privacy grep to one file's worth of prose. This file is also the contract every other
 * language is held to: it exports the English deck and the {@link Deck} type derived from it;
 * `copy.de.ts` is the same shape in German, `copy.ts` the live accessor. The type makes the
 * second deck honest — a missing key, an extra key or a differing function signature does not
 * compile — and `test/copy-parity.test.ts` adds what a type cannot see. No `as const`.
 */

import type { BackupExclusion } from "./engine/backup-exclusion";
import type { UnsubSaid, UnsubToast } from "./state/unsub-arms";
import { isPinFailure } from "./net/host-pinning";

export const PAIRING_DEVICE_NAMES = { "mobile-ios": "iPhone", "mobile-android": "Android" };

/** Hoisted for {@link PIN_CHANGED}'s reason: `bootMigratingOf` counts under this sentence. */
const BOOT_MIGRATING = "Updating the mail store on this phone…";
const formatCount = new Intl.NumberFormat("en").format;

/**
 * Hoisted out of the table because {@link TABLE.connectSyncFailed} interpolates it, and a member
 * that reads its own object inside that object's initializer leaves TypeScript unable to infer the
 * type it is in the middle of inferring. It is a deck key all the same — see `pinChanged`.
 */
const PIN_CHANGED =
  "This computer's identity has changed since you paired with it, so ohmail stopped rather than "
  + "trusting it. If you reinstalled ohmail on that computer or restored it from a backup, open "
  + "Settings → Devices there and pair this phone again with a fresh code. If you did not, "
  + "something on your network is answering for it.";

const TABLE = {
  /* --------------------------------------------------------------- welcome */

  welcomeTitle: "Mail from people you said yes to.",
  welcomeScan: "Scan QR",
  welcomeSignIn: "Sign in",
  welcomeSignInSelfHosted: "Sign in self hosted",
  signInWaiting: "Finish signing in in the browser.",
  signInFinishing: "Finishing sign-in…",
  signInServerAddress: "Server address",

  /* ------------------------------------------------------------------ doors */

  /*
   * The doors, in the phone's idiom: the desktop chooser's one question — which machine
   * organizes this mailbox — with four answers, the fourth being the phone itself
   * ({@link doorPhone}). The lead sentence counts the doors, and the count is ruled copy
   * (CHOOSER-DESIGN §7.1, PHONE-DOOR-DESIGN): `test/no-host-census.test.ts` §5 reads the word
   * against the `<Door>` count in both decks. The order is the phone's own: by how few
   * conditions a door has, the LAN door last with its conditions written on it. The Cloud door
   * pairs (measured 2026-09-01: `GET /hello` answers `features.pairing: true`), the picker
   * still negotiates, and the desktop door is Android-only ({@link doorSelfCert}).
   */
  doorsLead: "One question, four answers — which machine does the organizing?",
  /* The card's heading, on first run and on the Servers screen: what the four answers are. */
  doorsHead: "What organizes your mail",

  doorCloud: "ohmail Cloud",
  doorCloudSay:
    "Our hosted service does the organizing; this phone keeps a copy. Sign in on the web and connect your mailbox there, then open Settings → Devices and scan the code it shows.",

  doorOwnServer: "Your own server",
  doorOwnServerSay:
    "A server you run does the organizing; this phone keeps a copy. Give its address and this app will check what is there.",

  doorDesktop: "Your own computer",
  doorDesktopSay:
    "The ohmail app on your computer does the organizing; this phone keeps a copy. Open Settings → Devices there and scan its code.",
  /**
   * The desktop door's one condition, shown only where it applies. A computer's same-network
   * code needs the pinning half, `canPin()` is false where that half is absent (today iOS), and
   * the seam refuses — so an iPhone user could follow the tile exactly and be stopped at the
   * scan. This line renders only when `canPin()` is false: nobody reads a condition that does
   * not apply, and nobody walks into the refusal. It names the remedy that works — the
   * Tailscale address on the same Devices pane — the same sentence `admitOrigin` gives on
   * refusal, moved to before the scan instead of after it.
   */
  doorDesktopNoPin:
    "On this phone, use the Tailscale address that pane also shows — ohmail cannot yet verify a computer reached over your own network here.",

  /**
   * ═══ THE FOURTH DOOR ═════════════════════════════════════════════════════════════════════
   *
   * Three of these tiles name somebody else's machine. This one names the phone in the reader's
   * hand, so its third line is a CONDITION where the others' are instructions: what this door
   * costs, read before the tap rather than discovered after it.
   *
   * The third line is the only thing on any of the four screens that forks on platform. Both
   * sentences live in both decks and the tile renders on both platforms.
   */
  doorPhone: "Standalone on this phone",
  doorPhoneSay: "Your mailbox, organized on this phone.",
  doorPhoneNeedIos:
    "Only while the app is open. When you leave, it hands the mailbox back.",
  doorPhoneNeedAndroid:
    "Only while the app is open — or in the background behind a notification you can see.",

  /**
   * The travel sentence, in the one form that is true for a phone. The desktop's "rules and
   * settings live in your own mailbox and travel with you" holds here, plus a clause the
   * desktop does not need: behind three of the four doors everything the phone holds is a copy,
   * and behind the fourth the phone is the organizer — so the final clause was dropped rather
   * than being true of three doors out of four. The list is the catalogue's own (`leave.note`),
   * shortened to the three a phone shows, and it does not say "settings" unqualified: the Look
   * setting travels with the account rather than the mailbox, and triage piles and Resurface timers
   * stay with the install that made them.
   */
  doorsTravel:
    "Move between these anytime. Your screened senders, rules and notification choices live in your own mailbox, so they are the same behind every door — the mailbox is always the master.",

  /* ------------------------------------------------- the self-hosted door */

  doorSelfTitle: "Your own server",
  doorSelfLead:
    "Give the address you open ohmail at in a browser. This app will check that your server is there before anything else.",
  doorSelfAddress: "Your server's address",
  doorSelfAddressHint: "For example ohmail.example.com — nothing after the host.",
  /** The address field's ghost text. A reserved documentation host, and the same in both decks. */
  doorSelfAddressPlaceholder: "ohmail.example.com",
  doorSelfGo: "Continue",
  doorSelfChecking: "Checking your server…",
  /**
   * What a phone can and cannot do about an operator's own certificate authority — not the
   * desktop's answer (`cloud-ca.pem` has no equivalent here), and the copy must not imply it.
   * Measured on Android: RN fetch is OkHttp on the platform trust manager; this app declares no
   * `android:networkSecurityConfig`, so it trusts system authorities and not user-installed
   * ones — opting in (`<certificates src="user"/>`) would widen what every connection accepts.
   * On iOS, URLSession honours a root enabled under Certificate Trust Settings (named, not
   * measured — no iPhone in this environment). So the sentence names the two remedies that work
   * on both platforms: a certificate the phone already trusts, or a Tailscale address.
   */
  doorSelfCert:
    "Your server needs an https certificate from an authority this phone already trusts. A stack "
    + "on a public name gets one automatically. A stack on a private name like ohmail.test issues "
    + "its own, and whether this phone accepts that depends on the phone: on Android it does not — "
    + "ohmail trusts only the authorities that came with the system, so a root you install yourself "
    + "makes no difference — while on iPhone and iPad a root you install and switch on under "
    + "Settings → General → About → Certificate Trust Settings does count. A public "
    + "name, or a Tailscale address, works on both.",
  /** The address answered as an ohmail server. Named, so "we reached it" is not a guess. */
  doorSelfReached: (origin: string, flavor: string) =>
    `Reached ${origin} — an ohmail server (${flavor}).`,
  /**
   * THE PREFIX, SAID OUT LOUD when the measurement found one.
   *
   * A self-host stack serves its mail API under `/api` and everything else at the root, and this
   * app now measures which. Naming it is not a technical aside: an operator debugging a phone that
   * will not sync needs to know which address it settled on, and a silent derivation is the thing
   * that made the previous failure unreadable.
   */
  doorSelfApiUnder: (base: string) => `Its mail API is at ${base}.`,

  /* ------------------------------------------------ the standalone door */

  /**
   * ═══ WHAT THIS PHONE IS AND IS NOT AS THE ORGANIZER ══════════════════════════════════════
   *
   * Three ruled sentences, read before the choice is confirmed. The first forks on platform
   * because the two platforms genuinely differ; the other two are the same everywhere.
   *
   * The iPhone sentence says "hands the mailbox back" and never "in the background": iOS does
   * not let a suspended app hold an organizer claim honestly, and a sentence promising it would
   * be the double-organizer hazard written down as a feature.
   */
  phoneStandaloneTitle: "Organize on this phone",
  phoneStandaloneL1Ios:
    "It organizes while ohmail is open. When you leave the app, it hands the mailbox back.",
  phoneStandaloneL1Android:
    "It organizes while its notification is shown. Dismiss the notification to stop.",
  phoneStandaloneL2: "One mailbox on this phone.",
  phoneStandaloneL3:
    "Your mail server keeps everything. Nothing here is a copy you could lose.",
  /* What agreeing does to mail already there — the rule, with no count: this press comes before the
     phone has read the mailbox. The window is the product default (`DEFAULT_DORMANCY_DAYS`). */
  phoneStandaloneL4:
    "Mail from the last 60 days from senders you have not decided about moves to the Screener. Older mail, and mail you have filed, stays where it is.",
  phoneStandaloneGo: "Continue",
  phoneStandaloneBack: "Choose differently",

  /* The credential form. Every label here is the web catalogue's, byte for byte — the same
     mailbox asked for in the same words on whichever surface somebody opens it. */
  phoneStandaloneProvider: "My mail is with",
  phoneStandaloneProviderInput: "Provider or email address",
  phoneStandaloneOther: "Other (IMAP)",
  phoneStandaloneBridge: (provider: string) => `${provider} reaches other mail apps through its bridge. Connect it on the computer where the bridge runs.`,
  phoneStandaloneAppPassword: "App password",
  phonePasswordHelp: "Where to make one",
  phoneMailboxIAm: "I’m",
  phoneMailboxProvider: (provider: string) => `My mail is with ${provider}.`,
  phoneMailboxPrerequisite: "2-Step Verification on",
  phoneMailboxEmailBlank: "email address",
  phoneMailboxWith: " with",
  phoneMailboxPassword: "password",
  phoneStandaloneAppPasswordClause: "app password",
  phoneMailboxHostPorts: "Host and ports",
  phoneServersPaired: "Paired",
  phoneServersConnectTo: "Connect to",
  phoneServersForget: "Forgetting deletes the pairing and the mail this phone had copied.",
  phoneMailboxEntryHint: "type it",
  phoneMailboxAppCodeHint: "16 letters",
  phoneMailboxSeenAs: "People see me as",
  phoneMailboxNameBlank: "name",
  phoneProviderLater: "Later",
  phoneProviderPickAnother: "Pick another",
  phoneServerSentence: "My server is at",
  phoneServerBlank: "its address",
  phoneServerHint: "It is the address you open ohmail at in a browser, with nothing after the host.",
  phoneServerAndroid: "A private name needs a certificate from an authority Android already trusts. A public name or a Tailscale address works.",
  phoneServerIos: "A private name works once you install its root and turn on trust in Certificate Trust Settings. A public name or a Tailscale address works.",
  phonePairSentenceJoin: ", and",
  phonePairTokenSentence: "its pairing token is",
  phonePairLink: "Pairing link",
  phonePairLinkSentence: "The link is",
  phonePairManualSwitch: "Use an address and token",
  phonePairTokenBlank: "paste it",
  phonePairLinkHint: "The whole pairing link fits into the token’s blank too.",
  phonePairNetworkHint: "For a computer on your own network, scan its code instead. The address alone is not enough.",
  phoneComputerSentence: "Scan the code on my computer.",
  phoneComputerAndroid: "ohmail on that computer does the organizing. This phone keeps a copy.",
  phoneComputerNoPin: "ohmail cannot verify a computer reached over your own network here.",
  phoneComputerIos: "On an iPhone, use the Tailscale address that pane also shows.",
  phoneCloudBrowser: "Continue in the browser",
  phoneCloudBrowserHint: "Sign in to ohmail in your browser, then open Settings › Devices and scan its code here.",
  phoneCloudSignIn: "Sign in in browser",
  phoneCloudJoin: "Create an account in browser",
  phoneCloudBrowserRefused: "Your browser did not open. Open ohmail in your browser and try there.",
  phoneWallStopped: "ohmail has stopped organizing this account, and your mailbox is untouched.",
  phoneFoldersTitle: "Where your mail lives",
  phoneFoldersInbox: "Ohbox shows mail from people you said yes to. History shows older mail. Both are views of your inbox.",
  phoneFoldersScreener: "Mail from people you haven’t decided about waits in Screener.",
  phoneFoldersNews: "Newsletters and things to read later.",
  phoneFoldersReceipts: "Receipts, orders and tickets.",
  phoneFoldersScreened: "Mail you screened out.",
  phoneFoldersQuarantine: "Mail marked as spam.",
  phoneFoldersOther: "Sent, Drafts, Trash, Junk and your own folders stay as they are.",

  phoneStandaloneFormTitle: "Your own mailbox",
  phoneStandaloneFormLead:
    "This phone connects to your mail server directly. Your password is stored on this phone, encrypted under a key held in its keystore, and is never sent to us.",
  phoneStandaloneAddress: "Mailbox address",
  phoneStandalonePassword: "Mailbox password",
  /** The sender name, asked at the door: optional, and what recipients see beside the address. */
  phoneStandaloneName: "Your name (optional)",
  phoneStandaloneNameHint: "Shown to the people you write to, beside your address.",
  /** Settings on a standalone phone: the name each mailbox's letters carry. */
  senderNameTitle: "Your name",
  senderNameNote: "Shown beside your address on the mail you send from this phone. Leave it empty to send with the address alone.",
  senderNameSave: "Save",
  senderNameSaved: "Saved.",
  senderNameFailed: "That didn't save. Try again.",
  /** Settings → Signatures: one text signature per mailbox, the web's `settings.signatures` words. */
  sigSettingsTitle: "Signatures",
  sigSettingsNote: "One signature per mailbox, added under the mail you write from that address. Leave it empty to sign with nothing.",
  sigSettingsOn: "Added to messages you write from this address.",
  sigSettingsOff: "No signature — messages go out as written.",
  sigSettingsRead: "Set on the install that organizes this mailbox.",
  sigSettingsMarkup: "This signature has formatting. Change it on the web or in the desktop app.",
  sigSettingsPlaceholder: "Write a signature…",
  sigSettingsField: (address: string) => `Signature: ${address}`,
  sigSettingsSave: "Save",
  sigSettingsSaving: "Saving…",
  sigSettingsRevert: "Discard changes",
  sigSettingsFailed: "That didn't save — your text is still here, try again.",
  sigSettingsLeaveAsk: "Leave without saving the signature?",
  sigSettingsLeaveKeep: "Keep editing",
  sigSettingsAsked: "Not saved here — the machine that organizes this mailbox applies it on its next pass.",
  sigSettingsRefusedUnreadable: (name: string) => `Not applied — ${name} could not read this change. Update ohmail there, then save it again.`,
  sigSettingsRefusedUnreadableUnknown: "Not applied — the install that organizes this mailbox could not read this change. Update ohmail there, then save it again.",
  sigSettingsRefusedOther: (name: string) => `Not applied — ${name} did not take this change. Save it again.`,
  sigSettingsRefusedOtherUnknown: "Not applied — the install that organizes this mailbox did not take this change. Save it again.",
  phoneStandaloneShowPassword: "Show password",
  phoneStandaloneHidePassword: "Hide password",
  phoneStandaloneAdvanced: "Server settings",
  phoneStandaloneImapHost: "Incoming server (IMAP)",
  phoneStandaloneImapPort: "IMAP port",
  /**
   * THE SWITCH AND THE PORT ARE ONE FACT, which is why this hint exists.
   *
   * `enterLocalDoor` derives `secure` from the PORT and ignores any separate flag, so a switch
   * that wrote its own value would be a control the engine does not read. Here the switch sets
   * the port and the port sets the switch — one source of truth, and the hint says so rather
   * than leaving somebody to discover that the two move together.
   */
  phoneStandaloneImapTls: "Implicit TLS",
  phoneStandaloneImapTlsHint:
    "On is port 993. Off is port 143, which upgrades with STARTTLS. Changing the port moves this switch with it.",
  phoneStandaloneSmtpHost: "Outgoing server (SMTP)",
  phoneStandaloneSmtpPort: "SMTP port",
  phoneStandaloneConnect: "Connect",
  phoneStandaloneConnecting: "Opening your mailbox…",
  /** The press beside a refusal that named a host. Only rendered where there is a field for it. */
  phoneStandaloneUseHost: (host: string) => `Use ${host}`,
  /* The probe's own two sentences, verbatim from the web catalogue — the server's answer, not
     ours. `probe_tls_hostname` / `probe_tls_hostname_suggest`. */
  probeTlsHostname: (certHost: string, expectedHost: string, protocol: string) =>
    `That server's certificate is for ${certHost}, not ${expectedHost}, so we stopped before sending the password. Check the ${protocol} host with your provider.`,
  probeTlsHostnameSuggest: (certHost: string, expectedHost: string, suggestedHost: string, protocol: string) =>
    `That server's certificate is for ${certHost}, not ${expectedHost}, so we stopped before sending the password. It answers to ${suggestedHost} — use that as the ${protocol} host.`,

  /**
   * Settings → This phone. The five state labels are the desktop's own keys and values, because
   * a person who reads "Organizing" on a laptop must not meet a second word for it here.
   */
  phoneThisPhone: "This phone",
  settingsAppearance: "Appearance",
  settingsTheme: "Theme",
  settingsMessages: "Messages",
  settingsLookScope: "Apply look to",
  settingsLookAllDevices: "All devices",
  settingsLookThisDevice: "This device",
  settingsMailboxServer: "Your server",
  settingsMailboxSynced: (when: string) => `Synced ${when}`,
  settingsMailboxMessages: (count: number, formatted: string) => count === 1 ? "1 message" : `${formatted} messages`,
  settingsAi: "AI",
  settingsDevices: "Devices",
  settingsManageDevices: "Manage account devices",
  settingsDevicesBrowser: "Opens in your browser",
  settingsDevicesFailed: "Could not open account devices. Try again.",
  settingsGeneral: "General",
  appLockSetting: "App Lock",
  appLockNote: "Require your device unlock to open the app. Widgets stay private while App Lock is on.",
  appLockOn: "On",
  appLockOff: "Off",
  appLockLocked: "App locked",
  appLockUnlock: "Unlock the app",
  appLockUnavailable: "Couldn’t verify the device unlock or save App Lock. Try again.",
  settingsNotifications: "Notifications",
  settingsMailboxes: "Mailboxes",
  settingsFolders: "Folders",
  settingsSignatures: "Signatures",
  settingsAccount: "Account",
  settingsAbout: "About ohmail",
  settingsHelp: "Help & contact",
  settingsMenuConnected: "Connected",
  settingsMenuConnecting: "Connecting",
  settingsMenuFull: "Full",
  settingsMenuMailboxCount: (count: string, limit: string) => `${count} of ${limit}`,
  settingsMenuScreenerDecided: "All decided",
  settingsMenuScreenerWaiting: (count: string) => `${count} waiting`,
  settingsMenuScreenerScreened: (count: string) => `${count} screened out`,
  settingsMenuScreenerSpam: (count: string) => `${count} in Spam`,
  settingsMenuCredits: (remaining: string) => `${remaining} credits left`,
  settingsMenuCreditsMonth: (remaining: string, total: string) => `${remaining} of ${total} this month`,
  settingsMenuCreditsTrial: (remaining: string, total: string) => `${remaining} of ${total} left`,
  settingsMenuAwayEveryone: "Everyone",
  settingsMenuAwayScreened: "People I’ve let in",
  settingsMenuNone: "None",
  phoneStateOrganizing: "Organizing",
  phoneStateStopping: "Stopping",
  /* THE STOP THE MAIL SERVER HAS NOT HONOURED, which is neither of the two above. The person
     pressed stop, this phone recorded it, and the mailbox has not confirmed — so the claim is
     still ours and "Organizing" would say the press did nothing. */
  phoneStateStopPending: "Stop pending",
  phoneStateStopPendingWhy: "A stop is already pending; waiting for the mailbox.",
  /* The desktop's `desktopStateSettingsUnreadable`, write-accurate: the block covers reads and appends. */
  phoneStateSettingsUnsynced: "Organizing, but this mailbox's settings can't be saved to or read from the mail server. ohmail keeps trying.",
  phoneStateSettingsUnsyncedCode: (code: string) =>
    `Organizing, but this mailbox's settings can't be saved to or read from the mail server (${code}). ohmail keeps trying.`,
  /* The stop waits on a copy of this phone's claim — the desktop's `stopOrganizingSiblingLapse`. */
  phoneStateStopSiblingLapse: "Another copy of this phone still holds the mailbox's claim; the stop finishes when that claim lapses.",
  /* The sixth, and the only one with no desktop twin: a computer has no start to wait through —
     its press lands on an idle mailbox. A phone's can be queued behind a stop it changed its mind
     about, and the chip has to say which of the two is happening. */
  phoneStateStarting: "Starting",
  phoneStateNotOrganized: "Nothing organizes this mailbox",
  /** The list's offer once a mailbox frees: nothing takes it over by itself, so the person is asked.
      "while ohmail is running on it", as `scheduledNotOnThisPhone`: Android organizes behind its
      notification and iPhone while the app is open, and one sentence has to be true on both. */
  phoneFreeOffer: "Nothing organizes this mailbox now. Organize it from this phone while ohmail is running on it?",
  /**
   * THE SEVENTH, AND IT IS TRANSITIONAL: this phone gave the mailbox back and has not taken it
   * again. Read as "nothing organizes it" a person is told their mail is unfiled and offered a
   * verb for something the next foreground does by itself; the fact they need is that the mailbox
   * is free RIGHT NOW, which is the whole reason the release happens on the way out.
   */
  phoneStateHandedBack: "Handed back",
  phoneStateHandedBackWhy: "Another computer can take this mailbox now.",
  phoneStateParked: "Paused while the account was closed — organizing resumes on its own",
  phoneStateReader: (name: string) => `Organized by ${name}`,
  phoneStateReaderLegacy: "Organized by another install",
  /**
   * THE NORMAL PAIRED STATE, AND THE PANEL HAD NO WORDS FOR IT. Every mailbox ohmail Cloud
   * organizes read "Nothing organizes this mailbox" on a paired phone. No machine is named
   * because none is on the wire — the server that answered is the one organizing — and the
   * server is not called "ohmail Cloud" here: this phone can be paired with a self-hosted
   * server or a desktop just as well, and a sentence that names the wrong one is the defect
   * again in a nicer font. The note says what it means, which is that nothing has to be open.
   */
  phoneStatePairedServer: "Organized by the server you paired with",
  phoneStatePairedServerWhy:
    "It organizes this mailbox whether or not ohmail is open on this phone. This phone reads it; "
    + "it moves nothing and screens nothing.",
  /**
   * AND WHAT THIS PHONE DOES INSTEAD, which the panel used to get wrong: the note under the chip was
   * the platform rule ("It organizes while its notification is shown") in EVERY state, false where
   * another machine holds the mailbox. The second clause is `mailboxes.readerReadsOnly` from the web
   * catalogue with "this phone" for "this computer" — the same promise in the same words. A phone
   * holder gets its OWN sentence and does not fall through: it changes what to expect of the mail (a
   * phone organizes only while ohmail is open), and the web makes the same split
   * (`blocked_organized_elsewhere_mobile`); `local`/`cloud` do not (the NAME already says which
   * machine). The UNNAMED pair is not an edge — a relaunch reads the stand-down off this install's own row, which remembers the kind not the holder.
   */
  phoneStateReaderWhy: (name: string) =>
    `${name} organizes this mailbox. This phone reads it; it moves nothing and screens nothing.`,
  phoneStateReaderWhyPhone: (name: string) =>
    `${name} organizes this mailbox, and a phone organizes only while ohmail is open on it. This phone reads it; it moves nothing and screens nothing.`,
  /**
   * THE TRANSITIONAL STATE, iOS ONLY. The label is the chip, the sentence the note under it. It
   * says
   * what happened, what ends it and the one thing that can end it differently; a phone that hands
   * its claim back on suspend is not a mailbox nothing organizes, and it is not organizing either.
   */
  phoneStateReaderWhyUnnamed:
    "Another install organizes this mailbox. This phone reads it; it moves nothing and screens nothing.",
  phoneStateReaderWhyUnnamedPhone:
    "Another phone organizes this mailbox, and a phone organizes only while ohmail is open on it. This phone reads it; it moves nothing and screens nothing.",
  settingsStopHere: "Stop organizing here",
  settingsStopHereWhat:
    "This phone stops filing this mailbox and goes on reading it. Your folders and everything in them stay where they are. Any install can take it over afterwards, including this one.",
  settingsStopHereConfirm: "Hand the mailbox back",
  settingsStopHereCancel: "Keep organizing",
  /**
   * THE WAY BACK. Offered only where the mailbox is read and nothing holds it — after a stop on
   * this phone, or after the machine that had it let go. One press and no confirm sheet: nothing
   * is given up and nothing is overwritten, and the stop beside it is the reversal.
   */
  settingsStartHere: "Start organizing here",
  settingsStartHereFailed:
    "This phone could not start organizing that mailbox. Nothing changed. Try again in a moment.",
  settingsStopHereFailed:
    "This phone could not hand that mailbox back, so it is still organizing it. Try again in a "
    + "moment.",
  /* WHAT A STOP LEFT OFF THE MAILBOX — `settingsLeftLine`. The stop itself went through. */
  settingsStopLeftOther:
    "This phone's settings stayed on this phone: the mailbox holds settings from a newer ohmail this one cannot read.",
  settingsStopLeftUnsaved:
    "This phone's settings could not be saved to the mailbox, so they are on this phone only.",
  /**
   * A LOOK THAT DID NOT LAND, and its own sentence rather than the one above.
   *
   * The door refuses a press it cannot check, and "could not start" would send somebody looking
   * for what went wrong on this phone. Nothing went wrong here: the mailbox could not be asked
   * whether another computer has it, and the answer is to press again. Says what could not be
   * read, not how — the folder is not a thing a person has to know about.
   */
  settingsStartHereUnreadable:
    "This phone could not read whether another computer organizes this mailbox. Nothing changed. Try again.",
  /* A START REFUSED OVER ANOTHER INSTALL'S LIVE CLAIM, with the person's agreement recorded: both
     facts, who holds it and what their next press does once it lets go. */
  settingsStartHeldConsented: (name: string) =>
    `${name} organizes this mailbox. This phone reads it, and your agreement is kept: once ${name} lets go, this phone offers the mailbox and one press takes it.`,
  /* The same refusal over a mailbox this phone organized: its claim watch takes it back, no press. */
  settingsStartHeldReturns: (name: string) =>
    `${name} organizes this mailbox. This phone reads it, and takes it back by itself once ${name} lets go, while ohmail is open on it.`,
  settingsStartHeldReturnsUnknown:
    "Another install organizes this mailbox. This phone reads it, and takes it back by itself once that install lets go, while ohmail is open on it.",
  settingsStartHeldConsentedUnknown:
    "Another install organizes this mailbox. This phone reads it, and your agreement is kept: once it lets go, this phone offers the mailbox and one press takes it.",
  /* THE GATE'S TWO REFUSALS A PERSON FIXES ON THE MAIL SERVER — the desktop row's sentences, word
     for word (`sync.blocked_meta_*`), on the strip and as the answer to a start press. */
  phoneStateMetaFolderFull:
    "Not syncing — the ohmail/_meta folder on that server holds more messages than ohmail can read. Move mail that was filed into it to another folder and leave the messages ohmail wrote (their subject starts with \"ohmail\"). ohmail starts again on its own.",
  phoneStateMetaUndeletable:
    "Not syncing — the mail server will not let ohmail remove its own messages from ohmail/_meta. Give that folder delete permission, or ask your provider. ohmail starts again on its own.",
  /* The desktop's `sync.blocked_mailbox_full`: the mailbox is at its quota at the provider. */
  phoneStateMailboxFull:
    "Not syncing — your mailbox on that mail server is full, and ohmail needs a little room there to organize it. Free up space in your provider's webmail or another mail app; ohmail starts again on its own.",
  /* The desktop's `sync.blocked_clock_off`, for this phone. */
  phoneStateClockOff:
    "Not syncing — this phone's clock is too far from the mail server's, so ohmail cannot organize this mailbox safely. Set the clock; ohmail starts again on its own.",

  /* The standalone door's own refusals. Each one names what is missing; none of them ever
     carries the password, which is not an argument any of these takes. */
  standaloneNoEngine:
    "This build cannot organize a mailbox on this phone. Connect it to a computer, a server or ohmail Cloud instead.",
  standaloneNoHost: "ohmail needs your incoming server (IMAP). Give its address.",
  /** A sender name the door or Settings cannot store: too long, or a line break inside it. */
  standaloneNameRefused: "Your name can hold up to 100 characters, on one line.",
  standaloneNoSmtpHost: "ohmail needs your outgoing server (SMTP). Give its address.",
  standaloneNoPort: "The IMAP port is a whole number from 1 to 65535.",
  standaloneNoSmtpPort: "The SMTP port is a whole number from 1 to 65535.",
  standaloneSignInRefused:
    "Your mail server would not accept that address and password. Check them and try again — nothing has been saved.",
  /* A provider whose refused sign-in says why (`authHint`): its name and its account's come from the
     provider table, never from this deck. The web's `mailboxes.probe_auth_<id>_*`, word for word. */
  standaloneAuthAppOnly: (provider: string, account: string) =>
    `${account} refused your ${account} password: ${provider} signs in only with an App Password. Turn on 2-Step `
    + "Verification, then create an App Password with any name and paste its 16 letters here, with or without the "
    + "spaces. Some work, school and Advanced Protection accounts, and accounts that sign in with security keys "
    + "only, cannot create App Passwords. Ask your administrator to allow App Passwords, or use Sign in with "
    + "Google if this server offers it.",
  standaloneAuthInvalid: (provider: string, account: string) =>
    `${account} did not accept that password. ${provider} needs an App Password, not your ${account} password: `
    + `create one and paste its 16 letters here. Changing your ${account} password ends every App Password, so a `
    + "new one is needed after that. Some work, school and Advanced Protection accounts, and accounts that sign "
    + "in with security keys only, cannot create App Passwords. Ask your administrator to allow App Passwords, or "
    + "use Sign in with Google if this server offers it.",
  standaloneAuthWebLogin: (provider: string, account: string) =>
    `${account} wants this sign-in confirmed in a web browser first. Sign in to ${provider} in a browser once, `
    + "then try again here. The password may be right.",
  standaloneAuthImapDisabled: (_provider: string, account: string) =>
    `${account} says IMAP is turned off for this account. An administrator turns it on in the ${account} Admin `
    + "console; then try again. The password may be right.",
  standaloneAuthWorkspaceBlocked: (_provider: string, account: string) =>
    `${account} refused this App Password. On a work or school ${account} account this usually means its `
    + `administrator allows only Sign in with ${account} for mail apps, or has turned App Passwords off. Check the `
    + `16 letters; if they are right, ask your administrator to allow App Passwords, or use Sign in with ${account}`
    + " if this server offers it.",
  /* The provider's note before the press, and its two links, from the table (the web's `note_<id>`). */
  standalonePasswordSteps: "Turn on 2-Step Verification, create an App Password and paste its 16 letters here.",
  standalonePasswordHelp: "Can't create an App Password?",
  standaloneAppKeyLimits: (account: string) =>
    "You can paste the letters with or without the spaces. Some work, school and Advanced Protection "
    + "accounts, and accounts that sign in with security keys only, cannot create App Passwords. Ask your "
    + `administrator to allow App Passwords, or use Sign in with ${account} if this server offers it.`,
  standaloneProviderNote: (provider: string, account: string) =>
    `${provider} needs an App Password, not your ${account} password. Turn on 2-Step Verification, create an App `
    + "Password, then paste its 16 letters here. Some work, school and Advanced Protection accounts cannot create one; ask your administrator.",
  standaloneProviderHelpLink: (account: string) => `${account} App Passwords`,
  standalonePrereqLink: "Turn on 2-Step Verification",
  standaloneNoEncryption:
    "Your mail server offers no encrypted connection on that port, and ohmail will not send your password in the clear. Try port 993 in Server settings.",
  /* A refused certificate in the desktop's own words (`mailbox-service.ts`), by why where the phone
     could tell; the first is the generic one. None takes an argument, so none carries the password. */
  standaloneCertificateRefused:
    "That mail server's certificate was refused, so we stopped before sending the password. Check the IMAP host, and whether the port expects TLS.",
  standaloneCertificateUntrusted:
    "That mail server's certificate is not issued by a trusted authority, so we stopped before sending the password. Ask whoever runs the server to install a certificate from a public authority.",
  standaloneCertificateName:
    "That mail server's certificate does not match the host you entered, so we stopped before sending the password. Check the IMAP host with your provider.",
  standaloneCertificateExpired:
    "That mail server's certificate has expired, so we stopped before sending the password. Ask whoever runs the server to renew it.",
  standaloneCertificateNotYetValid:
    "That mail server's certificate is not valid yet, so we stopped before sending the password. Check with whoever runs the server.",
  /* The incoming server Connect could not sign in to: the address and port, never the password. */
  standaloneImapUnreachable:
    "ohmail could not reach your incoming server (IMAP) at that address and port. Check both and try again — nothing has been saved.",
  /* The outgoing server is dialled at Connect too, and each of its three answers names it. */
  standaloneSmtpSignInRefused:
    "Your outgoing server (SMTP) would not accept that address and password. Check it and try again — nothing has been saved.",
  standaloneSmtpNoEncryption:
    "Your outgoing server (SMTP) offers no encrypted connection on that port, and ohmail will not send your password in the clear. Try port 465 or 587.",
  standaloneSmtpUnreachable:
    "ohmail could not reach your outgoing server (SMTP) at that address and port. Check both and try again — nothing has been saved.",
  /* The outgoing server's certificate; untrusted, expired and not yet valid share the incoming server's sentences. */
  standaloneSmtpCertificateRefused:
    "The certificate of your outgoing server (SMTP) was refused, so we stopped before sending the password. Check the SMTP host, and whether the port expects TLS.",
  standaloneSmtpCertificateName:
    "The certificate of your outgoing server (SMTP) does not match the host you entered, so we stopped before sending the password. Check the SMTP host with your provider.",
  /* A STARTTLS upgrade the server offered and that went wrong: not a server without encryption. */
  standaloneStarttlsInjected:
    "Your mail server sent unexpected data while the connection was switching to encryption, so we stopped before sending the password. Something on this network may be interfering: try another network, or port 993.",
  standaloneStarttlsTimeout:
    "Switching the connection to your mail server to encryption did not finish in time, so we stopped before sending the password. Try again, or use port 993.",
  standaloneStarttlsFailed:
    "Switching the connection to your mail server to encryption failed, so we stopped before sending the password. Try again, or use port 993.",
  standaloneOffline:
    "This phone has no network, so ohmail could not reach your mail server. Try again once it is back — nothing has been saved.",
  standaloneRefused: (detail: string) =>
    `Opening the mailbox stopped: ${detail}`,
  /* The relaunch's own three, and each one names a different absence: nothing sealed, a mailbox
     that is not the one on the row, and a keystore that would not record the mailbox at all. */
  standaloneNoSealedCredential:
    "Nothing is stored on this phone to open that mailbox with. Take the door again and give the mailbox's password.",
  standaloneOtherMailbox:
    "The mailbox on this phone is not the one this entry names. Forget this entry and open the mailbox again.",
  standaloneNotStored: (detail: string) =>
    `This phone could not record the mailbox it just opened: ${detail}. It was closed again and `
    + "nothing was kept — try Connect once more.",
  standaloneAlreadyOpen:
    "This phone already has a mailbox open. Forget it in Servers before opening another one.",
  /* A relaunch over a store an earlier version filled with two mailboxes' mail: neither is opened as this one. */
  standaloneSeveralMailboxes:
    "This phone holds the mail of more than one mailbox, so nothing was opened and nothing was deleted. "
    + "Use Stop and remove in Servers, then open your mailbox again.",
  /* The removal belt's two. A removal that was interrupted is finished before anything opens,
     and neither sentence names the mailbox that was removed — the record carries an id only. */
  standaloneMailboxRemoved:
    "That mailbox was removed from this phone, and the last of it has just been deleted. Open a mailbox again to start.",
  standaloneRemovalUnfinished: (detail: string) =>
    `A mailbox you removed is still partly on this phone (${detail}), so ohmail will not open `
    + "another one over it. Restart ohmail to finish the deletion.",
  /* The consent press (`net/mailboxes.ts#organizeHere`). Each one names what the mailbox answered;
     none of them claims the phone is organizing, because on these arms it is not. */
  organizeHereUnreachable: (detail: string) =>
    `ohmail could not ask to organize this mailbox: ${detail}`,
  organizeHereUnreadable:
    "The answer to organizing this mailbox could not be read, so nothing was recorded. Pull to refresh to ask again.",
  organizeHereDisconnected:
    "This mailbox is turned off, so ohmail is not filing it. Connect it again and ohmail will take it from there.",
  /* A LOOK THAT DID NOT LAND, and its own sentence rather than the numbered one below. The door
     answers 503 where it could not see whether anybody holds the mailbox, which on the first
     press is usually a launch still dialling — so this names the likely cause and the one thing
     to do, and claims nothing about another machine, which is the answer the door withheld. */
  organizeHereStillLooking:
    "ohmail could not check whether another computer has this mailbox — it may still be connecting. Nothing was recorded; try again in a moment.",
  organizeHereRefused: (status: number) =>
    `Organizing this mailbox was refused (${status}). Another machine may hold it — check what organizes it in Settings.`,
  /* A START THAT DID NOT FINISH STARTING, said as the state it leaves. The phone claimed the
     mailbox, could not finish, gave the claim back and tried again; past that the honest sentence
     names what stopped it, says the mailbox is free — so somebody's other computer can take it —
     and says when this phone asks again. It never claims the phone is organizing, because it is not. */
  organizeStartFailed: (detail: string) =>
    `Organizing did not start: ${detail}. This phone gave the mailbox back, so another computer can `
    + "take it, and it tries again the next time you open ohmail.",

  /* --------------------------------------------------- servers & pairing */

  serversTitle: "Servers",
  serversRow: "Connect to a server",
  serversNote:
    "Pair this phone with the computer or server that holds your mail. Pairing is a QR code or a short-lived token, and no password is typed for it.",
  serversActive: "Connected",
  serversProfiles: "Paired servers",
  /* The phone's own row in the list. It names what the row IS and promises nothing about what is
     happening right now: this phone files this mailbox only while the app is running, which the
     limitations screen and the Settings line both state, and a subtitle that said otherwise would
     be the overstatement `no-host-census.test.ts` §4 refuses. */
  serversOrganizedHere: "The mailbox this phone opened itself.",
  serversStopHere: "Stop and remove",
  /* Removing this phone's own mailbox deletes its store, and unsent drafts are on
     no server — so the press names them and asks; `Unknown` where the count cannot be read. */
  serversStopHereDrafts: (n: number) => n === 1
    ? "Removing it deletes the unsent draft on this phone. No mail server has it."
    : `Removing it deletes the ${n} unsent drafts on this phone. No mail server has them.`,
  serversStopHereDraftsUnknown: "Removing it deletes any unsent drafts on this phone. No mail server has them.",
  serversStopHereKeep: "Keep the mailbox",
  serversStopHereDelete: "Remove and delete drafts",
  /* Settings changed here that the mailbox does not have yet: removing deletes the store they are in. */
  serversStopHereSettingsAnswer:
    "Settings you changed on this phone are not in the mailbox yet: they wait for your answer to the settings question above your mail. Answer it first, or removing deletes them.",
  serversStopHereSettingsNewer:
    "Settings you changed on this phone are not in the mailbox: a newer ohmail saved the mailbox's settings. Update ohmail first, or removing deletes them.",
  serversStopHereSettingsUnknown: "Removing it may delete settings you changed on this phone that are not in the mailbox yet.",
  serversStopHereSettingsUnsaved:
    "Settings you changed on this phone could not be saved to the mailbox, so nothing was removed. Removing it now deletes them.",
  serversStopHereAnyway: "Remove anyway",
  serversForget: "Forget",
  // CLAIMS ARE CONTRACTS. This sentence used to stop at "removes the pairing", and that was the
  // whole truth: forget closed a database handle and left the mail on the phone for ever. Now it
  // deletes the copied mail as well and reads the database back to check, so the promise is one
  // the code keeps — and `serversForgetFailed` is what gets said on the launch where it cannot.
  serversForgetNote:
    "Forgetting deletes the pairing and the mail this phone had copied. The server's Devices list can revoke it there too. Removing a mailbox on the server itself can also erase ohmail's copy of its mail.",
  /* THE SAME NOTE WHERE THERE IS NO SERVER — a list holding only this phone's own mailbox has no
     Devices pane, so naming one is an instruction nobody can follow. */
  serversForgetNoteHere:
    "Removing it hands the mailbox back, stops ohmail from filing it here, and deletes the mail this phone had copied. The mailbox on your mail server is untouched.",
  /** A take-back that did not fully land says what remains and what will happen next. */
  serversForgetFailed: (reason: string) => reason,
  serversSignOutPending: "Sign-out needs your attention",
  serversSignOutDevice: (origin: string, label: string, id: string) =>
    `On ${origin}, open Settings → Devices and revoke “${label}” with device ID ${id} if it’s still listed.`,
  serversSignOutById: (origin: string, id: string) =>
    `On ${origin}, open Settings → Devices and revoke the device with ID ${id} if it’s still listed.`,
  serversSignOutLegacy: (origin: string) =>
    `Sign in again on this phone to the same account on ${origin}. If you can’t confirm the old session ended, change your password in Settings → Account on the web to end the other sessions. If a computer hosts this server, open Settings → Devices in ohmail on that computer and remove the old pairing. If you can’t identify it, remove all phone pairings there.`,
  serversSignOutRecovery: (origin: string) =>
    `On ${origin}, change your password in Settings → Account on the web to end the other sessions. If a computer hosts this server, open Settings → Devices in ohmail on that computer and remove the old pairing. If you can’t identify it, remove all phone pairings there.`,
  serversSignOutDone: "I checked Devices",
  serversEmpty: "No pairings yet.",
  /**
   * THE FRESH INSTALL WHOSE PURGE WAS REFUSED — a state with no good outcome, said plainly.
   *
   * The container is new, so these pairings belong to an installation that no longer exists,
   * and the keystore would not give them up. Opening them anyway is the exact no-ceremony
   * reinstall the install-generation marker exists to stop, so the app does not: it refuses,
   * says why, and names the revoke, which is the one remedy that does not depend on this phone.
   */
  /**
   * THE MARKER COULD NOT BE READ. Its own sentence, because the remedy is different: nothing is
   * wrong with the pairings and nothing has been deleted — the app simply cannot tell whether
   * this is the install that stored them, and on iOS the keychain outlives an uninstall, so
   * using them anyway is exactly the reinstall the check exists to stop.
   */
  serversInstallUnknown: (detail: string) =>
    "ohmail could not check whether this is the same installation that stored your sign-ins "
    + `(${detail}), so it has not opened them — and it has not removed them either. Restart the `
    + "app to try again.",
  serversPurgeRefused: (detail: string) =>
    "This phone is still holding sign-ins from an earlier installation of ohmail, and it would "
    + `not let go of them (${detail}). ohmail will not open them. Revoke this device from your `
    + "server's Devices list, then restart the app.",

  /*
   * THE THREE CHOICES ARE THE THREE DOORS NOW — `door*` above, one deck for the first-run screen
   * and the Servers screen alike. The old `choice*` keys said less and said one thing wrong: the
   * managed card's note named the address (`ohmail.app`) where the door names the machine that
   * does the organizing, which is the question the chooser actually asks.
   */

  askAddress: "Server address",
  askAddressHint: "The https address the desktop app shows under Settings \u2192 Devices",
  askGo: "Check this address",
  askChecking: "Asking the server what it is…",
  stepScan: "Scan its QR",
  stepManual: "Enter a pairing token",
  stepPairOffered: (flavor: string) => `This is an ohmail server (${flavor}) and it pairs devices.`,
  /**
   * A managed-flavor server that says it does not pair. The descriptor decides, so this
   * sentence reports what the descriptor said and promises nothing about the future — a
   * roadmap promise is the worst kind to leave in a copy deck. Against the live hosted
   * service it never renders: measured 2026-09-01, `GET /hello` answers
   * `features.pairing: true`, so the picker offers the pair step.
   */
  managedDeferred:
    "ohmail.app is not offering device pairing right now — its own descriptor says so. Nothing to do here today.",
  noPairing: "This server does not offer device pairing.",
  notOhmail: "That address answers, but not as an ohmail server.",
  /**
   * A DIAL THAT REACHED NOTHING, AND THE WORDS AFTER THE FULL STOP ARE OURS.
   *
   * This took the transport's own text and rendered it verbatim, so a mistyped address answered
   * "Could not reach that address. Error: fetch failed: java.net.UnknownHostException: Unable to
   * resolve host …" — the same defect `notEncrypted` below was written against, left standing on
   * the arm beside it. The cause is classified by shape (`unreachableClause`) into one of the
   * three clauses under this, and an unclassified one ends here: a class we cannot name is worth
   * no words, and never the platform's.
   */
  unreachable: "Could not reach that address.",
  unreachableWhy: (clause: string) => `Could not reach that address. ${clause}`,
  unreachableDns: "That name did not resolve — check the address for a typo.",
  unreachableRefused: "The address resolved and nothing is listening on that port.",
  unreachableTimeout: "It did not answer in time.",
  /**
   * AN ADDRESS THAT ANSWERED, AND NOT WITH TLS — see `isNotTls`, which decides it.
   *
   * "Could not reach that address" followed by `javax.net.ssl.SSLException: Unable to parse TLS
   * packet header` is two wrong things at once: the address WAS reached, and the words after the
   * full stop are the platform's, not anybody's. The usual cause is named and not asserted,
   * because iOS's own wording for this does not distinguish it from a cipher mismatch.
   */
  notEncrypted:
    "ohmail could not open an encrypted connection to that address, so it sent nothing. The "
    + "usual reason is a server answering plain http on the port you typed — ohmail only "
    + "pairs over https.",

  scanTitle: "Scan the pairing QR",
  scanHint: "Point the camera at the QR your computer or server shows.",
  scanBadCode: "Not an ohmail pairing code. The QR is on the Devices screen.",
  scanCameraOff: "Camera access is off, so there is nothing to scan with.",
  scanAllow: "Allow the camera",
  scanManual: "Enter it by hand",
  scanDevices: "Settings › Devices",
  scanAgain: "Scan again",

  /* ── THE CONFIRMATION BEFORE A CODE IS SPENT ───────────────────────────────────────────────
     A QR is a string nobody can read. Every shipped release has said, in the desktop's own
     Devices pane, that "a device pairing over your network shows these characters before it
     pairs" — and the phone showed nothing and paired on the scan, which made that sentence
     false. These are the screen that makes it true. `net/pairing.ts#PairAdmission` holds the
     reasoning; the key is rendered from `shortPin`, the SAME twelve characters the desktop
     draws, because two ends of a comparison computed by two rules compare nothing. */
  pairConfirmTitle: "Pair this phone?",
  pairConfirmLead:
    "A code cannot be read by eye, so check what answered before it is spent.",
  pairConfirmWhatLabel: "What answered",
  /* THE DOOR'S OWN WORD ABOUT ITSELF, read over the connection this pairing will use — never a
     name carried in the code. A "display name" in the QR would let a hostile code label a
     stranger's server "MacBook Pro" on the one screen built to catch it. The default arm is the
     flavor verbatim: a server this build has never heard of is named, not guessed at. */
  pairConfirmWhat: (flavor: string) =>
    flavor === "local" || flavor === "desktop-host"
      ? "The ohmail app on a computer"
      : flavor === "selfhost"
        ? "An ohmail server"
        : flavor === "managed"
          ? "The hosted ohmail service"
          : `An ohmail server (${flavor})`,
  pairConfirmAddressLabel: "Address",
  pairConfirmKeyLabel: "Its key",
  pairConfirmKeyWhy:
    "The same characters as under Settings \u2192 Devices there. If they differ, something else "
    + "is answering for that computer \u2014 do not pair.",
  /* NO KEY ROW WITHOUT A KEY. The desktop pane keeps the same rule for the same reason: a row
     inviting a comparison against a value nothing shows is a check that cannot be performed. */
  pairConfirmNoKeyWhy:
    "This address carries a certificate your phone checks on its own, so there is no key to "
    + "compare by eye.",
  pairConfirmGo: "Pair",
  pairConfirmCancel: "Do not pair",

  /* The Freshness Contract's label (INSTANT-ARCH §6.6): content over a stale mirror says how
     old it is, quietly, until a drain settles. `time` arrives sentence-ready from the world
     layer ("Fri 09:00", the reader's zone). Two forms because "catching up" is an ACTIVITY
     claim: with the last round failed and nothing scheduled (the runner stops; a pull or the
     next foreground drain retries), the age is stated alone — the failure sentence is the
     skeleton's and the Servers screen's, not this line's to repeat. */
  staleAsOf: (time: string) => `As of ${time} · catching up`,
  staleAsOfIdle: (time: string) => `As of ${time}`,

  /* THE CONNECTION IS GONE, and it outranks the freshness label above rather than sitting
     beside it: a lost link is WHY the mirror is stale, and two lines would say one thing twice.
     The first is the honest state while the engine re-dials (the phone ladder is
     5/15/30/60 s, its last step repeating); the second replaces it once the outage passes five
     minutes, because by then "Reconnecting…" is a promise nobody should keep waiting on.
     `time` arrives sentence-ready from the world layer, like the stale label's. */
  connectionLost: "Connection lost. Reconnecting…",
  connectionNeedsPassword: "This mailbox needs its password again. Enter it to start syncing.",
  connectionGoneSince: (time: string) => `Couldn't reconnect since ${time}`,
  /* THE LINK IS UP AND THE MAIL HAS STOPPED: messages kept failing to save on this phone, so the
     engine stopped setting them aside and waits. The mail is on the server, untouched. */
  connectionMailHeld: "New mail could not be saved on this phone. Your mail is still on your server.",

  /* THE PHONE HAS NO NETWORK — read from the platform (`net/network-door.ts`), never inferred from
     a failed request. It outranks both lines above: no network is WHY the link is gone and the
     mirror stale. The top line and a pull say the first; search and History say the second. */
  networkOffline: "This phone has no network. ohmail catches up when it is back.",
  networkOfflineHeld: "This phone has no network — showing the recent mail it holds.",

  /* NEW MAIL IS LATE — the server this phone is paired with answers and says it is not fetching
     (`MailboxDTO.fetching`). One calm strip over the Ohbox, a pull's answer and the mailbox's note
     in Settings; `ui/late-lines.ts` chooses among whole sentences. Per who checks the mailboxes:
     ohmail Cloud, or a server somebody runs, which is never called Cloud and whose lateness is not
     "on us". */
  latePhoneCloud: (since: string) => `ohmail Cloud has not checked since ${since}.`,
  latePhoneServer: (since: string) => `Your ohmail server has not checked since ${since}.`,
  quotaTitle: "The sending mailbox is full",
  quotaWaiting: "Sent copies wait until your mail server has room.",
  quotaMailboxes: "Mailboxes",
  quotaNotNow: "Not now",
  serviceUpdating: "ohmail is updating. New mail arrives in a few minutes.",
  serviceCatchingUpCloud: "ohmail Cloud is catching up. New mail arrives a little later.",
  serviceCatchingUpServer: "Your ohmail server is catching up. New mail arrives a little later.",
  serviceDelayedCloud: (time: string) => `ohmail Cloud is delayed since ${time}. We are on it.`,
  serviceDelayedServer: (time: string) => `Your ohmail server is delayed since ${time}.`,
  lateCloudSince: (time: string) => `ohmail Cloud hasn’t checked mail since ${time}`,
  lateServerSince: (time: string) => `Your server hasn’t checked mail since ${time}`,
  lateMailboxAuth: "The mail server refused the sign-in",
  lateMailboxStorage: "Mailbox storage refused the sync",
  lateMailboxTls: "The secure connection to the mail server failed",
  lateMailboxTimeout: "The mail server did not respond in time",
  lateMailboxDown: "Mail server unreachable",
  lateMailboxOther: "Mail could not sync",
  lateMailboxTitle: (mailbox: string, reason: string) => `${mailbox}: ${reason}`,
  lateSince: (time: string) => `since ${time}`,
  lateHide: "Hide",
  lateTitle: "New mail is late.",
  lateTitleDays: (days: number) => (days === 1 ? "New mail is a day late." : `New mail is ${days} days late.`),
  lateLineCloud: (since: string) => `ohmail Cloud has not checked since ${since}. Nothing is lost, and it arrives as soon as checking runs again.`,
  lateLineCloudNoTime: "ohmail Cloud is not checking right now. Nothing is lost, and it arrives as soon as checking runs again.",
  lateLineCloudDay: (since: string) => `ohmail Cloud has not checked since ${since}, and that is on us. Nothing is lost, and it arrives as soon as checking runs again.`,
  lateLineServer: (since: string) => `Your ohmail server has not checked since ${since}. Nothing is lost, and it arrives as soon as checking runs again.`,
  lateLineServerNoTime: "Your ohmail server is not checking right now. Nothing is lost, and it arrives as soon as checking runs again.",
  pullBehind: "Not now, checking resumes by itself",
  pullBehindServer: "Not now, checking resumes by itself",
  notCheckedNoteCloud: (since: string) => `ohmail Cloud has not checked this mailbox since ${since}. Nothing is lost, and its mail arrives as soon as checking runs again.`,
  notCheckedNoteCloudNoTime: "ohmail Cloud is not checking this mailbox right now. Nothing is lost, and its mail arrives as soon as checking runs again.",
  notCheckedNoteServer: (since: string) => `Your ohmail server has not checked this mailbox since ${since}. Nothing is lost, and its mail arrives as soon as checking runs again.`,
  notCheckedNoteServerNoTime: "Your ohmail server is not checking this mailbox right now. Nothing is lost, and its mail arrives as soon as checking runs again.",

  /* NOTHING HAS BEEN READ FROM THIS MAILBOX, and that is a different fact from the two above —
     both are true at once and both are shown. It deliberately makes NO claim about the link: a
     server that signs you in and then refuses to hand over the mail leaves the connection dead by
     the engine's reckoning and the mailbox reachable in fact, and a sentence that picked one of
     those would be false in the other direction. `yet` is the whole of the promise: the engine
     keeps asking, and a mailbox that later reads stops saying this. */
  firstSyncNothingReadable: "Nothing could be read from this mailbox yet.",
  /* A FIRST SYNC STILL RUNNING, said where Connect lands: the mailbox opens at its first page. */
  firstSyncReading: "Reading your mailbox for the first time — the rest of your mail arrives here as it is read.",
  /* MESSAGES THIS PHONE SET ASIDE: it could not read them and moved on, so they are not in the
     list. A count only, never an address or a subject; said until a re-read takes them in. No
     claim about the server: the message or its folder may since have gone from it. */
  connectionSetAside: (n: number) => n === 1
    ? "One message could not be read and was set aside."
    : `${n} messages could not be read and were set aside.`,

  /* WHERE A BUDGETED FIRST SYNC IS CONTINUING — the browser strip says the same thing beside its
     count (`sync.importingContinuesAt`). A first sync of a large mailbox runs in bounded passes:
     the mirror fills in steps, and between them nothing was said at all. The folder is the
     person's own, spelt as their server spells it. */
  firstSyncContinuesAt: (folder: string) => `First sync continues at ${folder}`,

  pairingBusy: "Pairing…",
  pairedOk: "Paired. Syncing your mail.",

  /* --------------------------------------------------------------- connect */

  connectTitle: "Pair by hand",
  connectNote:
    "Type the server address and the pairing token shown beside its QR — or paste the whole pairing link into the token field.",
  connectOrigin: "Server address",
  /**
   * NOT "or plain http on your own network" any more, and that sentence was the app's own copy
   * contradicting its own manifest: a release build permits no cleartext, so the half of the hint
   * that offered it described something the app refuses before opening a socket. A same-network
   * address also needs the key fingerprint that only the scanned code carries, which is why this
   * hint points at the code rather than at the field.
   */
  connectOriginHint: "The https address the desktop app shows under Settings \u2192 Devices. For a computer on your own network, scan its code instead \u2014 the address alone is not enough.",
  connectToken: "Pairing token",
  connectGo: "Pair",
  connectBooting: "Opening the on-device mirror…",
  /* THE ENGINE STORE'S UPGRADE ON A RELAUNCH, counted as the desktop counts it: shown only where
     more than one entry is owed on a store that is not new, the second line after five seconds. */
  bootMigrating: BOOT_MIGRATING,
  bootMigratingOf: (applied: number, total: number) => `${BOOT_MIGRATING} (${applied} of ${total})`,
  bootMigratingSlow: "This can take several minutes on a large mailbox.",
  connectRefusedTitle: "Refused",
  connectSyncing: "Syncing…",
  connectSyncNow: "Sync now",
  connectDisconnect: "Disconnect",
  connectMirrored: (n: number) => `${n} message${n === 1 ? "" : "s"} on this device`,
  /**
   * A failed handshake is not a failed network. A raw SSLHandshakeException dump is unreadable
   * and indistinguishable from bad wifi; a person whose desktop key genuinely changed must be
   * told that. So a pin failure gets the pin sentence and everything else keeps its detail;
   * `isPinFailure` matches by shape (wording differs across Android versions), and a missed
   * match degrades to the old line — wrong, but not misleading. The pinned half is gated on the
   * profile actually holding a pin: on a pinless pairing the same shape means the certificate
   * is not trusted, and the self-hoster gets the certificate sentence. `pinned` is required, no
   * default — the two answers name different remedies on different screens.
   */
  /**
   * WHAT TO SHOW WHEN A PAIRED COMPUTER PRESENTS A KEY THIS PHONE DID NOT AGREE TO.
   *
   * It lived in `net/host-pinning.ts` as `PIN_CHANGED_SENTENCE` and moved here with the second
   * language, because it is copy and copy is translated: leaving it beside the regex that
   * recognises a handshake failure would have made it the one refusal sentence on the phone that
   * could not be German. The regex stayed there — it matches a platform's own error text and has
   * no language of its own.
   */
  pinChanged: PIN_CHANGED,
  /**
   * THE OTHER HALF OF A FAILED HANDSHAKE, and a different event from {@link pinChanged}: this
   * phone had agreed to no key for that address, so nothing CHANGED — the code named one
   * identity and the machine answering presented another. The two were one sentence, and it
   * told the victim of a substituted address that their own computer had been re-keyed and to
   * pair again with a fresh code, which is how somebody walks into it a second time.
   */
  pairKeyMismatch:
    "The pairing code names one computer, and something else answered at that address \u2014 so "
    + "ohmail stopped before sending anything. Nothing on this phone changed. Open Settings \u2192 "
    + "Devices on the computer you meant to pair with and scan the code it shows; if that is where "
    + "this code came from, something on your network is answering in its place.",
  connectSyncFailed: (detail: string, pinned: boolean) =>
    isPinFailure(detail)
      ? pinned
        ? `Sync stopped. ${PIN_CHANGED}`
        : "Sync stopped. This phone would not accept the certificate at that address, so it did "
          + "not send anything. The server needs an https certificate from an authority this phone "
          + "already trusts — see the note on the “Your own server” door."
      : `Sync failed — the mirror keeps what it has. ${detail}`,

  /* ------------------------------------------- transport & pairing refusals */

  /*
   * The sentences the network layer hands back. These were literals inside `net/pairing.ts`,
   * `net/server-base.ts` and `net/connection.tsx`, and every one reaches a screen (a `refused`
   * outcome's `reason` renders under {@link connectRefusedTitle}, an unreachable one through
   * {@link unreachable}) — the largest body of user-visible prose that could not be translated,
   * so they moved here verbatim and those modules read `Copy` like every screen does. The
   * modules keep their developer messages: a `throw new Error(…)` about a programming fault is
   * never rendered. `test/copy-census.test.ts` draws that line and names it.
   */

  /** A plain-http address, refused before a socket opens. */
  admitCleartext:
    "That address is a plain, unencrypted connection, and ohmail will not send your mail "
    + "over one. A desktop running ohmail serves a secure address — open Settings → Devices "
    + "there and use the code it shows.",
  /** A same-network address whose code carried no key fingerprint. */
  admitNoPin:
    "That pairing code does not carry this computer's identity, so ohmail cannot tell its "
    + "connection apart from anything else on your network. Mint a fresh code from the "
    + "desktop app's Settings → Devices and scan that.",
  /** The platform has no pinning half — today, iOS. The remedy that works on both is named. */
  admitCannotPin:
    "Pairing with a computer on your own network is not available in this build of the "
    + "ohmail app yet. Use the Tailscale address from that computer's Settings → Devices "
    + "instead — it works on every platform.",
  admitPinNotStored:
    "ohmail could not record this computer's identity on this phone, so it stopped "
    + "rather than connecting without it.",
  /**
   * A PINNED CODE FOR A NAMED ADDRESS. The desktop composes a key into a pairing code only for
   * its same-network address, so a code carrying one for a named address is either a mistake or
   * somebody else's code. The key cannot be checked there — the address has a certificate of its
   * own — and showing an unchecked key beside "compare these characters" is the one outcome that
   * cannot be made honest, so the code is refused instead.
   */
  admitPinUnenforceable:
    "This pairing code carries a key, but the address in it is a named one whose certificate "
    + "this phone checks for itself \u2014 so the key cannot be checked and ohmail will not "
    + "show it as if it had been. Use the code shown on the computer or server you mean to pair "
    + "with.",

  pairBadAddress: (origin: string) => `not a server address: "${origin}"`,
  pairEmptyToken: "the pairing code is empty",
  /** A `/hello` that answered with a status rather than a descriptor. Rides `unreachable`'s detail. */
  helloStatus: (status: number) => `the server answered ${status}`,
  /* The same dial from the pairing probe, and the same rule — see `unreachable`. */
  pairUnreachable: "could not reach that server",
  pairUnreachableWhy: (clause: string) => `could not reach that server. ${clause}`,
  pairNotOhmail: "that address answers, but not as an ohmail server",
  pairManagedDeferred: "ohmail.app is not offering device pairing right now — its own descriptor says so",
  pairNoPairing: "this server does not offer device pairing",
  /** The keystore refused the pairing AFTER a session was opened — two arms, two remedies. */
  pairNotStoredClosed: (detail: string) =>
    `this phone could not store the pairing (${detail}) — the session was closed; mint a fresh code and try again`,
  pairNotStoredOpen: (detail: string) =>
    `this phone could not store the pairing (${detail}), and the server could not be `
    + "reached to close the session it had just opened — revoke this device from its Devices "
    + "list, then mint a fresh code and try again",
  /**
   * ONE SENTENCE FOR A PAIRING THAT ENDED, wherever it ended and however the server said so.
   * Three spellings shipped — the refused token, the swept family, the pane's own line — and a
   * person holding two phones was told a different thing on each for one cause, none of them
   * saying what to do. The CAUSE is a maintainer's fact and goes to the log; what a person needs
   * is that they are signed out here and that one scan puts it back.
   */
  pairEnded:
    "This phone was signed out because its pairing ended on the server. Pair this phone again.",
  /** The verb beside it, the same word at every site that shows that sentence. */
  pairAgain: "Pair again",
  /* THE ACCOUNT WAS DELETED — not a pairing that ended: there is nothing to pair with again, and
     the phone has already dropped the account's copy of the mail (`net/connection.tsx`). */
  accountErased:
    "This ohmail account was deleted, so its copy of your mail is gone from this phone. The mail "
    + "on your mail server is untouched.",
  /*
   * FOUR MORE REDEEM-TIME REFUSALS. They sat inside `net/pairing.ts` behind a stretch of the file
   * the census could not see, and the second of them is the one a phone actually rendered under a
   * German "Abgelehnt" heading — found on a device, which is why the census now tokenizes rather
   * than stripping comments line by line.
   */
  pairRedeemUnreachable: "could not reach that server to redeem the pairing",
  pairCodeRejected: "that pairing code was not accepted — mint a fresh one and scan again",
  calendarQueuePending: "Sync your calendar edits before forgetting this server.",
  calendarQueueUnknown: "The phone could not check for unsynced calendar edits. Try forgetting this server again.",
  calendarServerUnavailable: "This server does not support calendar sync for ohcal.",
  pairNoAccountName:
    "paired, but the server could not name the account this pairing opens — once it holds mail, "
    + "mint a fresh code and pair again",
  pairOwedDeletion: (detail: string) =>
    "This phone still owes a deletion for that mailbox's copied mail and could not carry "
    + `it out (${detail}). Restart ohmail so it can finish, then pair again with a fresh code.`,
  notPairedHere: "that server is no longer paired on this phone",
  pairingsUnreadable: (detail: string) =>
    `could not read this phone's stored pairings — ${detail}`,

  /** Forgetting a server: what remains, and what to do about it. */
  forgetCannotStart: (detail: string) =>
    `This phone could not start forgetting that server (${detail}). Restart ohmail so `
    + "it can finish the deletions it already owes, then try again.",
  forgetKeystoreRefused: (detail: string) =>
    `This phone would not let go of the pairing (${detail}). `
    + "Revoke this device from the server's Devices list, which ends the session wherever it is held.",
  calendarCopyRemains:
    "The calendar this phone copied could not be removed yet. ohmail will try again the next time it starts.",
  forgetMailRemains: (detail: string) =>
    "The pairing is removed, but the mail this phone had copied could not be deleted "
    + `(${detail}). ohmail will try again the next time it starts.`,
  forgetEngineRemains: (detail: string) =>
    "The mailbox on this phone could not be removed: its mail, or the key to its stored password, "
    + `is still here (${detail}). Nothing else was touched — restart ohmail, which finishes the `
    + "deletion before it opens anything.",
  forgetServerUnreachable:
    "The pairing and the mail this phone had copied are gone. The server could not be reached to "
    + "end the session, so it may still count this phone as connected — revoke this device from its "
    + "Devices list to finish.",
  /** The server had already ended the pairing (a Devices revoke, or a token it refused). */
  forgetServerEnded:
    "The pairing and the mail this phone had copied are gone. The server had already ended this "
    + "phone's session, so there was nothing left to sign out. If its Devices list still shows "
    + "this phone, remove it there.",
  /** The server was out of reach, and the sign-out is kept for the next time it is not. */
  forgetServerOwed:
    "The pairing and the mail this phone had copied are gone. The server hasn’t confirmed sign-out. "
    + "This phone will retry. You can also revoke this device from the server’s Devices list.",
  forgetClaimStands: (minutes: number) =>
    "The mailbox and its mail are gone from this phone. Its claim on the mailbox could not be "
    + `given back, so another machine can take the mailbox in about ${minutes} minutes.`,
  forgetStillPending:
    "This server is still being forgotten on this phone — ohmail could not remove its "
    + "sign-in yet. Restart the app to let it finish, or revoke this device from the server's "
    + "Devices list.",

  /** The address field's own refusals, before any request is made. */
  baseAddressMissing: "Your server's address is missing.",
  baseNeedsTheCode:
    "That is a numeric address on a network, and no certificate authority can vouch for one — "
    + "so ohmail can only trust it through the code your computer shows. Open Settings → "
    + "Devices there and scan that instead.",
  signInExpired: "This sign-in request expired. Start again.",
  signInDenied: "The sign-in request was declined.",
  signInUnreachable: "Could not reach the server. Check your connection and try again.",
  signInNotOffered: "This server does not support signing in from the phone’s browser.",
  signInRateLimited: "Too many sign-in attempts. Try again later.",
  signInRefused: "Could not finish signing in. Start again.",
  signInNoBrowser: "Could not open the sign-in browser.",
  signInWrongServer: (host: string) => `The sign-in page must stay on ${host}.`,
  signInCancelled: "The sign-in was cancelled.",
  baseCleartext:
    "That is a plain, unencrypted address, and ohmail will not send your mail over one. "
    + "Give the https address you open ohmail at in a browser.",
  baseNotAnAddress:
    "That does not look like a server address. Give the address you open ohmail at in a "
    + "browser — for example https://ohmail.example.com — with nothing after the host.",

  /** Finding the mail API: four outcomes, four sentences, each true of exactly its own state. */
  baseApiUnreachable: (detail: string) =>
    `could not reach that server to find its mail API — ${detail}`,
  baseApiStopped:
    "That server started answering and then stopped, so ohmail stopped waiting. If you run "
    + "it, check that its proxy is passing requests through to the ohmail API.",
  baseApiTimeout:
    "That server did not answer in time, so ohmail stopped waiting. That may be the network "
    + "between this phone and it, or a route on the server that never replies.",
  baseApiMixed: (detail: string) =>
    "One of the two addresses ohmail tried answered and was not its mail API, and the other "
    + `could not be reached — ${detail}. If you run this server, check that it `
    + "is passing /api through to the ohmail API.",
  baseApiNotFound:
    "That address answers, but ohmail could not find its mail API — neither at the address "
    + "itself nor under /api. If you run this server, check that its proxy is passing /api "
    + "through to the ohmail API.",

  /* ----------------------------------------------------------------- ohbox */

  ohbox: "Ohbox",
  groupNew: "New",
  groupSeen: "Earlier",
  /*
   * THE VIEW META LINES AND THE SPOKEN LABELS — moved here from the screens that render them.
   *
   * `state/world.tsx` built four of these as template literals inside the view memo, and three
   * screens spelled an English word into an `accessibilityLabel`. None of it was reachable from a
   * copy deck, so none of it could be translated, and a screen reader on a German phone would have
   * read "3 new" over a German interface. The counts still come from the view; only the words are
   * here.
   */
  metaUnreadOf: (unread: number, total: number) => `${unread} unread of ${total}`,
  /** The line under the Ohbox title: when mail was last checked and where it went (`ohboxWhereSaid`). */
  whereChecked: (when: string) => `Checked ${when}`,
  whereSince: (lead: boolean): string => (lead ? "Since you were here:" : "since you were here:"),
  whereTo: (count: number, pile: string) => `${count} to ${pile}`,
  whereJustNow: "just now",
  whereMinutesAgo: (n: number) => (n === 1 ? "1 minute ago" : `${n} minutes ago`),
  whereHoursAgo: (n: number) => (n === 1 ? "1 hour ago" : `${n} hours ago`),
  whereDaysAgo: (n: number) => (n === 1 ? "1 day ago" : `${n} days ago`),
  /** The streams' count, the web's `stream.newSince`: mail above the line, not the unread rows. */
  metaNew: (n: number) => `${n === 0 ? "Nothing" : n} new since you were here`,
  metaWaiting: (n: number) =>
    `${n} first-time sender${n === 1 ? "" : "s"} waiting`,
  /**
   * The same count, WORKED OUT HERE. On a paired mailbox the queue is the server's answer; this
   * is what the phone says when it could not ask — the standalone door, or a refused read — so a
   * number this phone derived is never shown as the mailbox's own.
   */
  metaWaitingOnDevice: (n: number) =>
    `${n} first-time sender${n === 1 ? "" : "s"} waiting, counted on this phone`,
  /** Beside a folder-whole count: the organizer's window has not been read yet. */
  screeningUnread: (holder: string) =>
    `Showing everyone in the Screener folder — ${holder}’s screening settings haven’t been read yet.`,
  screeningUnreadNoName:
    "Showing everyone in the Screener folder — the organizing device’s screening settings haven’t been read yet.",
  /** …on a standalone phone that organizes the mailbox: the window read predates its start. */
  screeningUnreadHere:
    "Showing everyone in the Screener folder until this phone’s own screening settings apply at its next check.",
  /** …on a standalone phone whose mailbox no device holds. */
  screeningUnreadNobody: "Showing everyone in the Screener folder — nothing organizes this mailbox.",
  /** Beside a folder-whole count: the organizer is an older ohmail that states no window. */
  screeningUnstated: (holder: string) =>
    `${holder} runs an older ohmail that doesn’t share its screening window — showing everyone in the Screener folder.`,
  screeningUnstatedNoName:
    "The organizing device runs an older ohmail that doesn’t share its screening window — showing everyone in the Screener folder.",
  /** A count with the sentence that qualifies it. */
  metaWithReason: (count: string, reason: string) => `${count}. ${reason}`,
  metaItems: (n: number) => `${n} item${n === 1 ? "" : "s"}`,
  /** A mail row, spoken. The trailing state is a clause rather than a word glued to a stop. */
  mailRowAria: (from: string, subject: string, time: string, unread: boolean) =>
    `${from}. ${subject.trim() === "" ? "" : `${subject}. `}${time}.${unread ? " Unread." : ""}`,
  /** A Screener row, spoken — name, address, how many messages its card lists; a company claim last. */
  senderRowAria: (name: string, address: string, count: number, claim: string) =>
    `${name}, ${address}, ${count} message${count === 1 ? "" : "s"}${claim ? `, ${claim}` : ""}`,
  /** Which of the account's addresses a message arrived at — drawn only above one mailbox. */
  deliveredTo: (label: string) => `Delivered to ${label}`,
  /** The News card's expand affordance, as a badge and as a spoken label. */
  readsCollapse: "Collapse",
  readsReadInFull: "Read in full",
  readsCardAria: (subject: string, open: boolean) =>
    `${subject}. ${open ? "Collapse" : "Read in full"}.`,
  /** The two halves of a Screener decision button, spoken. `done` is the past-tense place name. */
  decideAria: (done: string, suggested: boolean) => `${done}${suggested ? ", suggested" : ""}`,
  decideReadAria: (done: string) => `${done}, and mark read`,
  ohboxTail: (shown: number) => `All ${shown} accepted message${shown === 1 ? "" : "s"} shown.`,
  ohboxOlderMail: "Older mail",
  ohboxEmptyTitle: "Nothing here yet.",
  ohboxEmptyHint: "Mail from senders you said Yes to lands here as it syncs.",
  /* THE SAME EMPTY SCREEN OVER A MAILBOX THAT IS NOT EMPTY — the hint above says mail "lands here
     as it syncs", which for a mailbox whose first sync has produced nothing is a promise nothing
     is keeping. One key each, chosen by the engine's own first-sync answer, so the two states are
     told apart on the screen a person is actually looking at. */
  ohboxEmptyNothingReadable:
    "Nothing could be read from this mailbox yet. Your mail is still on your server.",
  doorbell: (n: number) => `${n} new sender${n === 1 ? "" : "s"}`,
  /* The quieter half beside the count. A function of the count because German inflects the verb. */
  doorbellRest: (_n: number) => "waiting",
  doorbellGo: "Screener",
  /**
   * THE DOORBELL, SPOKEN — one key, because the markup was joining three.
   *
   * It was `` `${Copy.doorbell(n)} ${Copy.doorbellRest}. ${Copy.doorbellGo}` `` in `chrome.tsx`:
   * the space, the full stop and the order all typed into the component, which fixes English
   * grammar for every language. German puts the verb at the end and inflects the adjective with
   * the count, and neither is expressible by concatenating those three pieces.
   */
  doorbellAria: (n: number, go: string): string =>
    `${n} new sender${n === 1 ? "" : "s"} waiting. ${go}`,
  /**
   * THE FACES THE STACK DID NOT DRAW — "+347". A figure, not a sentence, and it is in the deck
   * rather than in the component for the reason every figure here is: a locale that writes its
   * numbers differently owns this string too. The screen reader never hears it (the capsule's
   * own label names the full count), so it is the one label here that is not read aloud.
   */
  doorbellMore: (n: number) => `+${n}`,

  /* --------------------------------------------------------- reads/receipts */

  reads: "News",
  receipts: "Receipts",
  waterline: "Seen up to here",
  readsTail: (shown: number) =>
    `All ${shown} issue${shown === 1 ? "" : "s"} shown. An item turns read once it rests on screen in the stream. A quick scroll past leaves it unread.`,
  receiptsTail: (shown: number) => `All ${shown} receipt${shown === 1 ? "" : "s"} shown.`,
  mailEmptyTitle: "Nothing here",
  readsEmptyTitle: "No issues yet.",
  readsEmptyHint: "Newsletters and long reads you file here arrive as they sync.",
  receiptsEmptyTitle: "No receipts yet.",
  receiptsEmptyHint: "Orders, invoices and tickets you file here arrive as they sync.",
  /** The Receipts day heading for the current day (the shared selector capitalises it). */
  today: "today",
  streamSeenHint: "An item turns read once it rests on screen; a quick scroll past leaves it unread.",

  /* ------------------------------------------------------------- protected */

  protectedPreview: "Verification code ······ (redacted)",
  protectedCodeLabel: "Verification code",
  protectedRedacted: "······",
  protectedLead: "Protected",

  /* -------------------------------------------------------------- screener */

  screener: "Screener",
  segWaiting: "Waiting",
  segScreened: "Screened out",
  segSpam: "Spam",
  /**
   * THE VERB, as opposed to {@link segScreened}'s past tense — the label on the decision button
   * that sends a sender there. `state/model.ts` held both as literals in a lookup table; the
   * past-tense one was already a deck string one section down, and this is its missing twin.
   */
  destScreenOut: "Screen out",
  aiSuggests: (dest: string, confidence: number) => `${dest} · ${confidence.toFixed(2)}`,
  screenerDestinationLabel: screenerLabels.screener.rowMoreAria,
  screenerDestinationPrompt: screenerLabels.screener.place.nowhere,
  screenerGoesTo: screenerLabels.screener.place.goes.split(" <slot>")[0]!.replace("{who} ", ""),
  screenerScopeLabel: screenerLabels.screener.barScopeAria,
  screenerScopeTitle: screenerLabels.screener.place.ruleFor,
  screenerScopeSender: screenerLabels.screener.place.scopeSender,
  screenerScopeDomain: screenerLabels.screener.place.scopeDomain,
  scopeSender: "this sender",
  scopeDomain: "whole domain",
  decideRule: (target: string, paper = false) =>
    `Becomes a rule — future mail from ${target} files automatically.${paper ? " The place menu also offers filing as read." : " The ✓ half also marks this mail read."}`,
  /** The same line where a screen-out files a list's claims alone (mail 0150): it writes no rule. */
  decideRuleListClaim: (target: string, paper = false) =>
    `Ohbox, News and Receipts become a rule — future mail from ${target} files automatically. Screen out and Spam write no rule here.${paper ? " The place menu also offers filing as read." : " The ✓ half also marks this mail read."}`,
  /**
   * WHAT SCREEN OUT AND SPAM SEND, BEFORE EITHER IS PRESSED (`unsubscribeClaim`): the sender-level
   * condition for waiting mail, a fact where a held letter offers one-click. `domain`: `@domain`.
   */
  decideUnsub: (claim: UnsubSaid, target: string, domain: boolean) =>
    domain
      ? claim === "sends"
        ? `Screen out and Spam also send the waiting senders at ${target} a one-click unsubscribe request for the waiting mail. Sent requests cannot be taken back.`
        : `Where senders at ${target} offer one-click unsubscribe, Screen out and Spam also ask to unsubscribe you for the waiting mail. Sent requests cannot be taken back.`
      : claim === "sends"
        ? `Screen out and Spam also send ${target} a one-click unsubscribe request for the waiting mail. Sent requests cannot be taken back.`
        : `Where ${target} offers one-click unsubscribe, Screen out and Spam also ask to unsubscribe you for the waiting mail. Sent requests cannot be taken back.`,
  /** phone: the ✓ affordance is a toggle in the bar, not a modifier key. */
  decideReadToggle: "& read",
  decideReadOn: "Filing as read — the count will not move.",
  decideReadOff: "Filing unread — it will announce itself.",
  heldCaption: (n: number, firstContact?: string) => {
    const head = `${n} message${n === 1 ? "" : "s"} — all shown`;
    return firstContact ? `${head} · first contact ${firstContact}` : head;
  },
  screenedNote: (date: string, held: number) =>
    `Newest letter ${date} · ${held} held, all shown. Allowing releases every one of them to the chosen view.`,
  allowLabel: "Allow — release held mail to",
  notSpamLabel: "Not spam — move all held mail to",
  askAgainLabel: "Ask me again",
  spamNote:
    "Detection reads structure — sender, headers, link targets. Content is not sent anywhere.",
  waitingEmptyTitle: "Nobody is waiting.",
  waitingEmptyHint: "First-time senders knock here before anything reaches your Ohbox.",
  /* The hint's stand-in where nothing organizes any mailbox yet (`ui/not-organizing.ts`): the knock is not true there. */
  waitingNotYetTitle: "ohmail is not organizing this mailbox yet.",
  waitingNotOrganizedTitle: "Nothing organizes this mailbox.",
  waitingNotYetHint: "Nothing screens first-time senders, so they go straight to your Ohbox. Settings shows what organizes each mailbox.",
  waitingNotYetPress: "Open Settings",
  /**
   * THE SHELF IS WITHHELD, NOT EMPTY — read by the Screener's waiting shelf and by History
   * (`state/surface.ts#listSurface` `pending`). Which senders are still worth a decision is the
   * account's own setting, and until it arrives neither list is this phone's to state: guessing
   * the wide answer put senders on the first screen who left it again a moment later. One
   * sentence over the silhouette, so an empty list cannot read as "no mail".
   */
  cutlinePending: "Reading your screening settings — until they land, this list is not settled.",
  /** The waiting shelf while an organized mailbox's first import runs: the gate has judged nobody yet. */
  waitingFirstPass: "Still reading your mailbox — the senders waiting here are known once the first pass is done.",
  screenedEmptyTitle: "Nobody is screened out.",
  screenedEmptyHint: "Senders you say No to wait here — held, never deleted.",
  spamEmptyTitle: "No spam held.",
  /**
   * Reworded with the junk wave (FOLDERS-SPEC.md §16.1/§16.3): "never deleted unseen" stopped
   * being true when the spam verdict started writing mail into the provider's own Junk folder,
   * whose cleanup schedule is the provider's. What is still true, said plainly: suspects wait
   * here, ohmail deletes nothing on its own, and a confirmed verdict moves the mail to the mail
   * server's Junk — qualified, because a mailbox with no resolvable native Junk folder keeps
   * the verdict here (`junk-filing.ts#physicalDestination`), and an unconditional sentence
   * would claim a move that did not happen. This phone has no window into the Junk folder, so
   * the sentence names where the mail went rather than promising a view of it.
   */
  spamEmptyHint:
    "Suspected spam waits here for your eyes — ohmail never deletes it on its own. Mail you confirm as spam moves to your mail server's own Junk folder, or stays held here when your mailbox has none.",

  /* ---------------------------------------------------------------- triage */

  triage: "Triage",
  replyLater: "Answer Later",
  setAside: "Parked",
  /** The message ACTION, not the pile: a verb on a button, a noun on the rail. */
  park: "Park",
  resurface: "Resurface",
  pileEmpty: "Nothing here yet.",

  /*
   * The pile blurbs live here, not beside the projection that builds the rows. They were a
   * second deck (`PILE_META` in `state/live.ts`) whose English agreed with this one, so nothing
   * looked wrong — until a translated deck existed, at which point the More screen followed it
   * and the Piles screen did not. A screen that reads a private copy of the wording cannot be
   * translated, and the defect is invisible until somebody translates.
   */
  replyLaterNote: "Answers you owe. Open one to write your reply.",
  setAsideNote: "Kept in view without keeping the Ohbox busy.",
  resurfaceNote: "Comes back on its own, at the time you chose.",

  /**
   * WHAT THIS PHONE'S OWN STORE SAYS WHEN IT REFUSES — one sentence per enumerable failure.
   *
   * These reach a screen as the DETAIL inside a translated refusal (`pairNotStoredClosed`,
   * `forgetCannotStart` and their neighbours). They used to arrive as `String(err)` from a thrown
   * English `Error`, so a German reader met a German sentence with an English one inside it. The
   * store throws a {@link StoreFault} carrying a code now, and this turns the code back into
   * language. Anything that is NOT one of ours — a keystore's own exception, an SQLite failure —
   * is still quoted verbatim, which is the diagnostic rule.
   */
  storeFault: (code: string): string => {
    switch (code) {
      case "origin_not_normalized": return "that server address was not in the form this phone stores";
      case "account_id_missing": return "the server did not name the account this pairing opens";
      case "pairing_not_recorded": return "this phone could not record the pairing before storing it";
      case "pairing_still_held": return "this phone is still holding the pairing";
      case "pairing_still_listed": return "this phone is still listing the pairing";
      case "no_such_profile": return "there is no such pairing on this phone";
      case "wipe_queue_full": return "this phone already has more unfinished deletions than it can record";
      case "wipe_not_recorded": return "this phone could not record that the copied mail is owed a deletion";
      case "wipe_still_owed": return "this phone still records a deletion owed for that mailbox";
      case "sign_out_notice_not_recorded": return "this phone could not save the unfinished sign-out notice";
      case "wake_queue_full": return "this phone already has more unfinished wake removals than it can record";
      case "wake_not_recorded": return "this phone could not record that the wake registration is owed a removal";
      case "wake_still_owed": return "this phone still records a wake removal owed for that registration";
      case "sign_out_queue_full": return "this phone already has more unfinished sign-outs than it can record";
      case "sign_out_not_recorded": return "this phone could not record that a server is owed a sign-out";
      case "sign_out_still_owed": return "this phone still holds a sign-out it owes a server";
      case "index_unreadable": return "this phone's list of pairings could not be read";
      case "purge_refused": return "the keystore would not give up the earlier installation's pairings";
      case "mirror_not_deleted":
        return "this phone could not delete the mail it had stored for that account";
      case "sync_held_pre_identity":
        return "ohmail is still checking which account this server opens";
      case "account_mismatch":
        return "that server is syncing a different account than the one this pairing names";
      case "index_not_removed": return "the keystore would not remove the list of pairings";
      /* Removing the mailbox on this phone. Each one names WHICH store would not let go — the
         person's next act differs by store, and "the removal failed" would name none of them. */
      case "engine_removal_not_recorded":
        return "this phone could not record that the mailbox on it is being removed";
      case "engine_removal_still_recorded":
        return "this phone still records an unfinished removal of the mailbox on it";
      case "engine_store_not_deleted":
        return "this phone could not delete the mail and the stored password of the mailbox on it";
      case "engine_key_not_removed":
        return "the keystore would not remove the key that opens this mailbox's stored password";
      case "engine_store_not_durable":
        return "this phone's database would not promise to keep a saved change through a power cut, so the mailbox on it was not opened";
      case "engine_store_closed":
        return "the mailbox on this phone had already been closed, so nothing was read or saved";
      case "store_copy_no_room":
        return "this phone has too little free space to keep a copy of the mailbox before updating it, so the mailbox was not opened and nothing in it was changed";
      case "store_copy_failed":
        return "this phone could not keep a checked copy of the mailbox before updating it, so the mailbox was not opened and nothing in it was changed";
      case "calendar_queue_pending":
        return "this phone still holds unsynced calendar edits";
      case "shell_keeper_not_deleted":
        return "this phone could not delete the unsent letters and queued changes it kept for that mailbox";
      case "shell_view_not_cleared":
        return "this phone could not delete the copy of that mailbox's mail its mail view kept";
      /* A code this build does not know is a newer store talking to an older deck. Saying the code
         is better than saying nothing, and it is the one arm that can reach a screen unworded. */
      default: return code;
    }
  },

  /**
   * THE SERVER'S OWN WORDS, PASSED THROUGH. A refusal carries a deck key, so a message that is not
   * ours needs a key that says exactly that: the pairing redeem quotes whatever the server wrote
   * when the failure is not one of the enumerable ones. The diagnostic rule, expressed as a key.
   */
  verbatimDetail: (detail: string) => detail,

  /* --------------------------------------------------------------- folders */

  /*
   * THE FOLDERS GROUP — the webapp rail's own strings (`en.json` rail.folder*), so the
   * feature is named the same on the phone as in the browser. The list renders ONLY while the
   * account's "Use folders" flag is on (FOLDERS-SPEC.md §6/§10 — off is the pre-feature
   * interface, byte for byte). `test/folders-parity.test.ts` holds the equalities.
   */
  folders: "Folders",
  folderEmpty: "No folders on your mail server yet.",
  /* THE GROUP'S FOOT (JUNK-INVISIBLE) — ohmail never mirrors the provider's \Junk, so mail
     the mail server filed as junk is in no list on this phone. Named where the roster knows
     the name; the unnamed twin is for an account whose mailboxes call it different things.
     Both equal the webapp's `rail.junkNote*` word for word (`folders-parity.test.ts`). */
  junkNote: (folder: string) =>
    `Your mail server's own ${folder} folder is not listed here — ohmail does not mirror it.`,
  junkNoteUnnamed:
    "Your mail server's own junk folder is not listed here — ohmail does not mirror it.",
  folderFilter: "Filter folders",
  folderNoMatch: "No folder matches",
  folderShowAll: (n: number) => `Show all ${n}…`,
  folderShowFewer: "Show fewer",
  folderExpand: (name: string) => `Expand ${name}`,
  folderCollapse: (name: string) => `Collapse ${name}`,
  /**
   * The folder screen's tail and empty state — PHONE-SPECIFIC wording, deliberately not the
   * webapp's `folder.emptyTitle` ("Nothing in this folder"): the webapp earns that sentence
   * with a reach-past that asks the server for mail beyond the device's mirror, and this
   * build has no reach-past on any screen. A phone that has not fetched a folder's older
   * mail may not claim the folder is empty — it says what it holds instead.
   */
  folderOlderSearch: "Older in Search",
  folderTail: (n: number) => `${n} message${n === 1 ? "" : "s"} from this folder on this phone.`,
  folderEmptyTitle: "No mail from this folder is on this phone.",
  folderEmptyHint:
    "This phone mirrors your server's recent mail, so older mail in this folder is not shown here.",

  /*
   * HISTORY — the webapp's `history` namespace, word for word (`test/copy-parity.test.ts` holds
   * the equalities). ONE key for the place's name, because the browser says "History" in all
   * three of its own (`rail.history`, `history.title`, `history.placeChip`) and a reader who
   * learned the word there must meet it here. No count anywhere near it: History is all read by
   * construction, so a badge would claim attention nothing in it wants.
   */
  history: "History",
  historyNavSub: "Everything you own, newest first",
  historyMeta: (n: number) => `${n} message${n === 1 ? "" : "s"}`,
  historyExplainer: "Every message you own, newest first — back to the first one.",
  historyExplainerMore:
    "Nothing here has moved: each message is still where your mail server keeps it, and its row names that folder. The months and years on the right jump anywhere in it.",
  historyExplainerMoreLabel: "What History holds, and where it lives",
  historyEmptyTitle: "Nothing here",
  historyEmptyHint: "Your mail appears as it syncs.",
  /* The end of the store's timeline: its own count, the first message you own above it. */
  historyTail: (n: number) => `${n} message${n === 1 ? "" : "s"} in History.`,
  historyLoading: "Loading your mail.",
  historyStoreUnavailable: "Your server did not answer, so these are from the recent mail this device holds.",
  historyStoreRetry: "Try again",
  /* A placeholder row whose page did not load: said in the row, where the reader is. */
  historyRowsNotLoaded: "These messages did not load. Scroll to try again.",
  historyRailLabel: "Jump to a year",
  historyUndated: "No date",

  /*
   * THE FOLDER VERBS — stage 2 (FOLDERS-SPEC.md §18), the webapp rail's own strings
   * (`en.json` rail.folder*), so create / rename / delete are named the same on the phone as
   * in the browser; `test/folders-parity.test.ts` holds the equalities, ICU shapes resolved.
   * The phone's copy deck is English like the rest of this file — the webapp catalogue
   * carries the same keys in German for the surfaces that localize.
   */
  folderNew: "New folder",
  folderNewSub: "New subfolder",
  /* ── SCREEN-READER LABELS ASSEMBLED FROM PARTS ──────────────────────────────────────────
     Each of these was a template in the markup — `${label}, ${count}`, `${name}. ${say}` — which
     fixes one language's separator and one language's order for both. The joins are small and
     that is exactly why they were invisible: the census only saw punctuation typed between JSX
     children, and a template span is not that. Each language owns its own now. */
  /** A tab or folder, with the number waiting in it. */
  ariaLabelCount: (label: string, count: number): string => `${label}, ${count}`,
  /** A row and the second fact about it — a server's address and what kind of server it is. */
  ariaLabelDetail: (label: string, detail: string): string => `${label}, ${detail}`,
  /** A choice's name and the sentence that IS the choice — see `Doors.tsx`. */
  ariaNameThenSentence: (name: string, say: string): string => `${name}. ${say}`,
  /** The new-subfolder sheet's subtitle, naming the folder it would go inside. */
  folderNewSubIn: (parent: string): string => `New subfolder — ${parent}/`,
  folderRename: "Rename",
  folderDelete: "Delete…",
  folderMenuAria: (name: string) => `Folder menu for ${name}`,
  folderNamePlaceholder: "Folder name",
  folderRenamePlaceholder: "New name",
  folderCreating: "Being created on your mail server…",
  folderRenaming: (name: string) => `Being renamed to ${name} on your mail server…`,
  folderDeleting: "Being deleted — its messages move to your server’s Trash first…",
  folderDismiss: "OK",
  folderErrRefused: "Your mail server refused this change.",
  folderErrBadName: "Your mail server uses one of these characters to separate folders — pick a different name.",
  folderErrExists: "A folder with that name already exists.",
  folderErrGone: "That folder no longer exists on your mail server.",
  folderErrNoTrash: "This mailbox has no Trash folder, and ohmail never erases mail — delete the folder in your own mail client instead.",
  folderErrGotMail: "This folder received new mail while it was being emptied — it was not deleted. Delete it again to empty it once more.",
  folderNameEmpty: "Give the folder a name.",
  folderNameSpaces: "The name can’t begin or end with a space.",
  folderNameChars: "The name can’t contain % or *.",
  folderNameLong: "That name is too long.",
  folderNameReserved: "That name is reserved by your mailbox.",
  folderNameTaken: "A folder with that name already exists.",
  folderDeleteCounting: "Counting what moves…",
  /** The ICU sentence (`rail.folderDeleteConfirm`), resolved — the parity test compares both. */
  folderDeleteConfirm: (messages: number, folders: number) => {
    const scope = folders === 1 ? "this folder" : `these ${folders} folders`;
    const seen = messages === 0 ? "no messages" : messages === 1 ? "the 1 message" : `the ${messages} messages`;
    const tail = folders === 1 ? "the folder is" : "the folders are";
    return `Everything in ${scope} moves to the Trash on your mail server — ${seen} ohmail has seen, and anything it has not; ${tail} then removed.`;
  },
  folderDeleteConfirmUncounted: "Everything in it moves to the Trash on your mail server; the folder is then removed.",
  folderDeleteGo: "Delete folder",
  folderDeleteCancel: "Cancel",
  folderVerbFailed: "That folder change didn’t reach your mailbox — nothing was changed.",

  /** Settings → Folders — the webapp catalogue's own strings (`settings.folders.*`). */
  foldersUseTitle: "Use folders",
  foldersUseOn:
    "Your mail server's own folders show in the menu, each opening as its own list with unread counts.",
  foldersUseOff: "Your folders stay hidden. ohmail still reads them for search and history.",
  foldersMicrocopy:
    "Turning this on only shows what already exists — nothing is moved. Turning it off hides the folders again without touching your mail.",
  foldersFailed: "Couldn't save that — try again.",
  /** Settings → the act on suggestions — the webapp catalogue's `screener.suggest.act*`. */
  autoActTitle: "Act on confident suggestions for me",
  autoActDescription:
    "When a suggestion about a waiting sender is at least 90% sure that it is spam or one to screen out, ohmail files that sender to Spam or Screened out and writes the rule for you. It never lets a sender in: a suggestion for the Ohbox, News or Receipts waits for you. Each such rule is marked as ohmail's and you can undo it in Settings → Rules. Senders you have written to are never filed this way. If that suggestion is about a message whose sender was not confirmed — by your mail provider, or by the signature the sender's own domain put on the message — or rests only on the same subject from other first-time senders, ohmail files only that message, writes no rule, and lists it under Filed automatically, where you can put it back. Off by default.",
  autoActNeedsSuggest: "Needs automatic suggestions",
  autoActReader: "Set this on the install that organizes your mail.",
  /* What the Screener filed on its own, and Put back — the web Settings row's words (row 140). */
  autoFiledTitle: "Filed automatically",
  autoFiledSummary: (n: number) => `${n === 1 ? "1 message" : `${n} messages`} filed out of your Screener for you.`,
  autoFiledSummaryMore: (n: number) => `The newest ${n} messages filed out of your Screener for you.`,
  autoFiledReview: "Review",
  autoFiledHide: "Hide",
  autoFiledRow: (from: string, subject: string, place: string) => `${from} · ${subject} · in ${place}`,
  autoFiledPutBack: "Put back",
  autoFiledPutBackAll: (n: number) => `Put back all ${n}`,
  autoFiledPutBackDone: (n: number) =>
    `${n === 1 ? "1 message goes" : `${n} messages go`} back to your Screener. They are not filed automatically again.`,
  autoFiledRequested: "Sent to the install that organizes this mailbox. It puts them back.",
  autoFiledNone: "Nothing left to put back.",
  autoFiledFailed: "Couldn't put that back — try again.",
  /* Filing a held impersonation to Spam: the web switch's words, and the Screener's one line. */
  impersonationTitle: "File impersonations to Spam",
  impersonationDescription:
    "When a waiting letter claims to be a company it can't be from, ohmail moves it to Spam on its own, without AI. The Screener lists each one, and you can put it back. On by default.",
  impersonationFiled: (n: number) =>
    `${n === 1 ? "1 letter that claimed to be a company went" : `${n} letters that claimed to be a company went`} to Spam`,
  impersonationRow: (from: string, subject: string) => `${from} · ${subject}`,
  impersonationOk: "OK",
  autoActFailed: "That setting did not save. It is unchanged.",
  /** The Use-folders switch's two positions. English happens to be the same in German. */
  switchOff: "Off",
  switchOn: "On",

  /* ---------------------------------------------------------------- search */

  search: "Search",
  /* SEARCH — the webapp's `search` namespace, sentence for sentence where the surface is
     the same: the box, the two tiers, the honest coverage sentence, and the address door the
     empty state offers (the web's own empty-state fix, mirrored). */
  searchFacetFrom: "From",
  searchFacetPlace: "Place",
  searchPlaceScreened: "Screened out",
  searchPlaceSent: "Sent",
  searchNobody: "Nobody",
  searchFacetAttachment: "Has attachment",
  searchFacetUnread: "Unread",
  searchTo: "To",
  searchAll: "All",
  searchFewer: "Fewer",
  searchPeople: "People",
  searchPeopleFrom: (count: number) => `${formatCount(count)} from`,
  searchPeopleTo: (count: number) => `${formatCount(count)} to`,
  searchPeopleBoth: (from: number, to: number) => `${formatCount(from)} from · ${formatCount(to)} to`,
  searchMailboxTotal: (count: number) => count === 1 ? "1 message" : `${formatCount(count)} messages`,
  searchResults: "Results",
  searchSortedBy: (order: string) => `Sorted by ${order}`,
  searchNameOrAddress: "Name or address",
  searchSince: "Since",
  searchUntil: "Until",
  searchApply: "Apply",
  searchDateWord: "Date",
  searchDateFrom: (from: string) => `Since ${from}`,
  searchDateThrough: (to: string) => `Until ${to}`,
  searchDateWeek: "This week",
  searchDateMonth: "This month",
  searchDateYear: "This year",
  searchSortLabel: "Sort by",
  searchSort_relevance: "Best match",
  searchSort_date_desc: "Newest first",
  searchSort_date_asc: "Oldest first",
  searchSort_mailbox: "Mailbox",
  searchSort_sender: "Sender",
  draftAiRunning: "Drafting…",
  draftAiFailed: "The draft could not be written.",
  draftAiUnavailable: "Drafting needs a connected account.",
  draftAiLetterLeft: "The draft is in Drafts.",
  draftAiFailedOpaque: "The draft was written but could not be loaded. Pressing again fetches the same one — it does not buy a second.",
  draftAiFailedOpaqueEarly: "Something went wrong on the server and no draft was made. Pressing again retries this request, and it is never charged twice.",
  draftAiCreditsUsed: "The draft stopped. Your credits were used.",
  draftAiCreditsReturned: "This did not work. Your credits are back.",
  draftAiCreditsOwed: "This did not work. Your credits will be returned.",
  draftAiDeclined: "The model declined to draft this reply.",
  draftAiDeclinedCreditsReturned: "The model declined to draft this reply. Your credits are back.",
  draftAiDeclinedCreditsOwed: "The model declined to draft this reply. Your credits will be returned.",
  draftAiInsufficientCredits: "This account has no AI credits left.",
  draftAiAiDisabled: "AI is switched off for this account.",
  draftAiAiUnavailable: "AI is unavailable right now. Please try again.",
  draftAiNoModel: "Connect an AI model to draft from your words.",
  draftAiFromText: "Draft from text",
  draftAiAgain: "Draft again",
  draftAiYourText: "Your text",
  draftAiGenerated: "Draft",
  draftAiNeedWords: "Write a few words first.",
  draftAiReply: "Draft reply",
  draftAiReplyPriced: `Draft reply · ${DRAFT_REPLY_COST_CREDITS} credits`,
  draftAiConfirm: `Use ${DRAFT_REPLY_COST_CREDITS} credits`,
  draftAiOffer: `This writes a draft using ${DRAFT_REPLY_COST_CREDITS} credits. You can edit it before sending.`,
  draftAiFullTitle: "Use full conversation",
  draftAiFullDisclosure: "For this draft, share your typed text, the full stored text of the message you’re answering, and up to 4,000 characters from up to 20 earlier messages in this conversation with your configured AI provider.",
  draftAiFullConfirm: "Share and draft",
  composeFormat: "Format text",
  composeBold: "Bold",
  composeItalic: "Italic",
  composeUnderline: "Underline",
  composeFormatSelect: "Select text to format it.",
  composeEmoji: "Emoji",
  composeFileTools: "Attach",
  composeRemoveRecipient: (name: string) => `Remove ${name}`,
  composeRecipientRefused: (name: string) => `Not an address: ${name}`,
  replyRunSendNext: "Done → next",
  replyRunStart: "Reply Run",
  replyRunProgress: (step: number, total: number) => `${step} of ${total}`,
  replyRunSkip: "Skip",
  replyRunExit: "Exit",
  draftToPerson: (person: string) => `To ${person}`,
  readerRecipientDetails: "Details",
  readerDetailsShort: "details",
  readerToLine: (names: string) => `to ${names}`,
  readerCcLine: (names: string) => `cc ${names}`,
  mailCalendarInstall: "ohcal is the calendar app for the same account.",
  mailCalendarStore: "Open store",
  mailCalendarWaiting: "Invitations are waiting",
  mailWrite: "Write",
  drawerPullMail: "Pull new mail",
  searchSinceDate: "Since · YYYY-MM-DD",
  searchUntilDate: "Until · YYYY-MM-DD",
  screenSuggestions: "Suggestions",
  screenChoose: "Choose",
  screenChoosePlace: "Choose a place",
  screenPlusUnsubscribe: "+ unsubscribe",
  screenChooseUnsubSpam: "Spam and unsubscribe",
  screenChooseUnsubScreened: "Screen out and unsubscribe",
  screenChooseUnsubContinue: "Continue",
  screenChooseUnsubFinal: "Once sent, it cannot be undone.",
  screenChooseUnsubService: "The request goes from ohmail’s servers, never from your phone, so your address and reading times stay out of their logs.",
  screenChooseUnsubComputer: "The request goes from your computer, so the sender sees its network address.",
  screenChooseUnsubSender: (place: string, sender: string, certain: boolean) => certain
    ? `${place}. ${sender} is still waiting. Later mail from them follows this rule. Confirming also sends them a one-click unsubscribe request for the waiting mail.`
    : `${place}. ${sender} is still waiting. Later mail from them follows this rule. Confirming also asks to unsubscribe you if their waiting mail offers one-click unsubscribe.`,
  screenChooseUnsubDomain: (place: string, domain: string, senders: number, certain: boolean) => {
    const waiting = senders === 1 ? `1 sender at ${domain} is still waiting` : `${senders} senders at ${domain} are still waiting`;
    return certain
      ? `${place}. ${waiting}. Later mail follows the rule for the whole domain. Confirming sends one-click unsubscribe requests to the waiting senders who offer them.`
      : `${place}. ${waiting}. Later mail follows the rule for the whole domain. Confirming also asks to unsubscribe you if the waiting senders offer one-click unsubscribe.`;
  },
  screenPlaceSuggested: (confidence: string) => `suggested ${confidence}`,
  screenOutAndUnsubscribe: "Screen out and unsubscribe",
  spamAndUnsubscribe: "Spam and unsubscribe",
  searchCustomDate: "Custom range",
  screenApplySuggestions: (n: number) => `Apply ${n} ${n === 1 ? "suggestion" : "suggestions"}`,
  screenBulkUnsubscribe: (n: number) => `Later mail goes too, with ${n} unsubscribe ${n === 1 ? "request" : "requests"} and no undo.`,
  searchPlaceholder: "Search",
  searchClear: "Clear search",
  scheduledCount: (n: number) => `Scheduled. ${n}`,
  draftListCount: (n: number) => `Drafts. ${n}`,
  streamYouAt: (address: string) => `you (${address})`,
  streamFreshCount: (count: number) => `${formatCount(count)} new`,
  screenApplyShort: (n: number) => `Apply ${n}`,
  screenHeldShort: (n: number) => `${n} held`,
  searchResultsHead: (n: number) => (n === 1 ? "1 result" : `${n} results`),
  searchSimilarHead: "Similar",
  searchSimilarHint: "Nothing matched exactly, so these are the closest words.",
  searchSimilarHintSynced: "Nothing synced so far matched exactly, so these are the closest words.",
  searchEmptyTitle: "Nothing matched.",
  /* Where the stores look for a part inside a word: the webapp's `search.partReach`, word for word. */
  searchPartReach: "A part inside a word is looked for in subjects, senders, recipients and attachment names, not in the message text.",
  searchIndexing: "Still reading your recent mail.",
  /* THE WHOLE-MAILBOX VERDICT — the webapp's `search.scopeWhole*`, word for word. */
  searchWholeSearching: "Searching your whole mailbox…",
  searchWhole: (n: number) => (n === 0 ? "Searched your whole mailbox — nothing matched" : `Searched your whole mailbox — ${n} matched`),
  searchWholeAtLeast: (n: number) => `Searched your whole mailbox — at least ${n} matched`,
  searchWholeAbout: (n: number) => `Searched your whole mailbox — about ${n} matched`,
  searchWholeNear: (n: number) => `Searched your whole mailbox — ${n} with a close word`,
  searchWholeNearAtLeast: (n: number) => `Searched your whole mailbox — at least ${n} with a close word`,
  searchSyncedNear: (n: number) => `Searched the mail synced so far — ${n} with a close word`,
  searchSyncedNearAtLeast: (n: number) => `Searched the mail synced so far — at least ${n} with a close word`,
  searchDepth: "A long message is searched in its first 65,536 characters.",
  /* …and over a store that has not taken in the whole mailbox: the webapp's `search.scopeSynced*`. */
  searchSynced: (n: number) => (n === 0 ? "Searched the mail synced so far — nothing matched" : `Searched the mail synced so far — ${n} matched`),
  searchSyncedAtLeast: (n: number) => `Searched the mail synced so far — at least ${n} matched`,
  searchSyncedAbout: (n: number) => `Searched the mail synced so far — about ${n} matched`,
  searchSyncing: "The rest of your mail has not synced yet.",
  searchServerMs: (ms: number) => `${ms} ms`,
  searchUnanswered: "Your server did not answer, so these are from the recent mail this device holds.",
  searchFailed: "Your server could not run this search, so these are from the recent mail this device holds.",
  searchWholeRetry: "Search your whole mailbox again",
  searchIndexingProgress: (percent: number) => `Older mail is still being indexed — ${percent} % done.`,
  searchBounded: (n: number) => `Showing the ${n} best matches — sort by date to walk them all.`,
  searchBoundedEmpty: "Nothing in recent mail matches.",
  searchBoundedFurther: "Search older mail",
  searchEmptyAddressScopes: (address: string) =>
    `An address is its own search — everything ${address} sent, or anything from or to them.`,
  searchAddressAll: "All",
  searchAddressFrom: "From them",
  searchAddressTo: "To them",
  searchAddressToggleAria: "Which direction",
  searchAddressCounts: (any: number, from: number, to: number) =>
    `All ${any} · From them ${from} · To them ${to}`,
  searchAddressEmptyAny: (address: string) => `Nothing from or to ${address}.`,
  searchAddressEmptyFrom: (address: string) => `Nothing from ${address}.`,
  searchAddressEmptyTo: (address: string) => `Nothing sent to ${address}.`,
  /* THE ARCHIVE'S HALF of an address view — the webapp's `search.addressArchive*`. */
  searchAddressArchive: (n: number, synced: boolean, atLeast: boolean, bySender: boolean) =>
    `${atLeast ? `At least ${n}` : String(n)} in ${synced ? "the mail synced so far" : "your whole mailbox"}`
    + (bySender ? " (by sender)" : ""),
  searchAddressArchiveNoRecipients: "Your whole mailbox cannot be searched by recipient yet.",

  /* ------------------------------------------------- two panes (big screens) */

  /** The list pane's top-left toggle and the drawer it opens — the destinations live there. */
  sidebar: "Sidebar",
  /** The reading pane before any row is chosen — a resting state, never an error. */
  paneNothingOpen: "Nothing open",
  paneNothingOpenHint: "Mail you choose from the list opens here.",

  /* -------------------------------------------------------------- settings */

  settings: "Settings",
  theme: "Appearance",
  themeNote: "Auto follows the system. Kept on this phone.",
  pictureQuality: "Picture quality",
  pictureQualityNote:
    "JPEG and PNG pictures are made smaller on this phone before they are attached. Lower quality means smaller files. A picture that would not get smaller is attached as it was, and Original never re-encodes. Kept on this phone.",
  pictureQualityLow: "Low",
  pictureQualityMedium: "Medium",
  pictureQualityHigh: "High",
  pictureQualityOriginal: "Original",
  /* The three segments of the appearance control. They were literals in `app/settings.tsx` — the
     only words on that screen that were not already deck strings — and a control whose options are
     English on a German phone is the most visible untranslated thing an app can have. "Auto" is
     the same word every other ohmail surface uses for this state. */
  themeAuto: "Auto",
  themeLight: "Light",
  themeDark: "Dark",

  /**
   * Settings → Language — beside Appearance, the same class of decision: how the app is drawn,
   * changing nothing about anybody's mail (the webapp's language row sits in the same place).
   * Three segments where the web client has two, and the extra one is the honest default: a
   * phone has a language of its own and this app follows it unless told otherwise, so "System"
   * is a state the control must express — without it, choosing English on an English phone is
   * indistinguishable from never choosing. The scope line says how far the choice reaches:
   * "this app". No account write — the language is stored on the device, the same distinction
   * the webapp draws between `languageHint` and `languageHintLocal`.
   */
  language: "Language",
  languageNote: "Follows this phone unless set. Applies to ohmail on this device.",
  /**
   * THE NAME OF EACH LANGUAGE, IN THAT LANGUAGE — and the one pair of strings the German deck holds
   * identically to this one, on purpose. Somebody looking for their language scans for "Deutsch",
   * not for whatever the language they cannot read calls it; and an English reader is no better
   * served by "German", since the label they are choosing is the one they will then be reading.
   * `test/copy-parity.test.ts` names these as the exception to its own untranslated-string rule.
   */
  languageSystem: "System",
  languageEnglish: "English",
  languageGerman: "Deutsch",
  languageFailed: "Couldn't save that — try again.",

  /**
   * Settings → Look — the FACE and its scope (MONO-PLAN.md §3a). Every line is the webapp
   * catalogue's own (`settings.face*` in `apps/webapp/messages/en.json`), held byte-equal by
   * `mono-face.test.ts` for the reason the folders copy is: one product, one sentence per
   * decision, and a person who read it on a laptop must not meet a paraphrase on their phone.
   *
   * `faceScopeDevice` is the honest one on a phone: the scope line says which state this device
   * is in, and a pin — including one this session made and has not sent to the account — means
   * this device only.
   */
  face: "Look",
  faceHint: "mono — a tiling, keyboard-first look in a choice of colour palettes.",
  facePaper: "oh",
  faceMono: "mono",
  palette: "Palette",
  paletteChoice: "mono palette",
  paletteStandard: "Standard",
  faceScopeAll: "Applies on all your devices.",
  faceScopeDevice: "Applies on this device only.",
  faceApplyAll: "Apply on all devices",
  faceFailed: "Couldn't save that — try again.",
  /* ────────────────────────────────────────────────── who organizes this mailbox */

  /*
   * The reader banner. A phone cannot be the organizer (no IMAP client here), so every decision
   * taken here is carried out somewhere else, and this names where. The first two lines are the
   * onboarding deck's own (`onboarding.phoneBanner`/`phoneBannerWhy` in
   * `apps/webapp/messages/en.json`); the third is the mailbox pane's (`mailboxes.readerStopped`)
   * rather than a phone-specific rewrite — byte-equal on purpose, and pinned. Withheld unless
   * the server names one holder for every mailbox: `live.ts#phoneOrganizer` has the three
   * answers and why two of them are silence.
   */
  phoneBanner: (name: string) => `Organized by ${name}`,
  phoneBannerWhy:
    "This phone reads the mailbox. Decisions are made where it is organized.",
  phoneBannerStopped: (name: string) =>
    `${name} has stopped checking in. Until something organizes this mailbox, new mail waits in the inbox.`,

  about: "About this build",
  /** The build's own name, on the About block. Two shapes — see `src/build-info.ts`. */
  buildVersion: (version: string) => `Version ${version}`,
  buildVersionWithCode: (version: string, build: string) => `Version ${version} (${build})`,
  /** The commit the artifact was built from, beside the version — see `src/build-info.ts`. */
  buildCommit: (commit: string) => `Build ${commit}`,
  /** The About block — states what is real on this build, no more. */
  aboutLive: (origin: string) =>
    `Paired with ${origin}. Mail syncs into an on-device mirror; reading, writing new mail, triage, reply, forward, tags and search are live.`,
  /** The same block on the standalone door, which is paired with nothing: the phone dials the mail server itself. */
  aboutLiveHere:
    "This phone connects to your mail server itself and syncs the mail into an on-device mirror; reading, writing new mail, triage, reply, forward, tags and search are live.",
  /**
   * What the on-device copy does and does not leave. The uninstall sentence is careful: on iOS
   * the Keychain item survives deleting the app and no code of ours runs at that moment, so the
   * credential is there until the next launch's install-generation purge — the remedy that works
   * immediately is the server-side revoke, and the sentence names it. The pairing credential
   * stays out of every backup (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`). What happens to the MAIL is
   * no longer written down here: {@link TABLE.aboutOnDeviceBackup} states what the device
   * measured, so the sentence cannot outlive the build it was true of (no brand name: the
   * privacy census bans real brand strings in this source).
   */
  aboutOnDevice:
    "Forgetting a server deletes its pairing and the mail this phone had copied. Deleting the app "
    + "takes the copied mail with it; on iPhone and iPad the pairing stays in the phone's keychain "
    + "until ohmail is opened again, which discards it before opening anything — and refuses to "
    + "open anything at all if it cannot — so to end it straight away, revoke this device from "
    + "the server's Devices list. The pairing is never included in a backup.",

  /**
   * AND THE MAIL — one sentence per measured state, chosen by what the device answered rather
   * than by which platform this is. "Not measured" has its own line: an app that cannot read the
   * exclusion has not earned the claim, and stating the opposite would be just as false.
   */
  aboutOnDeviceBackup: (state: BackupExclusion): string =>
    state === "excluded"
      ? "The copied mail is not in one either: this app's stored mail is marked to stay out of "
        + "the phone's cloud and computer backups, and this build read that mark back."
      : state === "included"
        ? "The copied mail is: it lives in this app's stored files, which the phone's cloud and "
          + "computer backups include."
        : "Whether the copied mail is included in a backup could not be read on this build, so "
          + "nothing here claims it either way.",

  /* --------------------------------------------- the diagnostic file */

  diagnosticLabel: "Diagnostic file",
  diagnosticWhy:
    "Writes one file about how ohmail is running on this phone: versions, counts, error codes and "
    + "recent log events, never addresses, subjects or folder names. Nothing is sent.",
  diagnosticAction: "Write file",
  diagnosticWriting: "Writing…",
  diagnosticWritten: (path: string): string =>
    `Written to ${path}, beside this phone's copied mail. Nothing was sent. Share it with us `
    + "yourself if you want us to look.",
  diagnosticShare: "Share file",
  diagnosticShareFailed:
    "This phone could not open the share sheet. The file is still where it was written; nothing "
    + "was sent.",
  diagnosticFailed: "The file could not be written. Nothing was sent.",

  /* --------------------------------------------- help & contact */

  helpRow: "Help & contact",
  helpRowSub: "support@ohmail.app · a person answers by mail",
  helpSubject: "Help with ohmail",
  settingsHelpSummary: "Write to us · Diagnostics",
  helpDiag: "Diagnostics",
  helpDiagWhat:
    "This block holds the app version and build, the platform, your account id, which kind of mailbox "
    + "is connected and the kind of its last sync error. It never holds addresses, hosts, subjects, "
    + "folder names or any mail content.",
  helpRemove: "Remove",
  helpRemoved: "Diagnostics removed.",
  helpAddBack: "Add back",
  helpDApp: "App",
  helpDBuild: "build",
  helpDPlatform: "Platform",
  helpDAccount: "Account",
  helpDMailbox: "Mailbox",
  helpDLastSync: "Last sync error",
  helpDNone: "none",
  /** Settings › About's pages on ohmail.app (`ui/about-links.ts`), each opened in the browser. */
  aboutPrivacy: "Privacy policy",
  aboutImprint: "Imprint",
  aboutSupport: "Support page",
  deleteAccountRow: "Delete account",

  /* --------------------------------------------- organizing in the background */

  /**
   * The Android notification, and the one sentence it has to keep true. A standalone phone is
   * the organizer of its mailbox, and Android freezes a backgrounded app; the foreground
   * service keeps it running, and its notification is the only surface saying a mailbox is
   * being organized — dismissing it is how a person ends that. The fourth door promises
   * exactly this: "It organizes while its notification is shown. Dismiss the notification to
   * stop." All three strings are read from this deck when the service starts; Android string
   * resources would be a second copy in two languages.
   */

  /** The channel's name in system notification settings, and nothing else. */
  stateOrganizing: "Organizing",
  /**
   * The notification's body. It names no mailbox: a notice is read on a locked screen by whoever
   * stands there, and the address is the person's own. It says what the phone is doing, and where.
   *
   * It does NOT say "tap to stop". A tap opens the app — the platform's convention for every
   * notification anybody has ever touched — and a body promising otherwise would fire the stop
   * from the open-the-app reflex. The stop is the action button beside it.
   */
  notifBody: "Organizing your mail on this phone.",
  /** The one action. The words of the desktop's own stop verb, so the two cannot drift. */
  notifStop: "Stop organizing",
  /* THE BODY A STOP THAT COULD NOT COMPLETE LEAVES. The notification stays up because the engine
     is still organizing; taking it down would remove every visible sign of a thing that is
     happening, which is the state this sentence exists instead of. */
  notifStopFailed: "Stop did not complete — retrying.",
  /**
   * Battery saver, said once. Under battery saver — or a per-app background restriction —
   * Android may kill the service at any moment with nothing saying why, so this app does not
   * start one: it hands the mailbox back and organizes while open, the iPhone behaviour, true
   * on any phone. The sentence names the setting because that is the thing a person can
   * change, and it does not ask them to change it. Shown once per launch: somebody with
   * battery saver on has it on all day, and a sentence repeated hourly is one nobody reads.
   */
  organizerRestricted:
    "Battery saver does not let ohmail organize in the background on this phone. It organizes "
    + "while the app is open, and hands the mailbox back when you leave.",

  /**
   * THE ASK, AT THE PRESS THAT STARTS ORGANIZING HERE — never at launch. Android's own dialog
   * carries no explanation of its own, so this sentence is shown in front of it, and it states
   * what this build actually does: without the permission the service refuses to start, so the
   * phone organizes only while the app is open. Asked once per install.
   */
  organizerNotifyTitle: "Organizing in the background",
  organizerNotifyWhy:
    "ohmail shows a notification while it organizes your mailbox in the background. Without it, "
    + "organizing stops when you leave the app.",
  organizerNotifyGo: "Continue",
  organizerNotifyNotNow: "Not now",
  /**
   * THE STATE, once this phone may not show that notification — read off the system, not off a
   * remembered refusal. Distinct from `organizerRestricted`, which names battery saver: that
   * sentence was shown for this cause too, and on an Android 13+ first install it was false.
   */
  organizerNotificationsOff:
    "Notifications are off — organizing runs only while the app is open.",
  /* A hand-back the platform froze before it landed: the other install waited for the claim. */
  organizerHandBackLate: (minutes: number) =>
    "When ohmail last left the screen, it could not hand the mailbox back in time, so another "
    + `machine could not take it for up to ${minutes} minutes.`,
  /** The only remaining act: Android never shows the prompt again after a refusal. */
  organizerNotificationsSettings: "Open notification settings",
  /* The gap offer (mail 0151): counted by the person's rules, and nothing moves without the press. */
  gapLetters: (count: number, address: string) => count === 1
    ? `1 letter arrived in ${address}, and no device organized it. File it by your rules?`
    : `${count} letters arrived in ${address}, and no device organized them. File them by your rules?`,
  /* Letters from senders the person has not decided about (mail 0158): the Screener, never the rules. */
  gapStrangers: (count: number, address: string) => count === 1
    ? `1 letter from a sender you have not decided about arrived in ${address}, and no device organized it. Put it in the Screener?`
    : `${count} letters from senders you have not decided about arrived in ${address}, and no device organized them. Put them in the Screener?`,
  gapBoth: (letters: number, strangers: number, address: string) =>
    `${letters === 1 ? "1 letter" : `${letters} letters`} for your rules and `
    + `${strangers === 1 ? "1 from a sender" : `${strangers} from senders`} you have not decided about arrived in ${address}, `
    + "and no device organized them. File them by your rules, and put the new senders in the Screener?",
  gapFile: "File",
  gapScreen: "Screen",
  gapLeave: "Leave",
  gapChanged: "The letters changed since they were counted. The new count is shown.",
  gapFailed: "Couldn't answer — try again.",

  /* ------------------------------------------------------------- new mail */

  wake: "New mail",
  /**
   * THE NO-DISTRIBUTOR SENTENCE — the state this build is actually in, said plainly.
   *
   * It is a sentence and not a disabled switch, because a switch that cannot move is a worse
   * answer than a paragraph that tells you why. It says what a distributor IS (people have not
   * heard of UnifiedPush), that it is the user's choice, and — the part that keeps the claim
   * honest — that the app still gets mail without one. Nothing here promises a future version.
   */
  wakeNoDistributor:
    "No push distributor is chosen on this phone, so nothing wakes this app between visits. "
    + "UnifiedPush distributors are separate apps you choose yourself — no Google or Apple push "
    + "service is involved either way. Mail arrives when you open the app or pull to refresh.",
  /**
   * The same state on iOS, which has no UnifiedPush and where this build asks Apple for no push:
   * nothing to choose, so nothing about choosing.
   */
  wakeNoPushIos:
    "Nothing wakes this app between visits on this phone. Mail arrives when you open the app or "
    + "pull to refresh.",
  /** The desktop-host arm. Same shape: what happens instead, not what is missing. */
  wakeDesktopHost:
    "Wake notifications need a hosted server. Paired with a desktop, this app syncs when you open "
    + "it and when you pull to refresh.",
  /**
   * THE SERVER HAS NO KEYPAIR — the one state whose fix belongs to somebody else.
   *
   * Named as its own sentence rather than folded into `wakeOff` because the action is on the person
   * running the server, and telling them WHICH thing is missing is the difference between a
   * five-minute fix and a support thread. It does not name the environment variables: this is a
   * phone screen, and the self-host guide is where the command lives.
   */
  wakeServerNoKey:
    "This server has not set up a signing key, so it cannot send wake notifications this phone "
    + "would accept. Whoever runs it can generate one — see the self-hosting guide. Mail still "
    + "arrives when you open the app or pull to refresh.",
  /**
   * Registered — every clause measured against what the build does. While the process is
   * alive a wake is handled silently: the JS side syncs and new mail appears. When the app has
   * been swiped away, the connector's service receives the wake in a fresh process with no JS
   * and a native renderer draws one plain "New mail" notice whose tap opens the app — the one
   * thing a content-free wake can honestly show. Either way the signal carries no subject, no
   * sender, no count. The closed-app notice needs the OS notification permission (asked from
   * Android 13 on); the copy says "if you've allowed notifications" so it stays true without it.
   */
  wakeOn:
    "While ohmail is running — open or in the background — your server tells this phone that "
    + "something changed, and the app fetches your mail directly. If you close the app, a plain "
    + "“New mail” notice arrives instead (if you've allowed notifications); tapping it "
    + "opens ohmail. Either way the signal carries no subject, no sender and no count.",
  /**
   * The distributor picker's label and hint.
   *
   * A REAL choice, shown only when the phone has distributors installed — the list comes from the
   * device, so an empty list means the `wakeNoDistributor` sentence and no control at all. Naming
   * two of the common ones is a kindness rather than an endorsement: "install a UnifiedPush
   * distributor" is not an actionable instruction to somebody who has never heard the word.
   */
  wakeDistributor: "Push distributor",
  wakeDistributorHint:
    "The app that carries the wake signal to this phone. You choose it, you can change it, and it "
    + "is the only thing in the path besides your own server.",
  /** Turning the choice off. Says what it costs, since it is the one destructive option here. */
  wakeDistributorNone: "None",
  wakeDistributorNoneHint:
    "Turning this off stops wake notifications and removes the registration from your server.",
  /**
   * THE SERVER KEPT THE ROW. Its own sentence, because the hint above is a CLAIM and the server
   * can refuse it: this phone stops listening either way (the distributor registration is gone),
   * so no wake reaches it, but the row is still there and the server keeps dialling an endpoint
   * that no longer exists until its own prune fires. Saying "removed" over that would be exactly
   * the unearned take-back the rest of this release is about.
   */
  wakeRowRemains:
    "Wake notifications are off on this phone. Your server would not remove the registration, so "
    + "it may keep trying the old address for a while — try again, or revoke this device from the "
    + "server's Devices list.",
  /**
   * The distributor exists and no registration stands. One sentence per real cause. `switched_off` is the
   * person's own doing and no failure: with notifications or new mail switched off on this phone there is
   * nothing to start a closed app for, so the registration is taken down until both are on again.
   */
  wakeOff: (reason: string): string => reason === "endpoint_refused"
    ? "Your distributor's address was refused by the server, so wake notifications are off. Mail "
      + "still arrives when you open the app or pull to refresh."
    : reason === "switched_off"
      ? "Notifications for new mail are switched off on this phone, so nothing wakes ohmail while it is "
        + "closed. Mail still arrives when you open the app or pull to refresh."
      : "Wake notifications could not be set up. Mail still arrives when you open the app or pull to "
        + "refresh.",

  /* ------------------------------------------------- world (phone-specific) */

  /** The Ohbox pin group — resurfaced mail, above everything. */
  groupResurfaced: "Resurfaced",
  /** The badge on a resurfaced conversation somebody has written to since the pin went up. */
  newSinceResurfaced: (n: number) => `${n} new`,
  /** One plain sentence for any rejected write; the optimistic view has rolled back. */
  liveSaveFailed: "That change could not be saved. Try it again.",
  /* A PILE OR TAG PRESS REFUSED 409 `organized_elsewhere`: this phone only reads the mailbox. */
  readerPressRefused: (name: string) =>
    `Nothing changed — this phone only reads this mailbox. ${name} organizes it, and piles and tags are set there.`,
  readerPressRefusedUnknown:
    "Nothing changed — this phone only reads this mailbox. Piles and tags are set where it is organized.",
  /* A mark-read that landed beside a pile the server refused on a mailbox this phone only reads. */
  readerPressReadOnly: "Marked as read. Nothing else changed — this phone only reads this mailbox.",
  readerPressRefusedNobody: "Nothing changed — this phone only reads this mailbox. Nothing organizes it now.",
  liveDecided: (dest: string, target: string) =>
    `${dest} — future mail from ${target} files there automatically.`,
  /** A screen-out that filed a list's claims alone (mail 0150): what it set aside, and that no rule was made. */
  liveDecidedClaims: (dest: string, brand: string) =>
    `${dest} — only the messages that claim to be ${brand}. No rule was made, so the list's other mail stays where it is.`,
  /**
   * A SCREEN-OUT OR SPAM DECIDE THAT SENDS THE ONE-CLICK UNSUBSCRIBE — the webapp's `toastScreened`
   * `unsub` arms, after whatever the press said: with Undo still to come (`sends`, `may`) it says
   * Undo stops the request; sent at once (`sent`, `maysent`), that it cannot be taken back.
   */
  liveAlsoUnsubscribing: (said: string, how: UnsubToast) =>
    how === "sends" || how === "sent"
      ? `${said} ohmail is sending a one-click unsubscribe request for the waiting mail. Sent requests cannot be taken back.`
      : `${said} Where the waiting mail offers one-click unsubscribe, ohmail asks to unsubscribe you. Sent requests cannot be taken back.`,
  /**
   * THE SAME PRESS ON A MAILBOX THIS PHONE DOES NOT ORGANIZE — and it must not say "files".
   *
   * A phone is never the organizer, so a decision made here is recorded for the install that is
   * and applied on its next pass. Nothing has moved and no rule has been written at the moment
   * this is said, which is why it names the machine that owes the work and when rather than
   * reporting a filing. `liveDecided`'s sentence would be a claim about an act that has not
   * happened — the defect this vocabulary exists to keep out of every door.
   */
  liveDecidedElsewhere: (name: string, target: string) =>
    `Decided — ${name} files ${target} on its next pass.`,
  liveDecidedElsewhereUnknown: (target: string) =>
    `Decided — the install that organizes this mailbox files ${target} on its next pass.`,
  /* A decision this phone SENT to the organizer: nothing has moved yet, and the
     sender keeps a mark until the organizer answers. */
  liveDecideSent: (name: string, target: string) =>
    `Sent to ${name} — ${target} is filed there within a few minutes.`,
  liveDecideSentUnknown: (target: string) =>
    `Sent to the install that organizes this mailbox — ${target} is filed there within a few minutes.`,
  /* The sender's mark while the organizer has not answered, and its answer when it refused. The
     refusal and its reasons are the web client's sentences, byte for byte. */
  relayWaiting: (name: string) => `Sent to ${name} — waiting for it to apply.`,
  relayWaitingUnknown: "Sent to the organizer — waiting for it to apply.",
  relayRefused: (reason: string) => `Not applied — ${reason}`,
  relayRefusedUnknown: "Not applied. The organizer did not say why.",
  relayReasonUnauthenticated: "it could not tell the decision came from you",
  relayReasonConflict: "a different decision for the same sender arrived first",
  relayReasonAccountErased: "the account it belonged to is gone",
  relayReasonStale: "it sat unanswered too long",
  relayReasonUnhandledKind: "it does not know how to carry out that decision",
  relayReasonInvalidPayload: "it could not read the decision",
  relayReasonOtherMailbox: "the decision named a mailbox it does not organize",
  /* Above the decision bar on a mailbox another install organizes, before anything is pressed. */
  senderSentThere: (name: string) =>
    `What you decide here is sent to ${name} and applied there within a few minutes.`,
  /* At connect, when the mailbox turned out to be organized by another install: said once, where
     the person lands, because the door promised organizing and this phone reads instead. */
  readingAtConnect: (name: string) =>
    `This phone reads this mailbox. ${name} organizes it, and your Screener decisions and moves here are sent there.`,
  readingAtConnectUnknown:
    "This phone reads this mailbox. Another install organizes it, and your Screener decisions and moves here are sent there.",
  /* The same notice where the Connect's agreement was recorded without a claim. */
  readingAtConnectKept: (name: string) =>
    `This phone reads this mailbox. ${name} organizes it. Your agreement is kept: once ${name} lets go, this phone offers the mailbox and one press takes it.`,
  readingAtConnectKeptUnknown:
    "This phone reads this mailbox. Another install organizes it. Your agreement is kept: once it lets go, this phone offers the mailbox and one press takes it.",
  /* …and where the door also waits to take the mailbox once the claim it was refused over lapses with nothing renewing it. */
  readingAtConnectJoinWaits: (name: string) =>
    `This phone reads this mailbox. ${name} organizes it. Your agreement is kept: if ${name} had already stopped when you connected, this phone takes the mailbox over within minutes while ohmail stays open on it. Otherwise, once ${name} lets go, this phone offers the mailbox and one press takes it.`,
  readingAtConnectJoinWaitsUnknown:
    "This phone reads this mailbox. Another install organizes it. Your agreement is kept: if it had already stopped when you connected, this phone takes the mailbox over within minutes while ohmail stays open on it. Otherwise, once it lets go, this phone offers the mailbox and one press takes it.",
  /* A screening press read back from the list: how many are at the place, and what stays where. */
  liveVerdictKept: (count: number, place: string, kept: number, keptPlace: string, term: string) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${kept === 1 ? "1 stays" : `${kept} stay`} in ${keptPlace} by your rule »${term}«.`,
  liveVerdictKeptDomain: (count: number, place: string, kept: number, keptPlace: string, domain: string, term: string) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${kept === 1 ? "1 stays" : `${kept} stay`} in ${keptPlace} by your rule for everyone at ${domain}, subject contains »${term}«.`,
  liveVerdictKeptDomainBody: (count: number, place: string, kept: number, keptPlace: string, domain: string, term: string) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${kept === 1 ? "1 stays" : `${kept} stay`} in ${keptPlace} by your rule for everyone at ${domain}, text contains »${term}«.`,
  liveVerdictKeptMany: (count: number, place: string, kept: number) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${kept === 1 ? "1 stays" : `${kept} stay`} where your rules file them.`,
  liveVerdictStill: (count: number, place: string, still: number, stillPlace: string) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${still === 1 ? "1 is" : `${still} are`} still in ${stillPlace}.`,
  liveVerdictStillSpread: (count: number, place: string, still: number) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${still === 1 ? "1 is" : `${still} are`} still in several places.`,
  liveVerdictUndecided: (count: number, place: string, still: number, stillPlace: string, term: string) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${still === 1 ? "1 is" : `${still} are`} still in ${stillPlace}, where your rule for text containing »${term}« may keep ${still === 1 ? "it" : "them"}.`,
  liveVerdictStillLegacy: (count: number, place: string, still: number, folder: string, stillPlace: string) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place} · ${still === 1 ? "1 is" : `${still} are`} still in the folder ${folder}, the old name of ${stillPlace}.`,
  liveVerdictApplying: (count: number, place: string) =>
    `${count === 1 ? "1 is" : `${count} are`} in ${place}. ohmail is applying the rule to the rest of their mail in your mailbox.`,
  liveDecideFailed: (sender: string) =>
    `That decision could not be saved — ${sender} is still waiting.`,
  /* A sheet press whose letter moved, and whose rule the server refused or has not taken yet. */
  liveRuleFailedMoved: (place: string, target: string) =>
    `${place} — this message moved, but the rule couldn't be made. Future mail from ${target} is unchanged.`,
  /* A Screening press about one of the account's own addresses: refused here and by the server. */
  liveOwnAddress: "That's your own address. Rules sort mail from other people.",
  liveDecideUndoLate: "Too late to undo — that decision has already been sent.",
  /* A later press about the same sender replaced this one before anything was sent. */
  undoReplaced: "A later choice for this sender replaced this one, so there is nothing to undo here.",
  /* The same, where the replaced press moved letters: they come back, and the later choice stands. */
  undoReplacedLetterBack: "The mail is back where it was. A later choice for this sender decides where their mail goes.",
  liveReleased: (n: number, dest: string) =>
    `Released ${n} held message${n === 1 ? "" : "s"} to ${dest}. No rule was changed.`,
  liveReleasedRuled: (n: number, dest: string) =>
    `Released ${n} held message${n === 1 ? "" : "s"} to ${dest} — the holding rule now files there too.`,
  liveReleasedAddress: (n: number, dest: string, domain: string) =>
    `Released ${n} held message${n === 1 ? "" : "s"} to ${dest} — this sender is allowed there from now on; the rule for ${domain} still screens everyone else there.`,
  liveReleaseRuleStands: (sender: string, domain: string) =>
    `Nothing changed — the rule for ${domain} decides mail from ${sender}. Keep it or narrow it first under Settings → Rules.`,
  liveAskAgain: (sender: string) => `Ask me again — ${sender} is back in Waiting.`,
  liveReleaseFailed: (sender: string) =>
    `That release could not be saved — mail from ${sender} is where it was.`,
  livePileAdded: (title: string) => `${title} — added.`,
  livePileFailed: (title: string) => `${title} — could not be saved. Try it again.`,
  /** The reading pane while the full text is on its way / when the fetch was refused. */
  liveBodyLoading: "Loading the whole message…",
  liveBodyFailed: "Only the preview could be loaded. Reopen to try again.",
  /**
   * The other two markers, and the one that is not terminal. A spam verdict's husk is the verdict's
   * sentence ONLY while the message is in the spam pile; moved out, its text is on its way back
   * from the mail server and the reader says that ({@link liveBodyJunkLoading}), bounded.
   * The web reader's sentences, word for word.
   */
  liveBodyWithheldJunk:
    "Not stored here — your spam verdict filed this message to the Junk folder on your own mail server. It lives on there; this is the preview.",
  liveBodyWithheldExpunged:
    "No stored copy left — every copy of this message is gone from the folders ohmail reads on your mail server: deleted there, or moved elsewhere by another mail app. Its preview and the other words ohmail kept from it went with its text; until you remove the mailbox or delete your account, ohmail keeps who sent it and to whom, its subject and date, the letters it answered, the names of its files, how it was filed and the trackers found in it.",
  /** Over the download ceiling: only its headers were read. The web reader's sentence, word for word. */
  liveBodyWithheldTooLarge:
    "Not downloaded — this message is larger than 64 MB, the most ohmail downloads, so its text and files are not shown here. Open it in your mail provider.",
  liveBodyJunkLoading: "Loading this message from your mail server…",
  /**
   * A meeting invitation whose event cannot be shown: the web reader's generic sentence word for
   * word; the web-link stub's sentences name no provider, as nothing in this deck does.
   */
  invitationWithoutEvent: "This is a meeting invitation, but the event itself is not attached.",
  invitationOwaLink: "This meeting invitation arrived as a web link instead of the event.",
  invitationOwaRemedy:
    "To receive invitations with the event attached, choose “Send meeting invitations in iCalendar format” in your mail account’s web settings under POP and IMAP, or ask your administrator.",
  invitationOwaOpenSetting: "Open the setting in your browser",
  /* The event card: the web's `icsEvent` words, word for word. */
  icsRequest: "Invitation",
  icsCounter: "Proposed new time",
  icsCancelled: "Cancelled",
  icsAccepted: "Accepted",
  icsDeclined: "Declined",
  icsTentative: "Tentative",
  icsReply: "Reply",
  icsEvent: "Event",
  icsAllDay: "All day",
  icsPreviously: "was",
  icsInvited: (count: number) => `${count} invited`,
  icsDaily: "Every day",
  icsEveryNDays: (n: number) => `Every ${n} days`,
  icsWeekly: "Weekly",
  icsWeeklyOn: (days: string) => `Weekly on ${days}`,
  icsEveryNWeeks: (n: number) => `Every ${n} weeks`,
  icsEveryNWeeksOn: (n: number, days: string) => `Every ${n} weeks on ${days}`,
  icsMonthly: "Monthly",
  icsEveryNMonths: (n: number) => `Every ${n} months`,
  icsYearly: "Yearly",
  icsEveryNYears: (n: number) => `Every ${n} years`,

  /* ------------------------------------------------- the mail body's frame */

  /** The blocked-content notice — the web reader's sentences, word for word. */
  mailEventAdd: "Add",
  mailEventDismiss: "Dismiss calendar suggestion",
  mailEventOnCalendar: "On calendar",
  mailEventQueued: "Waiting to add to calendar",
  mailEventFailed: "The calendar did not take this change.",
  mailImagesCaption: "Images blocked",
  mailTrackerCaption: "Tracker blocked",
  mailImagesBlockedOne: "1 remote image blocked.",
  mailImagesBlockedMany: (n: number) => `${n} remote images blocked.`,
  mailPixelOne: "One of them is a tracking pixel.",
  mailPixelMany: (n: number) => `${n} of them are tracking pixels.`,
  mailPixelOnly: "A tracking pixel was blocked.",
  /** Said once images are shown, where the beacons alone were still refused. */
  mailPixelsRefused: (n: number) => `${n} tracking pixels were blocked.`,
  mailSheetBlockedOne: "A remote stylesheet was blocked, so this message may look plain.",
  mailSheetBlockedMany: (n: number) =>
    `${n} remote stylesheets were blocked, so this message may look plain.`,
  /** Said before the press where no server fetches the pictures (`mail/remote-images.ts`). */
  mailImagesFromPhone: "Images load from this phone, so each sender sees its network address.",
  mailImagesFromComputer:
    "Images load through your computer, so each sender sees its network address.",
  /** The server did not record the press; nothing was fetched. */
  mailImagesRefused: "Couldn't load the images. Try again.",
  /** The images arrived but the document with them was refused; the one drawn before them stays. */
  mailImagesTooLarge:
    "With its images this message is too large to render safely, so they are not shown.",
  mailShowImages: "Show images",
  mailShowAsText: "Show as text",
  mailShowOriginal: "Show original",
  /** A dark reader's per-message flip — the web's `mailBody.darkOriginal` / `darkAdapt` and their titles. */
  mailDarkOriginal: "Original",
  mailDarkAdapt: "Adapt to dark",
  mailDarkOriginalTitle: "Show this message in its original colours",
  mailDarkAdaptTitle: "Adapt this message to the dark theme",
  /** The press under a body drawn a page at a time — the web's `bodyText.more`, word for word. */
  bodyShowMore: (percent: number) => `Show more (${percent}% shown)`,
  /** The quoted-history toggle under a body — the web's `bodyText.show` / `bodyText.hide`, word for word. */
  bodyHistoryShow: "Show history",
  bodyHistoryHide: "Hide history",
  mailOversize:
    "This message's HTML part is too large to render safely. Showing the plain-text version.",
  /** The frame's layout never settled at this width (or never reported): not a size, so not "too large". */
  mailLayoutUndrawn: "This message's layout could not be drawn on this screen. Showing the plain-text version.",
  /** The html part could not be read (a pass threw on it): this one letter is shown as text. */
  mailUnreadable: "This message's HTML part could not be read. Showing the plain-text version.",
  /** The link confirm — the destination said out loud before anything leaves the app. */
  /** What a screen reader calls a picture in a letter that the sender gave no alt text. */
  mailPicture: "Picture",
  mailOpenLinkTitle: "Open this link?",
  mailOpenLinkOpen: "Open",
  mailOpenLinkCancel: "Cancel",
  linkOpenRefused: "Nothing on this phone can open that link.",
  /** The attachment strip: the body's own pictures wear this quiet tag. */
  attachmentEmbedded: "embedded",
  /** The tile's accessible name when the part is the body's own picture. */
  attachmentEmbeddedLabel: (name: string) => `${name}, embedded`,
  attachmentOpening: "Opening…",
  attachmentTooLarge: "This file is too large to open here.",
  /** A file that could not be fetched: one sentence per side that failed, and the tap only where it can help. */
  attachmentFaultOhmail: "ohmail couldn't fetch this file.",
  attachmentFaultBusy: "ohmail already has this mailbox's connections open.",
  attachmentFaultUnreachable: "Your mail server didn't answer.",
  attachmentFaultServerBusy: "Your mail server isn't serving this mailbox right now.",
  attachmentFaultNotSecured: "Your mail server wouldn't secure the connection, so the file wasn't fetched.",
  attachmentFaultLoginRefused: "Your mail server refused the sign-in. Check the mailbox's password in Settings.",
  attachmentFaultReconnect: "This mailbox's sign-in has expired. Reconnect it in Settings.",
  attachmentFaultNotSignedIn: "This mailbox isn't signed in here. Sign in again in Settings.",
  attachmentFaultGone: "This message is not where your mailbox had it. It moved or was deleted.",
  attachmentFaultRefused: "ohmail can't fetch this file here.",
  attachmentFaultOffline: "Couldn't reach ohmail. Check your connection.",
  attachmentFaultSignedOut: "Your session ended. Sign in again.",
  attachmentTapToRetry: "Tap to try again.",
  attachmentRetryingSoon: "Trying again shortly.",
  attachmentShareRefused: "Nothing on this phone can open this file.",
  /** The frame's accessible name — what a screen reader calls the document region. */
  mailFrameLabel: "Message content",

  /* -------------------------------------------------------- message actions */

  routedBy: "Why it landed here",
  openMessage: "Open",
  back: "Back",

  /*
   * The message verbs — the webapp's action bar, word for word. Every label below is the
   * webapp catalogue's own string (`apps/webapp/messages/en.json`: `ohbox.action*`,
   * `ohbox.resurface*`, `ohbox.move*`, `screening.action`, `message.menuForward`, `reply.*`,
   * `tag.*`), so an open message is named the same on the phone as in the browser and on the
   * desktop. `test/action-parity.test.ts` derives the verb list from the webapp's source and
   * holds the equality — a wording change there is a red test here, never a silent drift.
   */
  actionReply: "Reply",
  actionReplyAll: "Reply all",
  actionForward: "Forward",
  actionLater: "Later",
  actionSetAside: "Park",
  actionResurface: "Resurface",
  actionTag: "Tag",
  actionScreening: "Screening",
  actionMove: "Move",
  actionMarkRead: "Mark read",
  actionMarkReadCount: (n: number) => (n === 1 ? "Mark 1 unread message as read" : `Mark ${n} unread messages as read`),
  actionMarkUnread: "Mark unread",
  actionDone: "Done",
  actionMore: "More",
  mailBackToTop: "Back to top",
  /** The fifth tab. Its own key rather than {@link actionMore}'s: a destination, not a verb. */
  tabMore: "More",
  /** What a standalone phone calls itself on its own screens. The claim keeps its constant. */
  standaloneName: "ohmail on a phone",
  /*
   * DELETE — the product rule verbatim (packages/core/src/adapters/imap-types.ts, mail 0065):
   * delete files the message to the provider's own \Trash and NEVER expunges. The webapp's
   * reading pane carries the verb too now (the §16 UI wave), and its catalogue mirrors these
   * exact sentences (`ohbox.actionDelete` family in `messages/en.json`) —
   * `test/folders-parity.test.ts` pins the two word for word. There is no un-delete on the
   * wire, so the confirm stays AND the press opens a window (`state/held-delete.ts`): the
   * pill's Undo cancels a delete not yet sent — the only undo this wire can honour.
   */
  actionDelete: "Delete",
  deleteAsk: "Move to Trash.",
  deleteNote:
    "It moves to the Trash folder on your own mail server — ohmail never erases mail. Your mail server's Trash rules apply from there.",
  toastMovingToTrash: "Moving to Trash.",
  toastMovingToTrashMany: (count: number) => `Moving ${count} messages to Trash.`,
  toastDeleted: "Moved to Trash.",
  deleteFailed: "That delete could not be saved — the message is where it was.",
  /*
   * UNDO (the 0.20 review, the phone half) — the pill's verb and its two settlements, the webapp's
   * words (`ohbox.undo` / `ohbox.toastUndone` / `ohbox.deleteUndone`). The delete's undo is a
   * WINDOW (nothing was sent, so "Not deleted" is exact); every other verb's undo dispatches
   * the wire's own inverse and settles as "Undone." or the ordinary failure sentence.
   */
  undo: "Undo",
  toastUndone: "Undone.",
  deleteUndone: "Not deleted — the message is where it was.",
  /* Said when the undo could not be saved on this device: the delete went ahead, Trash has it. */
  deleteUndoLost: "Couldn’t save Undo.",
  /**
   * MOVE'S OWN SETTLEMENT, because Move takes back two things. The mail is reversed on the wire
   * and the sender's RULE was never sent — a window, like the delete's — so the sentence names
   * both. Only where the cancel actually took: past the window the rule was made and its inverse
   * takes it back, so the plain "Undone." is the true one (`state/live.ts#move`).
   */
  toastRoutingUndone: "The mail is back where it was, and no rule was made.",
  /**
   * A LAUNCH FINISHING A KILLED SESSION'S MOVES. The press was on disk before its Undo was
   * offered, so the next launch makes it and says so; past a day it is not made, and said.
   */
  routingReplayedTo: (n: number, place: string) =>
    n === 1
      ? `Moved 1 message to ${place} that was waiting when ohmail closed.`
      : `Moved ${n} messages to ${place} that were waiting when ohmail closed.`,
  routingReplayed: (n: number) =>
    n === 1
      ? "Moved 1 message that was waiting when ohmail closed."
      : `Moved ${n} messages that were waiting when ohmail closed.`,
  routingReplayExpired: (n: number) =>
    `${n === 1 ? "1 filing rule was" : `${n} filing rules were`} never made — too much time passed since you asked. File that mail again if you still want the rule.`,
  /* A LAUNCH DROPPING A DELETE a killed session left past a day: the Move's rule, one verb over. */
  deleteReplayExpired: (n: number) =>
    `${n === 1 ? "1 message was" : `${n} messages were`} not moved to Trash — too much time passed since you asked. Delete it again if you still want it there.`,
  /* A LAUNCH THAT COULD NOT FIND a message a killed session's delete named (a History or Search row). */
  deleteReplayGone: (n: number) =>
    `${n === 1 ? "1 message was" : `${n} messages were`} not moved to Trash — this phone could not find ${n === 1 ? "it" : "them"} when the app started again. Delete ${n === 1 ? "it" : "them"} again if you still want ${n === 1 ? "it" : "them"} there.`,
  /** THE OHBOX'S UNDECIDED-SENDER OFFER — the web's `screener.unscreened*` sentences, word for word. */
  unscreenedLead: (n: number, atLeast?: boolean) =>
    `${atLeast ? "At least " : ""}${n === 1
      ? "1 message from a sender you have not decided about is still in the Inbox on your mail server."
      : `${n} messages from senders you have not decided about are still in the Inbox on your mail server.`}`,
  unscreenedAll: (n: number) => `Screen ${n}`,
  unscreenedMoved: (n: number) => `Screened ${n}. Your organizer moves them on the next pass.`,
  unscreenedMovedNone: "Nothing left to screen.",
  unscreenedFailed: "Could not screen that mail. Try again.",
  /** THE NOTE ON NEWS AND RECEIPTS — the web's `screener.pileUnscreened*` sentences, word for word. */
  pileUnscreenedLead: (n: number, pile: string, atLeast?: boolean) =>
    `${atLeast ? "At least " : ""}${n === 1 ? `1 letter in ${pile} comes from a sender you haven't screened yet` : `${n} letters in ${pile} come from senders you haven't screened yet`}`,
  pileUnscreenedLine: "Screen sends them to the Screener, where you decide once per sender. Nothing is deleted.",
  pileUnscreenedDismiss: "Not now",
  /** The deliberate read/unread, spoken so the pill has a sentence to ride (silent before the undo work). */
  toastRead: "Marked as read.",
  toastReadPartial: (done: number, of: number) => `Marked ${done} of ${of} as read.`,
  toastUnread: "Marked as unread.",
  /*
   * MARK ALL READ — the webapp's `markAll` namespace, sentence for sentence: the
   * control, its spoken count, and the settled sentence whose pill carries the one undo.
   */
  markAll: "Mark all read",
  markAllAria: (n: number) => `Mark all ${n} unread message${n === 1 ? "" : "s"} read`,
  markAllAriaFresh: (n: number) => `Mark all ${n} message${n === 1 ? "" : "s"} new since you were here as read`,
  markAllDone: (n: number) => `Marked ${n} message${n === 1 ? "" : "s"} read`,
  /*
   * TRASH — the place deleted mail can be put back from (the webapp's `trash` namespace,
   * sentence for sentence where the surface is the same). The rows are off-mirror
   * (a delete tombstones the row everywhere), so the phone's tail states what the list holds
   * exactly as the web's foot does, and the reading card states the stored-preview boundary —
   * this build reads no deleted body from the server.
   */
  trashTitle: "Trash",
  trashEmptyTitle: "Nothing in Trash.",
  trashEmptyHint: "Mail you delete in ohmail appears here.",
  trashUnavailable: "Trash is not available here.",
  trashFoot:
    "Mail you deleted in ohmail — the only deleted mail ohmail can put back. Mail trashed in other apps stays in your mail server's Trash, and your mail server decides how long Trash keeps it.",
  trashDeletedAt: (when: string) => `Deleted ${when}`,
  /** The reading card's sender line — name and address joined; each language owns the join. */
  trashFromLine: (name: string, address: string) => `${name} · ${address}`,
  trashRestoresTo: (place: string) => `Restore puts it back in ${place}.`,
  trashRestore: "Restore",
  trashRestoring: "Restoring…",
  trashToastRestoring: (place: string) => `Restoring to ${place}…`,
  /** The server answered `pending: false`: the move is already done. */
  trashToastRestored: (place: string) => `Restored to ${place}.`,
  trashToastRestoreFailed: "Couldn't restore — it's still in Trash.",
  trashToastRestoreGone: "It's no longer in Trash.",
  trashNoErase: "ohmail never erases mail — to remove it for good, use your own mail client.",
  trashListFailed: "Trash couldn't be read just now.",
  trashRetry: "Try again",
  trashShowOlder: "Show older",
  trashRowGone: "That message is no longer in Trash.",
  trashPreviewNote: "This is the stored preview — restore the message to read all of it.",
  /** The resurface horizon chooser (`ohbox.resurface*`). */
  resurfaceWhen: "Resurface when?",
  resurfaceNow: "Now",
  resurfaceTomorrow: "Tomorrow",
  resurfaceNextWeek: "Next week",
  resurfacePick: "Pick a date",
  /** The hour the three dated answers land at (mail 0110) — the webapp strip's own word,
   *  standing over the sheet's first row and over the half-hour list it opens. */
  resurfaceTime: "Time",
  /** The night the clocks skip the chosen hour: the row books the next one that exists, and says
   *  so before the press. The webapp strip's `ohbox.resurfaceSkipNote`, word for word. */
  resurfaceSkipNote: (horizon: string, booked: string, asked: string) =>
    `${horizon} lands at ${booked} — the clocks skip ${asked} that night.`,
  /** The move panel (`ohbox.moveLabel` / `ohbox.moveCancel`); destinations are `place*`. */
  moveLabel: "move to",
  moveCancel: "Cancel",
  /** The place names the move panel files to — the webapp's `PLACE_LABEL` (format.ts PLACE_EN). */
  placeOhbox: "Ohbox",
  placeReads: "News",
  placeReceipts: "Receipts",
  placeScreened: "Screened out",
  placeSpam: "Spam",
  /** The verbs' toasts — `ohbox.toast*`, each one sentence. */
  toastQueued: "Queued in Answer Later",
  toastUnqueued: "Out of Answer Later",
  toastAside: "Parked",
  toastUnparked: "Out of Parked",
  toastResurface: (when: string) => `Resurfaces ${when}`,
  toastResurfaceCleared: "Resurface cancelled",
  toastResurfaceNow: "Back at the top",
  toastResurfaceDone: "Done — filed under Earlier",
  /* SEND + DONE’s one sentence: the send happened AND the source was filed. */
  toastSentAndDone: "Sent · marked done",
  toastMoved: (place: string) => `Moved to ${place}.`,
  /**
   * A MOVE THAT ALSO DECIDES THE SENDER — the web's `screening.toastRuledMoved` and
   * `toastRuledFuture`, word for word: the letter moved and their future mail follows it, or the
   * letter was already filed there and only the rule changed. `toastMoved` stays the one-off's.
   */
  toastRuledMoved: (place: string, n: number, sender: string) =>
    `${place} — ${n === 1 ? `1 message from ${sender} moved` : `${n} messages from ${sender} moved`}. Future mail from them files there too. The rest of their mail here stays where it is.`,
  toastRuledFuture: (place: string, sender: string) =>
    `${place} — future mail from ${sender} files there too. Mail already here stays where it is.`,
  /**
   * Said when a Move press has nothing to do — the mail is already in that place and no rule
   * sends it anywhere else. The press used to return in silence, which is how "Move → Ohbox did
   * nothing" was reported on the desktop.
   */
  toastMoveAlready: (place: string) => `Already in ${place}.`,
  /**
   * A MOVE OR DELETE ON A MAILBOX THIS PHONE ONLY READS. The server records the press for the
   * install that organizes the mailbox and answers 202; nothing has moved and nothing is in the
   * bin, so these say what happened rather than what was asked for. The named and unnamed forms
   * are the three-state holder shape every sentence in this family already has.
   */
  toastMoveQueued: (place: string, holder: string) =>
    `Queued for ${holder} — it goes to ${place} on the next pass.`,
  toastMoveQueuedUnknown: (place: string) =>
    `Queued for the organizer — it goes to ${place} on the next pass.`,
  toastDeleteQueued: (holder: string) => `Queued for ${holder} — it is deleted on the next pass.`,
  toastDeleteQueuedUnknown: "Queued for the organizer — it is deleted on the next pass.",
  /** Pressed again while the first request is still waiting, and past the engine's stated bound. */
  /** ANY press the server recorded for the organizing install — the one sentence every verb
   *  that used to say "done" over a recorded request now says. Move and Delete keep their own
   *  wording because they can name the place and the act. */
  pressQueuedForOrganizer: (holder: string) =>
    `Queued for ${holder} — it happens on the next pass.`,
  pressQueuedForOrganizerUnknown: "Queued for the organizer — it happens on the next pass.",
  organizerStillWaiting: (holder: string) => `Still waiting for ${holder}.`,
  organizerStillWaitingUnknown: "Still waiting for the organizer.",
  /** The reply / forward composer (`reply.*`). */
  replyRecipientLabel: "To",
  replyChangeRecipients: "Change recipients",
  replyTo: (name: string) => `Reply to ${name}`,
  replyToAll: (names: string) => `Reply to ${names}`,
  replyCcLine: (names: string) => `Cc ${names}`,
  replyPlaceholder: "Reply",
  replySend: "Send",
  /* SEND + DONE — the second send action, beside Send under the same lock. */
  sendAndDone: "Send + Done",
  replyCancel: "Cancel",
  /* Offered in place of Cancel while a send waits; closing the sheet keeps the send (`send-cancel.ts`). */
  cancelSend: "Cancel send",
  sendCancelled: "Send cancelled. Nothing was sent.",
  sendCancelledInDrafts: "Send cancelled. The message is in Drafts.",
  sendCancelledNotKept: "Send cancelled. Nothing was sent, but the words could not be kept as a draft.",
  replySending: "Sending…",
  replyCopyWaiting: "Waiting for the mailbox copy.",
  replySent: "Sent",
  /* WHEN THE SERVER ANSWERED FROM AN EARLIER PRESS. A second press under a resumed send key
     is answered from the first reservation, so what left is the earlier message — never two
     copies, and never a confirmation that names words nobody sent. Said only when the server
     states it AND this press carried different words; either alone is an ordinary send. */
  replyEarlierWent: "This reply had already been sent. Your newer text was not sent as a second copy.",
  earlierGoing: "An earlier version of this message is already being sent. Your newer text will not be sent as a second copy.",
  replyQueued: "Not sent yet. ohmail is still trying.",
  /* The server accepted the send and its submission is still running (the web's `statusSendingLong`). */
  replySendingLong: "Still sending.",
  /* A send pressed with no network waits in the outbox and goes once it is back (`send-waits.ts`). */
  replyQueuedOffline: "Not sent yet. This phone has no network; the message goes when it is back.",
  replyUnverified: "We couldn't confirm this send. Check your Sent folder before sending it again.",
  /* The server holds the send: sent, or still being handed to the mail server. Never "withdrawn". */
  replyAlreadySent: "Too late to cancel. This message is already on its way.",
  /* The server could not be asked about a send that may have left; the Cancel is asked again. */
  replyCancelUnreachable: "Couldn't reach the server to cancel. ohmail will keep asking and will not send this again.",
  /* A send with no row, cancelled from Drafts while the server could not be asked. */
  replyCancelUnreachableKept: "Couldn't reach the server to cancel. ohmail will keep asking and will not send this again. The words are kept as a draft.",
  replyCancelUnreachableNotKept: "Couldn't reach the server to cancel, and the words could not be kept as a draft. ohmail will keep asking and will not send this again.",
  replyFailed: "Sending didn't work. Try again.",
  /* A send that never got past securing the connection or signing in: nothing left, and why. */
  replyNotSecured: "Not sent. The connection to your mail server couldn't be secured.",
  replyLoginRefused: "Not sent. Your mail server refused the sign-in.",
  replyUnreachable: "Not sent. Your mail server couldn't be reached.",
  /* Past the draft limit (413): nothing left, and no retry helps until the text is shorter. */
  replyTooLong: (size: string) => `Not sent. It's too long to send — the limit is ${size}. Shorten it and send again.`,
  replyTooLarge: "Not sent. It's too large to send. Remove a file or shorten it, then send again.",
  /** A staged file's upload, refused: the grant, the storage or the upload itself. */
  replyStagingRefused: "Not sent. Files this large can't be uploaded from this phone. Your draft is kept; remove the largest files and send again.",
  replyStagingUnreachable: "Not sent. A file could not be uploaded. Check your connection and send again.",
  replyStagingFailed: "Not sent. A file could not be uploaded. Send again.",
  /* It took the dial and would not serve it now, past the send's own retries. */
  replyBusy: "Not sent. Your mail server is busy and wouldn't take it right now. Try again in a moment.",
  replyNotSignedIn: "Not sent — your draft is kept. This mailbox isn't signed in here. Sign in again in Settings.",
  /* A FORWARD LISTS THE ORIGINAL'S FILES (`compose/forward-files.ts`); a forward never says "total". */
  forwardFilesHead: "Forwarded with it",
  forwardFilesLine: (kept: string, more: string) => `Forwarded files: ${kept}. Up to ${more} more from this phone.`,
  forwardFilesAllGo: (size: string, more: string) =>
    `Forwarded files: ${size}. All of them go with it. Up to ${more} more from this phone.`,
  forwardFilesNone: (more: string) => `Up to ${more} from this phone.`,
  forwardFilesReading: "Reading the letter's files…",
  forwardFilesUnreadKept: "The letter's files could not be read here. The ones you kept go with it.",
  forwardFilesUnreadAllGo: "The letter's files could not be read here. All of them go with it.",
  /* A choice made earlier that the server said it cannot honour. */
  forwardFilesRemovedGo: (size: string, more: string) =>
    `Forwarded files: ${size}. Your server sends all of them, the ones you removed too. Up to ${more} more from this phone.`,
  forwardFilesUnreadRemovedGo: "The letter's files could not be read here. Your server sends all of them, the ones you removed too.",
  forwardFilesTooLarge: (limit: string) => `The forwarded files are over ${limit}. Remove some to send it.`,
  forwardTotalTooLarge: (limit: string) => `This is over the ${limit} your mail server takes. Remove some files to send it.`,
  replyForwardPartsUnsupported: "Not sent. Your server sends every file of a forward and can't leave out the ones you removed.",
  replyForwardPartsChanged: "Nothing was sent. The files of the message you're forwarding changed. Open it again and forward it.",
  replyForwardOriginalUnavailable: "Not sent. The original could not be loaded, so it was not forwarded.",
  replySentElsewhere: "Not sent: this draft already went from another device.",
  composeSentElsewhere: "This draft was sent from another device. Anything you type now is kept as a new draft.",
  composeSendAsNew: "Send as a new letter",
  replyChangedElsewhere: "Not sent: this draft was changed on another device. What you typed is kept as a new draft.",
  replyChangedElsewhereUnsaved: "Not sent: this draft was changed on another device. What you typed is still here and not saved yet.",
  replyChangedElsewhereLater: "Not sent: this draft was changed on another device. What you typed is kept on this phone and saved as a new draft when it can be.",
  composeKeptChangedElsewhere: "This draft was changed on another device. What you typed here is kept as a new draft.",
  replyDeletedElsewhere: "Not sent: this draft was deleted on another device.",
  composeDeletedElsewhere: "This draft was deleted on another device. Anything you type now is kept as a new draft.",
  /* The refused send while this phone cannot reach its mail server — said in the composer. */
  composeNotSentOffline: "Not sent. This phone can't reach your mail server. It's kept in Drafts — send it again once you're back online.",
  /* Send pressed again over an unconfirmed send: a second copy could reach them twice. */
  replyUnverifiedAgain: "Not sent again. The first send may already have gone, so check your Sent folder first.",
  /**
   * PHONE-ONLY: the held sheet's Send again and Close. Send again looks in Sent first; a mail server
   * that keeps no sent mail cannot be looked in, and the sentence says what that costs.
   */
  replyUnverifiedSendAgain:
    "Send again looks in your Sent folder first and sends it only if it isn't there. If your mail server doesn't keep sent mail, it may arrive twice.",
  replyUnverifiedClose: "Close",
  /* THE COMPOSER'S ATTACHMENTS — the webapp's `compose.attach*` keys, mirrored (the phone has
     two pickers where the web has one input, so the verb splits in two). The cap sentence's
     number comes from the ONE shared bound (`composeAttachCap`, client-engine). */
  attachFile: "Attach files",
  attachPhoto: "Attach a photo",
  attachCap: (size: string) => `Up to ${size} total`,
  attachRefused: (size: string) =>
    `Some files were not added — they would have put the total over ${size}.`,
  attachUnreadable: "Some files couldn't be read and were not added.",
  attachDuplicate: (filenames: string) => `Already attached: ${filenames}`,
  photoNamed: (stamp: string) => `Photo ${stamp}`,
  attachRemove: (filename: string) => `Remove ${filename}`,
  /* The picker itself refused — said by name, never a press that does nothing. */
  attachUnavailable: "Files can't be picked on this device right now.",
  /* The send lock's told refusal — the webapp's `compose.needContent`, byte for byte. */
  composeNeedContent: "Write something or attach a file.",
  forwardHead: "Forward — you pick who receives it",
  /* The forward ask on a `no_forward` message — the webapp's `reply.forwardAsk`, word for word. */
  forwardAskOtp: "ohmail flagged this message as containing a one-time code.",
  forwardAskVerification: "ohmail flagged this message as an account verification.",
  forwardAskPasswordReset: "ohmail flagged this message as a password reset.",
  forwardAskSecurityAlert: "ohmail flagged this message as a security alert about an account.",
  forwardAskSensitive: "ohmail flagged this message as sensitive.",
  forwardAskQuestion: "Forward it anyway?",
  forwardTo: "To",
  /** A new mail's copies, and the press that adds them — the web composer's words. */
  composeCc: "Cc",
  composeBcc: "Bcc",
  composeAddCopies: "Cc, Bcc",
  forwardToPlaceholder: "name@example.org, …",
  forwardNotePlaceholder: "Add a note (optional)",
  forwarded: "Forwarded",
  forwardedTo: (name: string) => `Forwarded to ${name}`,
  forwardEarlierWent: "This forward had already been sent. Your newer text was not sent as a second copy.",
  /* A MAIL THAT ANSWERS NOTHING — the same composer with no parent, so it asks the two
     things a reply already knows: who it goes to, and what it is about. */
  composeNew: "New mail",
  rowSentTo: (name: string) => `Me → ${name}`,
  rowSentToMore: (name: string, more: number) => `Me → ${name} +${more}`,
  composeNewHead: "New mail",
  composeSubject: "Subject",
  composeSubjectPlaceholder: "What it's about (optional)",
  composeFromLabel: "From",
  composeAiDraftLabel: "AI draft",
  composeDraftLabel: "Draft",
  composeReplyPaperHint: "Reply, or a few words for Draft reply",
  composePaperPlaceholder: "Write, or a few words to draft from",
  composeBodyPlaceholder: "Write your message…",
  composeToPlaceholder: "name@example.org, …",
  /** A suggested recipient, read out: what the press adds. */
  composeSuggestion: (name: string, address: string) => (name === "" ? `Add ${address}` : `Add ${name}, ${address}`),
  composeFrom: (address: string) => `From ${address}`,
  /** A new mail on an account with several addresses: the From line opens the list of them. */
  composeFromChange: (address: string) => `From ${address}. Choose another address`,
  composeFromList: "Addresses this mail can leave from",
  /** A draft kept from a removed mailbox leaves from another one (`compose-sender.ts`). */
  composeFromSubstituted: (was: string) => `${was} is disconnected, so this message sends from the address above.`,
  composeFromSubstitutedUnknown: "The address this draft was written from is disconnected, so it sends from the address above.",
  composeSent: "Sent.",
  composeEarlierWent: "This message had already been sent. Your newer text was not sent as a second copy.",
  /** PHONE-ONLY: a delivered letter whose Sent copy could not be written, and why (`""`: no reason given), after what it says. */
  sentCopyMissing: (reason: string, said: string) => `${said} ${
    reason === "too_big" ? "Your mail server would not keep a copy this large in your Sent folder. The message went out; nothing to send again."
      : reason === "full" ? "Your mailbox on your mail server is full, so no copy was saved in your Sent folder. The message went out; free up space there."
        : reason === "refused" ? "Your mail server refused the copy for your Sent folder, so none was saved there. The message went out; nothing to send again."
          : reason === "unreachable" ? "Your mail server could not be reached to save the copy in your Sent folder. The message went out; nothing to send again."
            : "The copy for your Sent folder could not be saved. The message went out; nothing to send again."}`,
  /** PHONE-ONLY: a delivered letter whose Sent copy is still owed, for the reason its server gave. */
  sentCopyWaiting: (reason: string, said: string) => `${said} ${
    reason === "full" ? "Your mailbox on your mail server is full, so the copy for your Sent folder is not saved yet. The message went out; free up space there and ohmail tries again."
      : reason === "unreachable" ? "Your mail server could not be reached to save the copy in your Sent folder. The message went out; ohmail tries again later."
        : "Your mail server refused the copy for your Sent folder for now. The message went out; ohmail tries again later."}`,
  /** PHONE-ONLY: a delivered letter whose Sent copy is kept without its files, tried until `until` (`reason` may be `""`). */
  sentCopyWaitingUntil: (reason: string, said: string, until: string) => `${said} ${
    reason === "full" ? `Your mailbox on your mail server is full, so the copy for your Sent folder is not saved yet. The message went out; free up space there, and ohmail tries again until ${until}.`
      : reason === "unreachable" ? `Your mail server could not be reached to save the copy in your Sent folder. The message went out; ohmail tries again until ${until}.`
        : reason === "refused" ? `Your mail server refused the copy for your Sent folder for now. The message went out; ohmail tries again until ${until}.`
          : `The copy for your Sent folder is not saved yet. The message went out; ohmail tries again until ${until}.`}`,
  /* A CLOSED COMPOSER KEEPS ITS TEXT. The pill's Undo discards the draft it just kept. */
  composeKept: "Kept in Drafts.",
  composeKeptWithoutFiles: "Kept in Drafts. The attachments were not kept.",
  composeKeptQueued: "Kept as a draft. It reaches Drafts once this phone is back online.",
  composeKeptQueuedWithoutFiles:
    "Kept as a draft, without the attachments. It reaches Drafts once this phone is back online.",
  composeKeepFailed: "This draft couldn’t be saved. It’s still open here.",
  /* PAST THE DRAFT LIMIT — said while typing (the web's `compose.bodyTooLong`), and on a close. */
  composeTooLong: (size: string) => `Too long to save — the limit is ${size}. Shorten the message and it saves again.`,
  composeKeepTooLong: (size: string) =>
    `This can't be kept as a draft — it's past the ${size} limit. Shorten it to save it.`,
  composeKeepTooLongBound: (size: string) =>
    `These changes can't be kept — they're past the ${size} limit, so Drafts still holds the earlier version. Shorten it to save your changes.`,
  composeKeepFiles: (names: string, size: string) =>
    `Not kept with the draft: ${names}. This phone keeps up to ${size} of attachments with drafts. Close again to keep it without them.`,
  /* A DRAFT ROW HOLDS NO BYTES: the attachments stay on this phone, and the sentence says where. */
  composeKeptHere: "Kept in Drafts. Its attachments are kept on this phone only.",
  composeKeptQueuedHere: "Kept as a draft, its attachments on this phone only. It reaches Drafts once this phone is back online.",
  /* THE LETTERS A HARD STOP LEFT, said once at the next launch (`compose/letter-restore.ts`). */
  lettersKept: (n: number) => (n === 1
    ? "A letter you were writing when ohmail stopped is in Drafts."
    : `${n} letters you were writing when ohmail stopped are in Drafts.`),
  lettersKeptChangedElsewhere: (n: number) => (n === 1
    ? "A letter you were writing when ohmail stopped is in Drafts as a new draft, because its draft was changed on another device. That version is kept too."
    : `${n} letters you were writing when ohmail stopped are in Drafts as new drafts, because their drafts were changed on another device. Those versions are kept too.`),
  lettersKeptWithout: (n: number, names: string) => (n === 1
    ? `A letter you were writing when ohmail stopped is in Drafts, without ${names}: past what this phone keeps with drafts.`
    : `${n} letters you were writing when ohmail stopped are in Drafts, without ${names}: past what this phone keeps with drafts.`),
  letterSendUnclear: (n: number) => (n === 1
    ? "A letter you sent as ohmail stopped is in Drafts. Check Sent before you send it again."
    : `${n} letters you sent as ohmail stopped are in Drafts. Check Sent before you send them again.`),
  letterSendUnconfirmed: (n: number) => (n === 1
    ? "A letter whose send was never confirmed is in Drafts. Check Sent before you send it again."
    : `${n} letters whose sends were never confirmed are in Drafts. Check Sent before you send them again.`),
  composeNeedRecipient: "Add someone to send it to.",
  composeNoMailbox: "No mailbox on this phone can send yet.",
  composeNoMailboxHint: "Once this phone has mail, you can write from that mailbox.",
  /*
   * SEND LATER (mail 0077) — the composer's second way for a message to end, and the
   * Scheduled screen that holds what it produced. Every sentence below is the webapp
   * catalogue's word for word (`compose.sendLater*`/`compose.toastScheduled` and
   * `drafts.scheduled*`/`drafts.schedule*`), pinned by `folders-parity.test.ts`; only the
   * three strings marked PHONE-ONLY have no webapp twin, because the webapp expresses the
   * same facts through affordances this screen does not have.
   */
  sendLater: "Send later",
  sendLaterWhat: "When should this message be sent?",
  sendLaterTonight: (when?: string) => when ? `This evening (${when})` : "This evening",
  sendLaterTomorrow: (when?: string) => when ? `Tomorrow morning (${when})` : "Tomorrow morning",
  sendLaterThisMorning: (when?: string) => when ? `This morning (${when})` : "This morning",
  sendLaterMonday: (when?: string) => when ? `Monday morning (${when})` : "Monday morning",
  sendLaterPick: "Pick a date and time",
  sendLaterClose: "Back",
  /**
   * A PRESET THAT WENT PAST WHILE THE CHOOSER SAT OPEN. The rows themselves cannot name a past
   * instant — the day rows are floored at tomorrow 09:00 and the evening preset is only
   * offered while it is meaningfully ahead — but the presets are computed WHEN THE CHOOSER
   * OPENS, and a sheet left open through 18:00 would otherwise dispatch an appointment the
   * server refuses. Re-checked at the press, refused here, in words, before the wire.
   */
  sendLaterPast: "That time has passed. Pick a future time.",
  sendLaterZone: (zone: string) => `Times are in your time zone (${zone}).`,
  sendLaterUnavailable: "Send later isn't available for messages with attachments or forwards yet.",
  /** A server that keeps no files for a later send (an older one), and how far ahead one that does keeps them. */
  sendLaterFilesNotHere: "This server can't keep files for a later send, so this message can't be scheduled with them. Send it now, or remove the files to schedule it.",
  sendLaterFilesDays: (days: number) => `A message with files can be scheduled up to ${days} ${days === 1 ? "day" : "days"} ahead.`,
  scheduledFor: (when: string) => when,
  /** The Scheduled surface — the More tab's row, its screen, and the one verb on a row. */
  scheduled: "Scheduled",
  scheduledWhen: (when: string) => `Sends ${when}`,
  scheduledCancel: "Cancel send",
  scheduledNoSubject: "(no subject)",
  scheduledNoRecipient: "No recipient yet",
  scheduleFailedNote: (reason: string) =>
    `This message wasn't sent at its scheduled time: ${reason}`,
  scheduleCancelled: "Scheduled send cancelled. The message is in Drafts.",
  scheduleCancelTooLate: "Too late to cancel — this message is already being sent.",
  scheduleCancelQueued:
    "No connection — the cancel hasn't reached the server yet. The message is still scheduled until it does.",
  /**
   * PHONE-ONLY (1/3): the empty state. The webapp's Scheduled group simply does not render
   * when the list is empty, because Drafts stands underneath it; this screen is reachable on
   * its own, so it owes the reader a sentence rather than a blank panel.
   */
  scheduledEmpty: "Nothing scheduled. Messages you send later wait here until their time.",
  /**
   * PHONE-ONLY (2/3): the stated degradation. The webapp offers Edit — cancel-then-open —
   * because it has a draft editor; this app composes only replies and forwards and has no
   * editor to open a cancelled row into, so it says where the message goes instead of
   * offering a verb that leads nowhere.
   */
  scheduledEditNote:
    "Cancelling puts the message back in Drafts, where you can edit and send it from ohmail on the web or the desktop.",
  /**
   * PHONE-ONLY (3/3): an appointment whose time the mirror does not carry (an older server
   * mid-claim, a row from before the field). The row still lists — see `liveScheduled` — and
   * says what it does not know rather than inventing a time.
   */
  scheduledWhenUnknown: "Sends at its scheduled time",
  /**
   * PHONE-ONLY: an appointment the server could not keep. The scheduled-send pass closes such a
   * message back to an ordinary draft with its refusal, and the webapp's Drafts list catches
   * it; the row stays HERE TOO and says what happened rather than disappearing from the only
   * screen that ever named its appointment — a message that vanishes reads as one that was sent.
   */
  scheduledNotSent: "Not sent",
  /**
   * PHONE-ONLY: this phone organizes the mailbox itself, so it keeps no appointments.
   *
   * Rendered on the Scheduled screen and in the composer where Send later would have been.
   * "while ohmail is running on it" rather than "while ohmail is open": Android organizes behind
   * a notification (`phoneStandaloneL1Android`) and iPhone while the app is open, and one
   * sentence has to be true on both. The action names the two places the promise CAN be kept.
   */
  scheduledNotOnThisPhone:
    "This phone organizes your mailbox only while ohmail is running on it, so it cannot hold a message for a later time. Send now, or schedule it from a computer or ohmail Cloud.",
  /* The same absence on a phone that READS the mailbox: it organizes nothing at all, and the
     install that does is the one that can keep the appointment. */
  scheduledReaderHere: (name: string) =>
    `This phone reads your mailbox and ${name} organizes it, so this phone cannot hold a message for a later time. Send now, or schedule it on ${name}.`,
  /* The same, when that install has stopped organizing: it still keeps the later send, once it runs. */
  scheduledReaderHereStopped: (name: string) =>
    `This phone reads your mailbox and ${name} has stopped organizing it, so this phone cannot hold a message for a later time. Send now, or schedule it on ${name} once it runs again.`,
  /*
   * THE AWAY RESPONDER — the one thing this product does that sends mail on its
   * own, and going away is a phone moment. Every sentence is the webapp catalogue's `away.*` word
   * for word except the six marked PHONE-ONLY. This phone edits THREE fields — the switch, the
   * message, the end date — and STATES the other three, because `PUT /away-responder` is a full
   * replace and a surface that shows a person only what it can change lets them turn a standing
   * order on without seeing who it answers.
   */
  awayTitle: "Away responder",
  awayOn: "On. Replies to new mail, from the mailbox it arrived in.",
  awayOff: "Off. Nothing is sent.",
  awayBodyLabel: "Message",
  /** The switch's two segments. Short, because a segment is a control and not a sentence. */
  awaySwitchOn: "On",
  awaySwitchOff: "Off",
  awayAudienceLabel: "Who gets a reply",
  awayScreenedIn: "People I've let in",
  awayEveryone: "Everyone who writes",
  awayThrottleLabel: "How often per person",
  awayAlways: "Every message",
  awayPerMessage: "Once, until you change the text",
  awayPerDay: "At most once a day",
  awayPerWeek: "At most once a week",
  awayPilesLabel: "Which mail gets a reply",
  awayPileOhbox: "Ohbox",
  awayPileReads: "News",
  awayPileReceipts: "Receipts",
  awayPileScreener: "Screener",
  awayNever:
    "Never sent to mailing lists, no-reply addresses, a site or server's own notification "
    + "mailbox, security mail, spam, senders you've screened out, your own addresses, or an "
    + "address that bounced.",
  awayUntilLabel: "Turn off automatically on",
  awayUntilNone: "No end date",
  awayUntilPick: "Pick a date",
  awayUntilClear: "Remove the end date",
  awayUntilOn: (date: string) => `On until ${date}.`,
  awayUntilPast: (date: string) => `The end date passed on ${date}. Nothing is sent.`,
  awayUntilExpired: "Pick a date in the future, or turn the responder off.",
  awaySave: "Save",
  awaySaving: "Saving…",
  awaySaved: "Saved.",
  awayAsked: "Not saved here — the machine that organizes this mailbox applies it on its next pass.",
  /** The holder turned the last away change down — the web's `settings.screening.refused*`. */
  awayRefused: (name: string, unreadable: boolean) =>
    `Not applied — ${name} ${unreadable ? "could not read this change. Update ohmail there, then save it again." : "did not take this change. Save it again."}`,
  awayRefusedUnknown: (unreadable: boolean) =>
    `Not applied — the install that organizes this mailbox ${unreadable ? "could not read this change. Update ohmail there, then save it again." : "did not take this change. Save it again."}`,
  awayFailed: "That did not save. Nothing changed.",
  awayFailedStillOn: "Could not save — the responder is still on.",
  awayFailedStillOff: "Could not save — the responder is still off.",
  awayIncomplete: "Add a message before turning this on.",
  awayUnreachable: "Your away settings could not be read just now. Nothing here has changed.",
  /** A change not saved yet, and leaving with one — the web's `away.unsaved*` and `away.leave*`. */
  awayUnsavedStillOff: "Not saved yet — the responder stays off until you save.",
  awayUnsavedStillOn: "Not saved yet — the saved responder stays on until you save.",
  awayLeaveAsk: "Leave without saving?",
  awayLeaveDiscard: "Discard changes",
  awayLeaveKeep: "Keep editing",
  /**
   * PHONE-ONLY (1/6): the Settings row that opens this screen, and its second line — the rail's
   * own idiom, and the one place a person looks for a standing order before a trip.
   */
  awayRow: "Away responder",
  awayRowSub: "An automatic reply while you're away.",
  /**
   * PHONE-ONLY (2/6): the three fields this phone does not offer. Said rather than hidden — a
   * switch that turns on a standing order without naming who it answers is a control with its
   * consequence off screen, and the webapp's own audience note calls that a disclosure.
   */
  /**
   * PHONE-ONLY (3/6): a pile this build has no word for. Named verbatim rather than dropped:
   * filtering it would state a NARROWER scope than the responder acts on, which on a screen
   * reads as a promise that mail is not being answered when it is.
   */
  awayPileOther: (folder: string) => `Also ${folder}`,
  /** PHONE-ONLY (4/6): nobody is answered — the scope is stored empty. */
  awayPilesNone: "No pile is set to get a reply, so nothing is sent.",
  /**
   * PHONE-ONLY (5/6): WHERE the replies come from. The webapp says "on this computer" or names
   * the host; this phone says whichever of the two is true of it — the mailbox this app organizes
   * itself, or the machine named on the More screen.
   */
  awayWhereThisPhone: "Replies are sent while ohmail is running on this phone.",
  awayWhereHost: (host: string) => `Replies are sent while ohmail is running on ${host}.`,
  /** PHONE-ONLY (6/6): the row moved under somebody else while this screen was open. */
  awayChangedElsewhere: "Changed from another device. These are the away settings it holds now.",
  /*
   * DRAFTS — what you started and have not sent, and what is known about a send this server
   * could not confirm. Every sentence below is the webapp catalogue's `drafts.*` word for word
   * (`drafts-live.test.ts` holds both languages to it), except the six marked PHONE-ONLY, which
   * say what this app does instead of a verb it does not have.
   */
  draftsTitle: "Drafts",
  draftsExplainer: "Messages you started and haven't sent.",
  /**
   * PHONE-ONLY: the head's number as a sentence — every list head here speaks its meta
   * (`metaUnreadOf`), and this one carries the fact the screen exists for: how many of these
   * are sends nobody has confirmed.
   */
  draftsMeta: (total: number, held: number, waiting: number): string => {
    const drafts = total === 1 ? "1 draft" : `${total} drafts`;
    const said = held === 0 ? drafts : `${drafts} · ${held} not confirmed`;
    return waiting === 0 ? said : `${said} · ${waiting} waiting to send`;
  },
  draftsEmptyTitle: "Nothing half-written",
  draftsEmptyHint: "They're saved to your account, so they're here on every device you read your mail on.",
  /** A standalone phone: drafts live in this phone's own store, not in the mailbox. */
  draftsEmptyHintHere: "They're kept on this phone.",
  draftsIsReply: "Reply",
  draftsHeldChecking: "We're not sure this was sent. We're checking your Sent folder.",
  draftsHeldNotInSent: "We're not sure this was sent. It isn't in your Sent folder.",
  draftsHeldInterrupted: "We're not sure this was sent — the send was interrupted.",
  draftsSendAgain: "Send again",
  draftsItWasSent: "It was sent — dismiss",
  /**
   * PHONE-ONLY (5/6): Send again's question. The web opens the message in its editor, where Send
   * is the second press; this card has no editor, so the second press is asked here.
   */
  draftsSendAgainWhat: "Sends this message as it is.",
  draftsResolveFailed: "That didn't reach the server. The message is still held here.",
  draftsResolveStillRunning: "This send may still be running. You can answer for it once it has stopped.",
  draftsBodyUnavailable: "This draft's text hasn't reached this device yet. Try again in a moment.",
  /** PHONE-ONLY: Send again's own endings — the server looks in Sent before it sends anything. */
  draftsSendAgainAlreadyWent: "It had already gone — it's in your Sent folder. Nothing was sent again.",
  draftsSendAgainChanged:
    "Not sent again. It can't be matched to the message that was held, so it can't go as the same one. If it didn't arrive, make it a draft again and send it as a new message.",
  draftsNotArrived: "Make it a draft again",
  draftsSendAgainUnchecked: "Not sent again. Your Sent folder couldn't be checked first. Try again in a moment.",
  draftsSendAgainNotHeld: "This message isn't waiting to be sent again any more.",
  draftsSendAgainBusy: "This message is being sent right now.",
  draftsDiscard: "Discard",
  draftsDiscardWhat: "This deletes the only copy.",
  /** PHONE-ONLY: a send on this phone's queue, listed in Drafts until it goes. */
  draftsWaiting: "Waiting to send",
  /** A draft whose schedule ended unsent: its files were not kept (mail 0179). */
  draftsFilesNotKept: (n: number) => (n === 1
    ? "Its file was not kept. Attach it again before you send."
    : `Its ${n} files were not kept. Attach them again before you send.`),
  draftsDiscardWaitingWhat: "This cancels the send and deletes the only copy.",
  draftsDiscardedNotSent: "Discarded. Nothing was sent.",
  draftsDiscardConfirm: "Discard",
  draftsDiscardCancel: "Keep",
  draftsDiscardStillSending:
    "Not discarded — this message is still being sent, or its send is still being confirmed. Try again in a few minutes.",
  draftsDiscardRefused: (reason: string) => `Not discarded: ${reason}`,
  draftsDiscardRefusedUnnamed:
    "That didn't go through, and the server didn't say why. The draft is still here.",
  draftsDiscardQueued:
    "Not discarded yet — this phone could not reach your account. We will keep trying.",
  draftsDiscardAwaitingOrganizer:
    "Asked for. The install that organizes this mailbox discards it on its next pass.",
  /**
   * PHONE-ONLY (1/6): the row's own verb where this mirror holds the message the draft answers.
   * The webapp opens the draft in its editor; this app has none, so the honest verb is the
   * conversation, where Reply is one press — and it is offered only where `liveDrafts` measured
   * the parent present, never as a promise about a message this device may not hold.
   */
  draftsOpenConversation: "Open the conversation",
  /**
   * PHONE-ONLY (2/6): the stated degradation, said only on a draft this phone cannot take whole
   * (`draftEditOf`: Cc, Bcc, formatting, a send on record, or a text this mirror does not hold).
   */
  draftsEditNote:
    "This draft can't be edited here. Edit and send it from ohmail on the web or the desktop.",
  /** A standalone phone has no web or desktop app beside it: what this card itself offers. */
  draftsEditNoteHeldHere: "This message can't be edited. Send it again as it is, or discard it.",
  draftsEditNoteHere: "This draft can't be edited on this phone. You can discard it here.",
  /**
   * PHONE-ONLY (6/6): a forward draft whose original this phone does not hold. The forward is sent
   * from the original, so it is opened where the original is.
   */
  draftsForwardOriginalAbsent:
    "The message this draft forwards isn't on this phone. Edit and send it from ohmail on the web or the desktop.",
  draftsReplyOriginalAbsent:
    "The message this draft answers isn't on this phone. Edit and send it from ohmail on the web or the desktop.",
  /** The Drafts card's verb: the composer opens bound to this row. */
  draftsEdit: "Edit",
  /** The card over a draft that left Drafts — sent, discarded or drained away while it was open. */
  draftsRowGone: "This draft is no longer in Drafts.",
  /** PHONE-ONLY (3/6): the detail screen's heading over the text itself. */
  draftsTextHeading: "Message",
  /**
   * PHONE-ONLY (4/6): a draft with nothing typed in it yet. The empty string is a KNOWN body
   * ({@link draftBodyKnown}), which is a different fact from a body this mirror never received —
   * `draftsBodyUnavailable` says that one — and collapsing the two is the distinction a recovery
   * surface may not lose.
   */
  draftsTextEmpty: "Nothing written yet.",
  /*
   * THE SIGNATURE BLOCK (`compose.signature*` in the webapp catalogue, word for word —
   * `folders-parity.test.ts` pins them): the sending mailbox's stored signature as a
   * distinct, removable, editable block below the writing area, serialized exactly as shown.
   */
  sigLabel: "Signature",
  sigRemove: "Remove signature",
  sigAria: "Signature",
  sigEdit: "Edit",
  sigEditName: "Edit signature",
  sigDoneEditing: "Done",
  /** The tag picker (`tag.*`). */
  tagPlaceholder: "Tag this message…",
  tagNone: "No tags yet.",
  tagCreate: (name: string) => `Create “${name}”`,
  tagTagged: (name: string) => `Tagged “${name}”.`,
  tagUntagged: (name: string) => `Untagged “${name}”.`,
  tagNotOnServer:
    "Tags are stored by ohmail, not in your mailbox. Your folders are real IMAP folders and survive if you leave; tags don’t — erasing your account erases them.",
  /** The places list's Tags group and one tag's screen (the web's `rail.tags`, `tag.*`). */
  tagsTitle: "Tags",
  tagMeta: (n: number) => `${n} message${n === 1 ? "" : "s"}`,
  tagEmptyTitle: "Nothing carries this tag yet.",
  tagEmptyHint: "Open a message and choose Tag to add it.",
  tagGone: "That tag is no longer here.",
  /** The screening sheet: where THIS SENDER's mail goes, from the open message. */

  /* ─────────────────────────────── screens the census could not see until it read JSX ─────── */

  /*
   * SEVEN STRINGS THAT WERE JSX TEXT NODES, not literals, and therefore invisible to two
   * generations of the census. `<Section>Piles</Section>` is a heading on screen and a string
   * nowhere. They are here now and the census reads JSX text as a rendering position.
   */
  /** The Screener's reassurance under the held list. */
  screenerNothingDeleted: "Nothing was deleted. Every held message is one tap away, in full.",
  /** A folder, message or sender that is gone by the time the screen opens. */
  folderGone: "That folder is no longer here.",
  messageGone: "That message is no longer here.",
  senderGone: "That sender is no longer in the Screener.",
  /** The sender sheet's note for a sender nothing has got past yet. */
  senderFirstContact:
    "First contact. Nothing from this sender has reached the Ohbox — it waited here.",
  /** A whole-domain decision names, before the press, the other waiting senders whose letters it files. */
  domainAlsoFiles: (count: number, senders: string): string =>
    `Also files ${count === 1 ? "1 letter" : `${count} letters`} from others at this domain: ${senders}.`,
  /** A list address's claims: a screen-out there files them alone (the web's `screener.listClaimScreenOut`). */
  listClaimScreenOut: (brand: string): string =>
    `Screening out sets aside only the messages that claim to be ${brand}. The list's other mail stays where it is.`,
  /** The same note when some of this sender's mail is already past the gate: no longer first contact. */
  senderPastTheGate: (n: number): string =>
    n === 1
      ? "One letter from this sender is already in your mail. The mail below waited here."
      : `${n} letters from this sender are already in your mail. The mail below waited here.`,
  /**
   * THE IDENTITY FACT, the web's `screener.senderCheck` sentences as functions: the message claims
   * a company this address does not belong to. Rendered outside any AI advice.
   */
  senderCheckImpersonation: (brand: string, domain: string): string =>
    `This message claims to be from ${brand}, but ${domain} isn't one of ${brand}'s addresses.`,
  senderCheckImpersonationShared: (brand: string, domain: string): string =>
    `This message claims to be from ${brand}, but anyone can register a ${domain} address.`,
  senderCheckChip: (brand: string): string => `Not ${brand}`,
  /** The address is one a mailing list posts as (mail 0150): why one press opens it to one name. */
  senderCheckList: "Sent through a mailing list — anyone on it can write as this address.",
  /** The company's own address, and the mail provider did not confirm the sender: the web's words. */
  senderCheckUnverified: (brand: string): string =>
    `This message says it is from ${brand}. Your mail provider did not confirm that.`,
  /** The mail provider failed the letter's sender check: the web's words. */
  senderCheckFailed: (address: string): string =>
    `Your mail provider checked whether this message is from ${address}, and the check failed.`,
  /** Such a letter held at the gate with no waiting row, decided alone: the two verbs and the block's name. */
  failedAria: "Messages that failed the sender check",
  failedNotFromYou: "Not from you",
  failedFromYou: "It's from you",
  failedNotFromThem: "Not from them",
  failedFromThem: "It's from them",
  /** A shared provider's domain is never a scope: the sentence in the place of the choice. */
  screeningScopeShared: (domain: string): string =>
    `${domain} is a shared provider. Decisions here are per address.`,
  /** An allow rule for everyone at a shared provider admits nobody — said on the row it covers. */
  rulesSharedProviderInert: (domain: string): string =>
    `Everyone at ${domain}: a shared provider, so this rule admits nobody. Decide per address.`,
  /**
   * The whole suggestion sentence, in one key, because word order is not ours to assume. As a
   * fragment ("is the AI's suggestion at") with the destination rendered before it by the
   * screen, German broke — the verb moves, and the assembled result read "Ohbox schlägt die
   * KI vor", which says that Ohbox suggests the AI. A sentence assembled from parts by JSX can
   * only ever have one language's grammar. `reason` is the model's own words from the server,
   * quoted rather than translated, for the same reason a platform diagnostic is.
   */
  senderAiSuggestion: (dest: string, confidence: string, reason: string): string =>
    `${dest} is the AI's suggestion at ${confidence}: “${reason}”`,
  /**
   * The same claim for advice that arrived over sync, which carries the verdict and never the
   * model's text — an empty quotation is not a sentence, so the reason clause goes, not blank.
   */
  senderAiSuggestionNoReason: (dest: string, confidence: string): string =>
    `${dest} is the AI's suggestion at ${confidence}.`,

  /* ───────────────────────────── refusals the seams RETURN, and a screen renders ──────────── */

  /*
   * These were English sentences inside `engine/boot.ts` and `state/install-marker.ts`. Both files
   * were exempted from the census on the strength of their own headers, which said "thrown Errors";
   * they also RETURN `reason` fields that `net/pairing.ts` passes straight to the connect screen,
   * where they appeared under the German "Abgelehnt" heading. A comment is the claim under test,
   * not the evidence for it, and these are the cost of having used one as evidence.
   *
   * They are OUR failures and enumerable, which is what separates them from the platform
   * diagnostics this deck quotes verbatim — see the census's DIAGNOSTIC RULE.
   */
  /*
   * THE ENGLISH HERE IS BYTE-FOR-BYTE WHAT IT WAS IN `engine/boot.ts` AND `state/install-marker.ts`.
   *
   * The first attempt at this move also improved the wording — "the copy on this device" for "the
   * on-device mirror", "sign-in" for "bearer" — and four existing guards went red naming the exact
   * sentences they were written against. They were right to. A slice that adds a language moves a
   * sentence; it does not reword one, because a reworded English sentence is a product change
   * nobody reviewed hiding inside a translation. If "bearer" is the wrong word for a reader, that
   * is its own change with its own reasoning.
   */
  bootBadOrigin: (origin: string) => `not a server origin: "${origin}"`,
  bootBadApiBase: (base: string) => `not a server API base: "${base}"`,
  bootApiBaseOffOrigin: (base: string, origin: string) =>
    `this server's API base "${base}" is not on the paired address "${origin}" — `
    + "re-pair this server to record it again",
  bootLocalEngineOffOrigin: (expected: string, origin: string) =>
    `a standalone install's engine is reached at "${expected}", not at "${origin}" — a caller `
    + "passing both a local engine and a remote address has not decided which of the two it is "
    + "talking to",
  bootNeedsCredential: "a credential and an account id are both required",
  bootAccountMismatch: (serverSays: string, expected: string) =>
    `this bearer belongs to account "${serverSays}", not "${expected}" — check the account id you entered`,
  bootMirrorFailed: (detail: string) => `the on-device mirror could not open: ${detail}`,
  installMarkerUnopenable: (detail: string) =>
    `the install marker could not be opened: ${detail}`,
  installPurgeFailed: (detail: string) =>
    `the old install's pairings could not be purged: ${detail}`,
  installMarkerUnreadable: (detail: string) => `the install marker could not be read: ${detail}`,
  /*
   * THE STANDALONE INSTALL'S ENGINE KEY — three refusals, and none of them takes an argument.
   *
   * `kek.ts` refuses rather than minting a replacement, because every credential on the device is
   * sealed under the key that is there. No argument is deliberate: the value in the slot is a
   * secret, and a sentence that interpolated it would carry it wherever the sentence goes.
   */
  kekUnreadable:
    "This phone's key store holds something that is not a key, so the mailbox password sealed "
    + "under it cannot be opened. ohmail is not replacing it: a new key would lock that password "
    + "away for good. Your mail on the server is untouched — set this phone up for the mailbox "
    + "again to start over.",
  kekNotGenerated:
    "This phone could not generate the key that seals the mailbox password, so nothing was stored "
    + "and nothing was sealed. Nothing on the server changed. Close ohmail and open it again.",
  kekNotKept:
    "This phone's key store took the key that seals the mailbox password and did not give it back, "
    + "so nothing has been sealed under it. Nothing on the server changed. Close ohmail and open "
    + "it again.",
  /**
   * A CONNECTION ATTEMPT THAT LOST A RACE TO A NEWER ONE.
   *
   * It lived in `net/connection.tsx` as a constant whose comment said "never rendered as an error",
   * and the census exempted it on that sentence. Both of its call sites return it as
   * `{ ok: false, reason }`, and Connect and Scan render every failed reason — so it could reach a
   * German screen in English. Translated rather than exempted.
   */
  connectSuperseded: "a newer connection attempt took over.",

  screeningFor: (sender: string) => `Mail from ${sender} goes to`,
  // ── CHANGES THE SERVER WOULD NOT TAKE ──────────────────────────────────────────────────
  // The phone's half of the browser's "could not be saved" strip. Same words on both platforms
  // deliberately: a person who uses both should not have to learn two names for one state.
  unsavedCount: (n: number) => (n === 1 ? "1 change could not be saved" : `${n} changes could not be saved`),
  /* A draft discard still waiting on this phone's queue — the browser's `sync.unsavedPendingCount`
     word for word; its why names the phone, and it tries again each time the account answers. */
  unsavedPendingCount: (n: number) => (n === 1 ? "1 change has not gone through yet" : `${n} changes have not gone through yet`),
  unsavedQueuedWhy: "This phone could not reach your account. It keeps trying.",
  unsavedShow: "Show",
  unsavedHide: "Hide",
  unsavedRetry: "Try again",
  unsavedDiscard: "Discard",
  unsavedDismiss: "Dismiss",
  unsavedNoReason: "The server refused it and did not say why.",
  unsavedSendAlreadyWent: "This message had already been sent. It was not sent again.",
  unsavedSuperseded: "A newer change to the same thing has since been saved, so this one cannot be retried.",
  unsavedKindOther: "A change to your mailbox",
  unsavedKindMove: "Filing a message",
  unsavedKindDelete: "Deleting a message",
  unsavedKindTriage: "Setting a message aside",
  unsavedKindScreener: "A Screener decision",
  unsavedKindRead: "Marking mail read",
  unsavedKindSend: "Sending a message",
  unsavedKindDraft: "Saving a draft",
  unsavedKindDraftDiscard: "Discarding a draft",
  unsavedKindSchedule: "Cancelling a scheduled send",
  unsavedKindTag: "A tag change",
  unsavedKindFolder: "A folder change",
  unsavedKindRule: "A rule change",

  /**
   * The two sentences the screening sheet can truthfully say, one per answer to the past-mail
   * switch — and the switch gates the dispatch, so the OFF one is a statement about the code. The
   * verb in the ON one is "applies the rule to": the server's pass re-evaluates each message
   * through the rules, skips anything replied to, filed by the person here or in another mail app or set aside, and reaches only
   * the mail ohmail itself filed. The phone moves only the letter pressed on, now, on either answer
   * (THE-CLIENTS-FIFTY), and both sentences say so first.
   */
  screeningNote: (target: string) =>
    `This message moves there now. It becomes a rule — future mail from ${target} files there automatically. The rest of their mail here stays where it is.`,
  /* In place of the two notes above and the decision's own, where nothing organizes any mailbox:
     nothing files by a rule until something organizes it. */
  screeningNoteNobody:
    "Nothing organizes this mailbox, so a rule made here files none of its mail until something does. Settings shows what organizes each mailbox.",
  screeningNoteRetro: (target: string) =>
    `This message moves there now. It becomes a rule — future mail from ${target} files there automatically, and ohmail applies the rule to the rest of the mail it has already filed for you. Messages you have replied to, filed yourself here or in another mail app, or set aside are left alone.`,
  screeningRetroToggle: "Also move the mail already in your mailbox",
  /**
   * WHY SOME OF THE SENDER'S MAIL STAYED once the rule's past-mail pass finished — the web sheet's
   * `screening.stayed*` lines, one per place and reason, and the move past it. The reasons are the
   * server's (`GET /screener/stayed`); a row it names none for is not listed.
   */
  stayedReplied: (count: number, place: string) =>
    count === 1 ? `1 stays in ${place}: you replied to it.` : `${count} stay in ${place}: you replied to them.`,
  stayedSetAside: (count: number, place: string) =>
    count === 1 ? `1 stays in ${place}: you set it aside.` : `${count} stay in ${place}: you set them aside.`,
  /** A folder of the person's own beside its mailbox's label, when two mailboxes have one of that name. */
  folderInMailbox: (folder: string, mailbox: string) => `${folder} (${mailbox})`,
  stayedFiledElsewhere: (count: number, place: string) =>
    count === 1 ? `1 stays in ${place}: filed in another mail app.` : `${count} stay in ${place}: filed in another mail app.`,
  stayedFailedChecks: (count: number, place: string) =>
    count === 1
      ? `1 stays in ${place}: it failed the sender's sign-in checks.`
      : `${count} stay in ${place}: they failed the sender's sign-in checks.`,
  stayedMoveToo: (count: number): string => (count === 1 ? "Move it too" : "Move them too"),
  /** The gate as a place a line names (`screening.placeScreener`). */
  placeScreener: "the Screener",
  /** What "Move it too" did — `screening.verdictMoved` and the press's partial pair (`ohbox.pressPartly*`). */
  verdictMoved: (place: string, count: number) =>
    `${place} — ${count === 1 ? "1 message" : `${count} messages`} moved.`,
  pressPartlyRefused: (count: number) => (count === 1 ? "1 message did not change." : `${count} messages did not change.`),
  pressPartlyQueued: (count: number) =>
    count === 1 ? "1 message is queued for the organizer." : `${count} messages are queued for the organizer.`,
  /* ── THE SHEET'S RESOLVE STEP — the web sheet's words, one function per key ── */
  screeningRulesHead: "Their rules",
  screeningRuleAll: "All their mail",
  screeningRuleSubject: (term: string) => `Subject contains »${term}«`,
  screeningRuleBody: (term: string) => `Text contains »${term}«`,
  screeningRuleEveryone: (domain: string) => `Everyone at ${domain}`,
  screeningRuleOnlyThis: "Only this address",
  screeningRuleLine: (condition: string, place: string) => `${condition} → ${place}`,
  screeningRuleUncounted: "not counted here",
  screeningRuleInside: (senders: number) =>
    senders === 1 ? "1 sender here has their own rule" : `${senders} senders here have their own rules`,
  screeningCount: (n: number) => (n === 1 ? "1 message" : `${n} messages`),
  screeningResolveTitle: (place: string, rules: number) =>
    `${place} — ${rules === 1 ? "one of your rules says otherwise" : `${rules} of your rules say otherwise`}`,
  screeningResolveAllNote: (rules: number) => (rules === 1 ? "Removes that rule" : `Removes those ${rules} rules`),
  screeningResolveKeepTitle: "Keep the split",
  screeningResolveKeepNote: (count: number, rules: number) =>
    `${count === 1 ? "1 message stays" : `${count} messages stay`} where ${rules === 1 ? "your rule files" : "your rules file"} ${count === 1 ? "it" : "them"}`,
  screeningResolveKeepNoteUncounted: "Mail your rule names stays where it files it.",
  screeningResolveDomainTitle: (place: string, domain: string, domainPlace: string) =>
    `${place} — your rule for everyone at ${domain} files them in ${domainPlace}`,
  screeningResolveExceptNote: (domain: string, domainPlace: string) => `Everyone else at ${domain} stays in ${domainPlace}`,
  screeningResolveWholeNote: (senders: number) => `Changes that rule · ${senders === 1 ? "1 sender" : `${senders} senders`}`,
  screeningResolveInsideTitle: (place: string, senders: number) =>
    `${place} — ${senders === 1 ? "1 sender here has their own rule" : `${senders} senders here have their own rules`}`,
  screeningResolveInsideKeepTitle: "Keep their own rules",
  screeningResolveInsideAllNote: (rules: number) => (rules === 1 ? "Changes that rule too" : `Changes those ${rules} rules too`),
  screeningResolveGo: (place: string) => `File to ${place}`,
  screeningResolveChoiceAria: "What happens to the rules that disagree",
  screeningResolveCancel: "Cancel",
  screeningRuleInsideCount: (senders: number, count: number) =>
    `${senders === 1 ? "1 sender here has their own rule" : `${senders} senders here have their own rules`} · ${count}`,
  screeningNoteWithCount: (note: string, n: number) => `${note} · ${n === 1 ? "1 message" : `${n} messages`}`,
  screeningPressRuled: (place: string, sender: string) =>
    `${place} — mail from ${sender} goes there, and so does future mail.`,
  screeningPressRemoved: (place: string, sender: string, rules: number, term: string) =>
    `${place} — mail from ${sender} goes there, and so does future mail. ${rules === 1 ? `Your rule »${term}« is removed.` : `${rules} of your rules are removed.`}`,
  screeningPressKeptOne: (place: string, sender: string, term: string, keptPlace: string) =>
    `${place} — mail from ${sender} goes there, except »${term}«, which stays in ${keptPlace}.`,
  screeningPressKeptMany: (place: string, sender: string, rules: number) =>
    `${place} — mail from ${sender} goes there, except what ${rules === 1 ? "your rule keeps" : `${rules} of your rules keep`} elsewhere.`,
  screeningPressException: (place: string, sender: string, domain: string, domainPlace: string) =>
    `${place} — mail from ${sender} goes there, and so does future mail. Everyone else at ${domain} stays in ${domainPlace}.`,
  screeningRoutingUndoneRules: "The mail is back where it was, and your rules are as they were.",
  screeningVerdictAll: (count: number, sender: string, place: string) =>
    count === 1 ? `The 1 message from ${sender} is in ${place}.` : `All ${count} from ${sender} are in ${place}.`,
  screeningVerdictQueued: (name: string, sender: string, place: string) =>
    `Queued for ${name} — mail from ${sender} goes to ${place} on its next pass, and the rule is made then.`,
  screeningVerdictQueuedUnnamed: (sender: string, place: string) =>
    `Queued for the organizer — mail from ${sender} goes to ${place} on its next pass, and the rule is made then.`,
  screeningVerdictChanged: (term: string) => `Your rule »${term}« was changed in the meantime, so it stays as it is.`,

  /* ── A PASSWORD CHANGED AT THE PROVIDER ────────────────────────────────────────────────────
     The refusal was silent here while nothing could be done about it. Now something can be, so
     it is said and the verb is beside it. */
  connectionSignInRefused: "The mail server refused the sign-in.",
  /* Not an outage: nothing is re-dialling a certificate this phone refused. */
  connectionCertificateRefused:
    "This phone would not accept the mail server's certificate, so it stopped before sending your password.",
  signInAgain: "Sign in again",
  signInAgainLead:
    "Changed this mailbox's password at your provider? Give ohmail the new one. The mail already on this phone stays where it is.",
  signInAgainField: "New password",
  /* The same, on a mailbox whose provider takes only an App Password: a changed account password
     ends every App Password, so the new one is an App Password. Names from the provider table. */
  signInAgainLeadProvider: (_provider: string, account: string) =>
    `Changed your ${account} password? That ends every App Password: create a new App Password and give it to `
    + "ohmail here. The mail already on this phone stays where it is.",
  signInAgainFieldProvider: "New App Password",
  connectionSignInRefusedProvider: (provider: string, account: string) =>
    `${account} refused the sign-in. ${provider} needs an App Password, and changing your ${account} password ends `
    + "every App Password: create a new one and choose Sign in again.",
  signInAgainHint: "Sealed on this phone and sent only to this mailbox's own server.",
  signInAgainSave: "Save and sign in",
  signInAgainSaving: "Signing in…",
  signInAgainCancel: "Cancel",
  signInAgainDone: "Signed in. This mailbox is syncing again.",
  signInAgainFailed: (detail: string) =>
    `That password was not accepted: ${detail}. Nothing on this phone changed.`,

  /* THE MAILBOX'S SERVERS, EDITED IN PLACE. Tried with the password before anything is kept. */
  serverSettings: "Server settings",
  serverSettingsLead:
    "ohmail tries these settings with your password before it keeps them. Until they work, nothing on this phone changes.",
  serverSettingsPassword: "Password",
  serverSettingsPasswordHint: "Used to try the new settings, and sent only to this mailbox's own servers.",
  serverSettingsSave: "Try and save",
  serverSettingsSaving: "Trying…",
  serverSettingsCancel: "Cancel",
  serverSettingsSaved: "Saved. This mailbox now uses these settings.",
  serverSettingsNoPassword: "Give this mailbox's password to try the new settings.",
  serverSettingsUnreadable: "This phone could not read this mailbox's server settings. Try again.",
  serverSettingsImapUnreachable:
    "ohmail could not reach your incoming server (IMAP) at that address and port. Check both — nothing on this phone changed.",
  serverSettingsHostWhileOrganizing:
    "While this phone organizes this mailbox, its incoming server stays as it is. Stop organizing here, change the server, then start organizing here again.",
  /* A NEW SERVER ANOTHER INSTALL ALREADY ORGANIZES: named where the claim names it. */
  serverSettingsHostHeld: (name: string) =>
    `${name} organizes this mailbox on that server. Nothing on this phone changed.`,
  serverSettingsHostHeldUnnamed:
    "Another install organizes this mailbox on that server. Nothing on this phone changed.",
  serverSettingsRefused: (detail: string) =>
    `Those settings were not kept: ${detail}. Nothing on this phone changed.`,

  /* ── CHECK THIS MAILBOX — the self-check's one sentence, `ui/self-check-said.ts`. It states what
     was counted on the server and here, and promises nothing. */
  selfCheckAction: "Check this mailbox",
  selfCheckChecking: "Checking…",
  selfCheckInStep: "In step with your mail server.",
  selfCheckEmpty: "Nothing to compare yet: no folder of this mailbox has been read.",
  selfCheckUnreachedTimeout: "Could not check this mailbox: your mail server did not answer in time.",
  selfCheckUnreachedAuth: "Could not check this mailbox: your mail server refused the sign-in.",
  selfCheckUnreachedConnect: "Could not check this mailbox: your mail server could not be reached.",
  selfCheckUnreachedTls: "Could not check this mailbox: the secure connection to your mail server failed.",
  selfCheckUnreachedBusy:
    "Could not check this mailbox: it already has as many connections open as ohmail uses. Try again in a moment.",
  selfCheckUnreachedNoLogin: "Could not check this mailbox: no sign-in is stored for it.",
  selfCheckUnreachedOther: "Could not check this mailbox: your mail server could not be read.",
  selfCheckDiffers: (n: number, list: string) =>
    `${n} ${n === 1 ? "folder differs" : "folders differ"} from your mail server: ${list}.`,
  selfCheckDiffersAndUnread: (n: number, list: string, unread: number, unreadList: string) =>
    `${n} ${n === 1 ? "folder differs" : "folders differ"} from your mail server: ${list}; `
    + `${unread} ${unread === 1 ? "folder" : "folders"} could not be read: ${unreadList}.`,
  selfCheckOnlyUnread: (unread: number, unreadList: string) =>
    `${unread} ${unread === 1 ? "folder" : "folders"} could not be read from your mail server: ${unreadList}. The others are in step.`,
  selfCheckServerMore: (folder: string, n: number) =>
    `${folder} (${n} more ${n === 1 ? "message" : "messages"} on the server)`,
  selfCheckMirrorMore: (folder: string, n: number) =>
    `${folder} (${n} more ${n === 1 ? "message" : "messages"} here)`,
  selfCheckRenumbered: (folder: string) => `${folder} (renumbered by the server)`,
  selfCheckPredecessor: (folder: string, n: number) =>
    `${folder}, News' folder before the rename (${n} ${n === 1 ? "letter" : "letters"} not moved into News yet)`,
  selfCheckAndMore: (list: string, n: number) => `${list}, and ${n} more`,
  selfCheckFailed: "The check could not run. Nothing was changed.",
  selfCheckWaiting: (count: number) =>
    `${count === 1 ? "1 message is" : `${count} messages are`} still waiting to be filed on your mail server.`,

  /* ── THE FILINGS THAT WAIT — `ui/filing-lines.ts`: the web's strip and Settings block
     (`sync.filing*`, `mailboxFilings.*`) in this phone's deck. */
  filingStuck: (count: number, minutes: number) =>
    `${count === 1 ? "1 message has" : `${count} messages have`} not been filed for ${minutes === 1 ? "1 minute" : `${minutes} minutes`}`,
  filingStuckHours: (count: number, hours: number) =>
    `${count === 1 ? "1 message has" : `${count} messages have`} not been filed for ${hours === 1 ? "1 hour" : `${hours} hours`}`,
  filingStuckWhy: (where: string, reason: string) => `${where} · ${reason}`,
  filingWaiting: (count: number) => `${count === 1 ? "1 message waits" : `${count} messages wait`} for the next try`,
  filingWaitingWhy: (where: string, reason: string, at: string) => `${where} · ${reason} · next try at ${at}`,
  mailboxCountWaiting: (count: number) => (count === 1 ? "1 mailbox" : `${count} mailboxes`),
  filingReasonsDiffer: "the reasons differ by mailbox",
  filingReasonRefused: "the last try did not go through",
  filingReasonNoSuchFolder: "the folder is not there",
  filingReasonReadOnly: "the folder will not take it",
  filingReasonOverQuota: "the mailbox is full",
  filingReasonStaleLocator: "ohmail lost track of it on your mail server",
  filingReasonUnconfirmed: "ohmail could not confirm the move",
  filingReasonUnknown: "the last try did not go through",
  filingReasonNone: "no refusal is recorded",
  filingStripOpen: "Show in Settings",
  filingsTitle: (mailbox: string) => `Waiting to be filed · ${mailbox}`,
  filingsGroup: (count: number, folder: string, since: string) =>
    `${count === 1 ? "1 message waits" : `${count} messages wait`} to be filed into ${folder} since ${since}`,
  filingsWhy: (reasons: string) => `Why: ${reasons}.`,
  filingsReasonCounted: (reason: string, count: number) => `${reason} (${count})`,
  filingsNext: (at: string) => `Next try at ${at}.`,
  filingsAt: (count: number, at: string) => `${count === 1 ? "It is" : "They are"} in ${at} on your mail server.`,
  filingsDeletesAll: (count: number): string => (count === 1 ? "You deleted it." : "You deleted them."),
  filingsDeletesSome: (count: number) => (count === 1 ? "1 of them you deleted." : `${count} of them you deleted.`),
  filingsUnread: (count: number) => `${count === 1 ? "1 message waits" : `${count} messages wait`} to be filed.`,
  filingsRetry: "Try again now",
  filingsLeave: "Leave them where they are",
  filingsRetried: (count: number) => (count === 0 ? "Nothing here was waiting for a retry."
    : count === 1 ? "1 message will be tried again on the next pass." : `${count} messages will be tried again on the next pass.`),
  filingsLeft: (count: number) => (count === 0 ? "Nothing here was left to settle."
    : count === 1 ? "1 message stays where it is." : `${count} messages stay where they are.`),
  filingsFailed: "That did not go through. Nothing was changed.",
  filingsElsewhere: "Another install organizes this mailbox now. Nothing was changed.",

  /* THE ROW'S BADGES, SPOKEN — `ui/row-spoken.ts`. A chip's face ("4", "2 new") read out in a
     list is a number and a word with no referent, so each fact has a sentence of its own here;
     the web row's own description makes the same substitution. */
  mailRowThreadAria: (n: number) => `${n} message${n === 1 ? "" : "s"} in this conversation`,
  mailRowNewSinceAria: (n: number) =>
    `${n} message${n === 1 ? "" : "s"} since this came back`,
  /** The row's squares, said: how many messages, and how many of them unread. */
  mailRowMarksAria: (count: number, unread: number) =>
    `${count} messages, oldest first: ${unread === 0 ? "all read" : `${unread} unread`}`,
  /** The older squares a narrow row does not draw; never read aloud (the row says the count). */
  rowMarksMore: (n: number) => `+${n}`,
  /* THE READER'S SQUARES AND ⋯ — `ui/MessageReader.tsx`. */
  readerMarksAria: "Messages in this conversation",
  readerMarkFrom: (position: number, count: number, sender: string, unread: boolean) =>
    `Message ${position} of ${count} from ${sender}, ${unread ? "unread" : "read"}`,
  readerMarkMine: (position: number, count: number) => `Message ${position} of ${count}, sent by you`,
  /** A held square's sheet: the account's own message's name, and the day before today. */
  readerMarkYou: "you",
  readerMarkYesterday: "yesterday",
  readerMessageActions: "Message actions",
  /** A conversation member the phone cannot draw as words (pictures only, or past the html bound): its card opens it. */
  readerMemberAsPage: "This letter is shown as a page — open it",
  readerUnread: "Unread",

  /* ───────────────────────────────────────────────── the managed account's wall and its strips

     THE SAME SENTENCES THE BROWSER SHOWS, in the same order (`apps/webapp/messages/en.json`'s
     `accessLock` and `accountLifecycle`): one account may not read two different accounts of
     itself on two devices. `test/account-wall.test.ts` holds this block against that file.
     A self-hosted install never sees any of it — there is no plane to refuse it. */

  wallTitle: "This account is not active.",
  wallSuspendedTitle: "This account is suspended.",
  wallTrialEnded: (date: string) => `Your trial ended on ${date}.`,
  wallCanceled: (date: string) => `Your subscription ended on ${date}.`,
  wallUnpaid: (date: string) =>
    `A payment failed and the time to fix it ran out on ${date}.`,
  wallStopped: "ohmail has stopped organizing this account.",
  wallMailboxUntouched: "Your mailbox is untouched.",
  wallKept:
    "Your mail and settings are kept. Nothing has been deleted, and your mail is on your own server either way.",
  /* A SERVER SAID THIS APP IS TOO OLD FOR IT, OR THAT IT IS BEING UPDATED (`net/update-answer.ts`): one
     whole sentence each, the browser's own (`update.lineTooOld`, `update.lineServerUpdating` in
     `apps/webapp/messages/en.json`), and the three ways on. `test/update-answer-copy.test.ts` holds the
     sentences against that catalogue. */
  updateTooOld: "This ohmail is too old for its server.",
  updateServerUpdating: "ohmail is being updated and will be back shortly.",
  updateOpenStore: "Open the store",
  updateOpenDownload: "Open the download page",
  updateOpenBrowser: "Open in the browser",
  wallErasure: (date: string) =>
    `The rules, Screener decisions and settings ohmail keeps for you are erased on ${date}. Your mail is in your mailbox and is not part of that.`,
  wallErasureHeld:
    "An operator is holding this account, so nothing is erased while that stands. Write to support@ohmail.app if this is unexpected.",
  wallErasureUnknown:
    "Nothing has been erased. Your mail is in your mailbox and is not ours to delete.",
  wallSubscribe: "Subscribe",
  wallOpenAccount: "Open your ohmail account",
  wallManage: "Manage subscription",
  /* THE WAY BACK'S SIX SENTENCES, the browser wall's own (`accessLock.subscribeHint` …
     `checkAgain`). The link is minted at the press; these say what it opens, why it did not,
     and where the check stands on the way back. No processor is named on this screen. */
  wallSubscribeHint: "Opens your account page: choose a plan, pay, come back here.",
  wallMintFailed: "The account page could not be opened just now. Try again in a moment.",
  wallMintUnverified:
    "The account page needs a confirmed address. Open the link in the mail we sent when you signed up.",
  wallChecking: "Checking your account…",
  wallPending:
    "The payment is not confirmed yet. As soon as it is, this continues on its own — nothing to do.",
  wallCheckAgain: "Check again",
  wallMoveOut: "Move to self-hosted",
  wallMoveOutHint:
    "One file with your rules, Screener decisions and settings, which your own server reads when it takes over this mailbox.",
  wallMoveOutGuide: "Read the self-host guide",
  wallMoveOutFailed: "The file could not be made just now. Try again in a moment.",
  /* The export button's own busy word. It used to borrow the sign-in screen's "Signing in…",
     which is a false sentence over a press that makes a file. */
  wallMoveOutBusy: "Preparing the file…",
  wallDeleteNow: "Delete my account now",
  /* WHY THIS ONE LEAVES. Deleting an account needs the second factor, and a phone paired by code
     has never asserted one — the server refuses the erasure route to it by design. Saying so is
     the honest control; a button that could only ever be refused is not. */
  wallDeleteElsewhere:
    "It needs your second factor, so it happens on your account page in a browser. Your mailbox is not touched.",
  /* THE STORE FACE'S DELETE: the deletion-only page, which sells nothing (App Review 3.1.3(f)). */
  wallDeletePage:
    "It happens on ohmail.app/delete-account in a browser. Your mailbox is not touched.",

  stripGraceEnds: (date: string) => `Your trial ended. ohmail keeps organizing until ${date}.`,
  stripPaymentFailed: (date: string) =>
    `Your last payment failed. Fix it by ${date} to keep ohmail organizing.`,
  stripTrialEnds: (date: string) => `Your trial ends on ${date}.`,
  /** The store face's failed payment: the fact and its date, no request to fix it. */
  stripPaymentFailedPlain: (date: string) => `Your last payment failed. ohmail keeps organizing until ${date}.`,
  stripSubscribe: "Subscribe",
  stripFixPayment: "Fix payment",
  stripLater: "Later",
  stripCaughtUp: (date: string) => `ohmail is catching up on mail that arrived since ${date}.`,
  stripDismiss: "Got it",
  /**
   * STORAGE (`ui/StorageNotice.tsx`, `app/storage.tsx`, the emptied letter): numbers first, each size
   * with its unit as the web says it. The store face draws no plan, payment, purchase or link; a sideload build adds the plans.
   */
  storageCardNear: (pct: string) => `Storage is ${pct} full`,
  storageCardFull: "Storage is full",
  storageCardDrop: (size: string) => `Your storage drops to ${size}`,
  storageOf: (used: string, limit: string) => `${used} of ${limit}`,
  storagePercent: (n: number) => `${n}%`,
  storageUsedTrial: (used: string, limit: string) => `${used} of your trial room of ${limit} used.`,
  storageUsedPlan: (used: string, limit: string) => `${used} of your plan's ${limit} used.`,
  storageUsedHeld: (used: string, limit: string, date: string) => `${used} used of the ${limit} you keep until ${date}.`,
  storageExpectedImporting: (size: string) => `Expected about ${size} when the import finishes.`,
  storageExpectedNeeds: (size: string) => `Your mail needs about ${size}.`,
  storageKeptFrom: (month: string) => `Text kept for letters from ${month} on; older ones stay on your mail server.`,
  storageKeptOldest: "The text of your oldest letters stays on your mail server.",
  storageDropDated: (date: string, plan: string) =>
    `From ${date} your plan keeps ${plan}, and ohmail keeps the text of your newest letters within it.`,
  storageDropUnpaid: (plan: string) =>
    `From 14 days after your first payment your plan keeps ${plan}, and ohmail keeps the text of your newest letters within it.`,
  storageDropPlain: (plan: string) =>
    `After your trial your plan keeps ${plan}; ohmail keeps the text of your newest letters within it, and older letters stay on your mail server.`,
  storageFitAll: (name: string, size: string) => `${name} keeps all your mail: ${size}.`,
  storageFitMost: (name: string, size: string) => `${name} keeps the most: ${size}.`,
  storageWithAddon: (plan: string, size: string) => `${plan} + ${size} storage`,
  storageManage: "Manage subscription",
  storageDismiss: "Dismiss",
  storageDismissFailed: "This could not be hidden just now. Try again in a moment.",
  storageTitle: "Storage",
  storageStateFull: "Full",
  storageUsedSubTrial: "used, your trial room",
  storageUsedSubPlan: "used, your plan",
  storageUsedSubHeld: (date: string) => `used, kept until ${date}`,
  storageExpectedImport: (size: string, letters: string) =>
    `Expected when the import finishes: about ${size}, ${letters} letters.`,
  storageExpectedAll: (size: string, letters: string) => `All your mail: about ${size}, ${letters} letters.`,
  storageImportRunning: (stored: string, expected: string) => `First import running: ${stored} of ${expected} letters.`,
  storageMailbox: (kept: string, expected: string) => `${kept} kept · ${expected} expected`,
  storageEstimateGrows: "The figure grows as ohmail opens more of your folders.",
  storageAverage: (size: string) => `Your letters average about ${size} of text.`,
  storageKeptFromLong: (month: string) =>
    `Text kept for letters from ${month} on. Older letters are complete on your mail server, and still listed and findable here.`,
  storageWhatCounts: "What counts",
  storageWhatCountsText:
    "Only the text of your letters counts. Attachments never do: they stay on your mail server and open from there.",
  storageWhyLimited: "Why it's limited",
  storageWhyLimitedText:
    "We keep your letters' text in our database so reading and finding mail are instant on every device. That database is the costly part of ohmail Cloud, so each plan includes a set amount.",
  storageYourPlan: "Your plan",
  storagePlanTrial: (limit: string, plan: string, planGb: string) =>
    `Your trial keeps up to ${limit}. On ${plan}, ${planGb} from 14 days after your first payment.`,
  storagePlanTrialPlain: (limit: string, planGb: string) => `Your trial keeps up to ${limit}. After it, your plan keeps ${planGb}.`,
  storagePlanUntil: (limit: string, date: string, plan: string, planGb: string) =>
    `You keep up to ${limit} until ${date}. Then ${plan} keeps ${planGb}.`,
  storagePlanKeeps: (plan: string, size: string) => `${plan} keeps ${size}.`,
  storagePlans: "Plans",
  storagePlanYours: (plan: string) => `${plan} · your plan`,
  storagePlanRoom: (size: string, letters: string) => `${size} · about ${letters} letters`,
  storageAddon: "Storage add-on",
  storageAddonRoom: (size: string, letters: string) => `+${size} · about ${letters} letters each`,
  storageFitted: "Keeps all your mail",
  storageFittedMost: "Keeps the most",
  storageMails: "Storage mails",
  storageMailsOn: "ohmail mails you once at 90% and once when storage is full.",
  storageMailsOff: "ohmail sends you no storage mails.",
  storageMailsFailed: "This could not be saved just now. Try again in a moment.",
  storageNone: "This server keeps no storage limit.",
  /** An emptied letter in the reader: the demo's sentence; its mailbox no longer read, nothing comes back. */
  storageEmptied: "This letter's text isn't kept on Cloud because your storage is full. It's complete on your mail server.",
  storageEmptiedRemoved:
    "This letter's text isn't kept on Cloud because your storage was full, and ohmail no longer reads this mailbox, so it does not come back here. It's complete on your mail server.",
  storageLoadNow: "Load it now",
  storageLoading: "Loading from your mail server…",
  storageLoadNote: "Load it now fetches it from your mail server for this view. It is not stored.",
  storageLoaded: "Loaded from your mail server for this view. Not stored on Cloud.",
  storageSettings: "Storage settings",
  storageLoadGone: "Your mail server no longer holds this letter where ohmail last saw it.",
  storageLoadTooLarge: "This letter is too large to load here. It's complete on your mail server.",
  storageLoadBusy: "Many letters were loaded this hour. Try again later.",
  storageLoadFailed: "The letter could not be loaded just now. Try again in a moment.",
  /* A RENDER ERROR, CAUGHT — `ui/ErrorBoundary.tsx`. One sentence, the surface it took, one
     verb. The cause goes to the device's log, never to the screen. */
  renderErrorTitle: "Something went wrong on this screen.",
  renderErrorWhere: (surface: string) => `${surface} could not be drawn.`,
  renderErrorRetry: "Retry",
  renderErrorSurfaceShell: "The whole app",
  renderErrorSurfaceReader: "The message",
  renderErrorSurfaceComposer: "The composer",
  renderErrorSurfaceScreen: "This screen",

  /* SETTINGS ANOTHER OHMAIL SAVED IN THE MAILBOX — `ui/profile-import-card.ts`. The web card's
     `profileImport` sentences, word for word where they exist (`test/profile-import-card.test.ts`). */
  pfiTitle: "We found your ohmail settings on this mailbox",
  pfiLede: (address: string) =>
    `${address} carries settings a previous ohmail saved there. They travel with the mailbox — import them into this one?`,
  pfiHolds: (details: string) => `They hold ${details}.`,
  pfiScreenerPart: (n: number) => (n === 1 ? "1 screener decision" : `${n} screener decisions`),
  pfiRulesPart: (n: number) => (n === 1 ? "1 rule" : `${n} rules`),
  pfiNotifyPart: (n: number) => (n === 1 ? "1 notification choice" : `${n} notification choices`),
  pfiTagsPart: (n: number) => (n === 1 ? "1 tag" : `${n} tags`),
  pfiAwayPart: "your away reply",
  pfiSignaturePart: "your signature",
  /* The offer names the signature on this mailbox the copy's replaces; Import sends that receipt back. */
  pfiSignatureReplacingPart: "your signature, replacing the one on this mailbox now",
  pfiRemovedPart: (n: number) => (n === 1 ? "1 rule removal" : `${n} rule removals`),
  /* The list the counts are said in: "a and b", and "a, b, and c" (`head` is "a, b"). */
  pfiListPair: (first: string, second: string) => `${first} and ${second}`,
  pfiListMany: (head: string, last: string) => `${head}, and ${last}`,
  pfiSavedByLocal: (when: string) => `Saved ${when} by ohmail on another computer.`,
  pfiSavedByCloud: (when: string) => `Saved ${when} by ohmail Cloud.`,
  pfiSavedByPhone: (when: string) => `Saved ${when} by ohmail on a phone.`,
  pfiSavedBy: (when: string) => `Saved ${when}.`,
  pfiWillDo:
    "Importing adds them to this account's settings and keeps every rule made only here; a rule removed there after this ohmail last organized the mailbox is removed here too. Mail this ohmail held in the Screener from senders they screen out is filed where they say; nothing else in your mail changes. Until you choose, these settings stay in the mailbox.",
  /* What the organizer files while the card is unanswered (`PlanDeps.importHold`). */
  pfiHeldRouting:
    "Until you answer, mail from senders these settings let through stays where it arrived; other new senders are screened as usual.",
  pfiImport: "Import settings",
  pfiImporting: "Importing…",
  pfiImportingSlow:
    "This mailbox answers slowly, so ohmail finishes the import in the background. The result shows here.",
  pfiImportingUnreachable:
    "ohmail could not reach this mailbox just now. It keeps trying in the background and shows the result here.",
  pfiLater: "Not now",
  pfiDoneTitle: "Your settings are back.",
  pfiDoneDetails: (details: string) => `Imported: ${details}.`,
  pfiDoneSkipped: (n: number) => (n === 1 ? "1 rule couldn't be imported." : `${n} rules couldn't be imported.`),
  pfiDoneRetired: (n: number) => (n === 1 ? "1 rule removed there was removed here too." : `${n} rules removed there were removed here too.`),
  pfiDoneSignatureKept: "The signature you typed on this mailbox stays; the saved one was not imported.",
  pfiDoneAction: "Done",
  pfiErrorTitle: "That didn't work.",
  pfiErrorGeneric: "Something went wrong.",
  pfiErrorRetry: "Try again.",
  /* A DOCUMENT THIS BUILD CANNOT READ: one sentence, no import, and "Not now" releases the gate. */
  pfiNewerTitle: "Settings from a newer ohmail",
  pfiNewerBody: (address: string) =>
    `${address} carries settings saved by a newer version of ohmail, which this ohmail cannot read — update ohmail to import them.`,
  pfiSavedTitle: (address: string) => `Settings saved on ${address}`,
  pfiSavedBody:
    "You chose Not now, so they stay in the mailbox beside the settings you make here until you choose.",
  pfiReplace: "Save this ohmail's settings to the mailbox",
  pfiReplacing: "Saving…",
  pfiReplaceNote: (details: string) =>
    `Saving replaces ${details} in the mailbox with this ohmail's own settings within a few minutes. While this ohmail has none of its own, the mailbox keeps them.`,
  pfiReplaceNoteBare:
    "Saving replaces the settings in the mailbox with this ohmail's own within a few minutes. While this ohmail has none of its own, the mailbox keeps them.",
  pfiReplacedTitle: "This ohmail's settings go to the mailbox within a few minutes.",
  /* THE SENT-MAIL SEED — the web's "seed" words, the review and the offer that opens it. */
  seedTitle: (n: number) => `You've written to ${n === 1 ? "1 person" : `${n} people`}.`,
  seedTitleMore: (n: number) => `You've written to ${n === 1 ? "1 more person" : `${n} more people`}.`,
  seedLedeMore: "Found in sent mail that arrived after your last answer. Their mail can go straight to your Ohbox instead of the Screener.",
  seedLede:
    "You wrote to these people. Their mail goes straight to your Ohbox instead of the Screener. Untick anyone you'd rather screen.",
  seedLaterLine: "Not now: they stay in the Screener for now.",
  seedTruncated: (scanned: number) =>
    `Read from your ${scanned} most recent sent messages. Anyone you wrote to before that will still reach the Screener if they write again.`,
  seedFilterPlaceholder: "Find someone…",
  seedSelectShown: (n: number) => (n === 1 ? "Tick all 1 shown" : `Tick all ${n} shown`),
  seedDeselectShown: (n: number) => (n === 1 ? "Untick 1 shown" : `Untick all ${n} shown`),
  seedWrote: (n: number) => (n === 1 ? "1 message" : `${n} messages`),
  seedAlreadyDecided: "already decided",
  seedExcludedSummary: (n: number) => (n === 1 ? "1 address was left out" : `${n} addresses were left out`),
  seedExcludedRobot: "looks like a machine address",
  seedExcludedMachineSent: "found in an automatic reply you sent",
  seedExcludedOwn: "one of your own addresses",
  seedWillDo: (n: number) =>
    `This adds a rule for the ${n === 1 ? "1 person" : `${n} people`} ticked. Anything of theirs waiting in the Screener moves to your Ohbox; the rest of your mail stays where your mail server has it.`,
  seedConfirm: (n: number) => `Let ${n} into Ohbox`,
  seedConfirming: "Saving…",
  seedLater: "Not now",
  seedNothingToDecide: "Nobody in your sent mail is waiting for a decision.",
  seedClose: "Close",
  seedLoading: "Reading your sent mail…",
  seedErrorTitle: "That didn't work.",
  seedErrorGeneric: "Something went wrong reading your sent mail.",
  seedErrorRetry: "Your ticks are still here — press the button again.",
  seedSettingsLabel: "People you write to",
  seedReopenBody:
    "Look again at the people you have written to and decide who gets through. Anyone you have already decided about stays as they are; this only adds people you have not answered for yet — which is what a newly connected mailbox brings.",
  seedReopenAction: "Review them",
  /* WHAT WAITS ON THE ORGANIZER (the rules-page lane): a queued Move's rule, the pass that
     finished, and the list of what the other computer has not carried out yet. */
  toastMoveQueuedWithRule: (place: string, holder: string) =>
    `Queued for ${holder}: the letter and the sender's rule go to ${place} on its next pass.`,
  toastMoveQueuedWithRuleUnknown: (place: string) =>
    `Queued for the organizer: the letter and the sender's rule go to ${place} on its next pass.`,
  toastQueuedRuleUndone: (holder: string) => `No rule was made. The letter still waits on ${holder}.`,
  toastQueuedRuleUndoneUnknown: "No rule was made. The letter still waits on the organizer.",
  waitingStrip: (count: number, holder: string) =>
    `${count === 1 ? "1 change waits" : `${count} changes wait`} on ${holder}.`,
  waitingStripUnknown: (count: number) =>
    `${count === 1 ? "1 change waits" : `${count} changes wait`} on the organizer.`,
  waitingStripOpen: "Show what waits",
  waitingSheetTitle: "Waiting on the organizer",
  waitingMove: (place: string) => `A message to ${place}`,
  waitingMoveSomewhere: "A message moved",
  waitingRuleRemove: (match: string) => `Remove the rule for ${match}`,
  waitingRuleChange: (match: string, place: string) => `The rule for ${match}: files into ${place}`,
  waitingRuleChangeSomewhere: (match: string) => `A change to the rule for ${match}`,
  waitingDecision: (match: string) => `Your Screener decision about ${match}`,
  waitingSettings: "A settings change",
  waitingOther: "A change",
  waitingTheOrganizer: "The organizer",
  waitingRefused: (holder: string) => `${holder} did not carry this out.`,
  /* A delete refused for want of a Trash folder (worded as `folderErrNoTrash`). */
  deleteNoTrash: "This mailbox has no Trash folder, and ohmail never erases mail — the message is where it was.",
  /* Trash on the standalone phone lists this phone's own deletes. */
  trashEmptyHintStandalone: "Mail you delete on this phone appears here.",
  /* Reply over a kept reply this phone cannot write whole. */
  composeReplyAside: "A reply to this message is already in Drafts.",
  /* The attachment preview: a picture or a PDF shown in the app, Share beside it. */
  previewClose: "Close",
  previewShare: "Share",
  previewPreparing: "Preparing the preview…",
  previewCantShow: "This file can't be shown here.",
  previewTooLarge: "This file is too large to show here.",
  previewShareHint: "Share it to open it in another app.",
  previewPdfMore: (n: number) => `The first ${n} pages are shown.`,
  previewFrameLabel: "Attachment preview",
  shellOpening: "Opening your mail…",
  shellWebViewMissing: "This phone's web view is missing or too old for ohmail. Update Android System WebView, then open ohmail again.",
  shellEnded: "ohmail's view stopped several times in a row. Close ohmail and open it again.",
};

/**
 * THE SHAPE EVERY DECK HAS. Strings widen to `string`, functions keep their exact parameter lists,
 * so a translation is checked on both — a missing key, a stray one, and a plural whose count
 * argument was dropped are all compile errors in `copy.de.ts` rather than blank text on a phone.
 */
export type Deck = typeof TABLE;

/** The English deck. The fallback in the register's sense, not merely the default. */
export const EN: Deck = TABLE;
