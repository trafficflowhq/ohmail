/**
 * THE STANDALONE WINDOW'S OWN WORDS — every sentence outside the shared shell, in one table:
 * the door chooser, the gate's apology, the boot line, Settings → Desktop and About, the
 * mailto ask. Every string was an English literal — a German install read a German rail
 * beside an English door, invisible to `tsc` and to a suite that renders in English. ONE
 * TABLE, not `useTranslations` per pane: half the copy comes from functions that cannot call
 * a hook (`bootSentence`, `errorSentence`, `credentialLine`, `mailboxRowWhy`), and these
 * panes render BARE in two dozen unit tests with no intl provider — `liveCopy`
 * (`app/shell/locale.ts`) keeps every render working and English, German arriving from the
 */

/*
 * catalogue at runtime. `test/desktop-door-copy.test.ts` holds the key set EXACTLY to the
 * namespace, byte-identical to `en.json`, German answered under a German catalogue. The
 * namespace is in `WINDOW_ONLY_NAMESPACES` (`test/desktop-messages.test.ts` proves the served
 * host client mounts none of it).
 */
import { liveCopy } from "../../webapp/app/shell/locale.js";

import { BUILD_PLATFORM, MACHINE_WORD } from "./platform.js";

/**
 * THE ENGLISH, AND THE SHAPE OF THE NAMESPACE.
 *
 * Flat, deliberately: `liveCopy` addresses one key per member, so a nested group would be
 * unreachable through it and the namespace would need two access routes. The prefixes carry the
 * grouping instead — `door*`/`local*`/`server*`/`cloud*` for the chooser, `about*`, `install*`,
 * `cred*`/`engine*` for Settings → Desktop, `mailto*`, `gate*`, `boot*`.
 */
const EN = {
  /* ── THE MACHINE'S OWN WORD ──────────────────────────────────────────────────────────────
     `platform.ts` resolves "Mac" / "PC" / "computer" from the platform the artifact was BUILT
     for. Two of the three are proper nouns and travel; the third is an ordinary noun and does
     not — German capitalises it, and an untranslated "computer" in the middle of a German
     sentence is the small tell that gives away a half-translated screen. So the word is a key
     like every other, and {@link machineWord} is the one place that picks which. */
  machineMac: "Mac",
  machinePc: "PC",
  machineComputer: "computer",

  /* ── THE DOOR CHOOSER: which machine does the organizing ─────────────────────────────────── */
  chooserTitle: "Which mailbox is this?",
  chooserGroupAria: "Which machine does the organizing",
  doorLocalName: (machine: string) => `On this ${machine}`,
  /* "Nothing is sent anywhere." IS BYTE-IDENTICAL AND STAYS THAT WAY — `desktop-door-chooser`
     pins it against the fact that makes it true (a `connect-src` naming one source, the app's
     in-process command scheme, `src-tauri/tauri.<os>.conf.json`). The third sentence is
     new and is also a fact about the code rather than a plan: `hostDoorFor` offers the Devices
     pane on this door and nowhere else, so a person choosing it can indeed let their other
     machines in later. It is said HERE because the door beneath it now offers the other side of
     the same arrangement, and somebody has to be able to tell which end they are standing at. */
  doorLocalSay:
    "Your own IMAP mailbox, organized right here. Nothing is sent anywhere. Other devices of "
    + "yours can use it later, under Settings → Devices.",
  /* ── DOOR TWO: ANOTHER COMPUTER OF THE PERSON'S OWN ────────────────────────────────────
     THE PRODUCT NEVER SAYS "HOST" TO A PERSON, and this is where that rule is easiest to
     break: the other machine is "another computer", and inside a sentence "that computer" or
     the name derived from the address — the host's own pane and the phone's door already
     speak that way, and a fourth vocabulary on the screen where somebody first meets it would
     be the product explaining its own internals. The second sentence is the offline rule
     stated before anybody commits: reads come from the copy, every write is refused — the one
     thing about this door not obvious from the tile above it. */
  doorHostName: "Another computer",
  doorHostSay: (machine: string) =>
    `ohmail on another computer of yours organizes; this ${machine} works through it. While that `
    + "computer is off, this one shows its copy and can change nothing.",
  /* ── THE MARK THAT IS NOT ON THAT TILE ANY MORE ──────────────────────────────────────────
     The door completes from a fresh install since 0.19.2, so `PAIRED_DOOR_AVAILABLE` is true and
     nothing renders this. It is KEPT rather than deleted: the sentence is what the tile says if
     the door ever cannot be walked again, and the three readings that made it false are in
     `doors.ts`. A sentence removed the day it stops being shown is one somebody rewrites badly
     under pressure the day it is needed. */
  doorHostUnavailable: "Pairing with another computer isn't available in this version yet.",
  doorServerName: "Your own server",
  doorServerLead: "Self-hosted ohmail Cloud.",
  doorServerSay: "A server you run does the organizing; this app keeps a copy.",
  doorCloudName: "ohmail Cloud",
  /* A cloud door whose origin is not the managed service's (`isManagedDoor`). */
  doorServerNamed: "Your ohmail server",
  doorCloudSay: "Our hosted service does the organizing; this app keeps a copy.",
  doorsTravel:
    "Move between these anytime. Your rules and settings live in your own mailbox and travel "
    + "with you — the mailbox is always the master.",

  /* ── DOOR ONE: the person's own IMAP server, opened from this machine ────────────────────── */
  localTitle: "Your own mailbox",
  /* ── "under a key held in the keychain" WAS HALF TRUE ────────────────────────────────────
     The key is in the keychain where the keystore will hold it, AND in a file beside the app's
     data that `resolve_install_key` asks FIRST and mirrors to. This sentence is about where the
     PASSWORD is; `credReadyWhy` is where the key is named, so the half-fact leaves this one. */
  localLead: (machine: string) =>
    `This computer connects to your mail server directly. Your password is stored on this `
    + `${machine}, encrypted under a key this install keeps here, and is never sent to us.`,
  localAddress: "Mailbox address",
  localPassword: "Mailbox password",
  localPasswordHint:
    "For most providers this is an app password rather than the password you sign in with — the "
    + "note under your provider says which.",
  localImapHost: "Incoming server (IMAP)",
  localImapPort: "IMAP port",
  localSmtpHost: "Outgoing server (SMTP)",
  localSmtpPort: "SMTP port",
  localUser: "Username, if it is not the address",
  localOpening: "Opening your mailbox…",
  localOpen: "Open this mailbox",

  /* ── DOOR TWO: a server the person runs ──────────────────────────────────────────────────── */
  serverAskLead:
    "Give the address you open ohmail at in a browser. This app will check that your server is "
    + "there before it asks for anything else.",
  serverSignInLead: (machine: string) =>
    `Signing in happens in the mail engine on this ${machine} — the password and the code go `
    + "straight there and are not kept anywhere else.",
  serverOrigin: "Your server's address",
  serverOriginPlaceholder: "https://ohmail.example.com",
  serverAddress: "Your ohmail address on that server",
  /* SPLIT AROUND THE FILE NAME, which is a constant rather than a word: `OPERATOR_CA_FILE` is
     rendered as code between the two halves. Two keys rather than one with a placeholder because
     the name has to keep its `<code>` treatment, and a placeholder would render it as prose. */
  serverCaHintBefore:
    "If your server issues its own certificates, put its root certificate in a file named",
  serverCaHintAfter:
    "in this app's data folder first. ohmail verifies certificates and has no way to skip that.",
  /* THE SAME HINT WITH THE PATH, once the shell has named it — the file its launch composes and
     the probe loads, so the operator is told the one place both read. */
  serverCaPathBefore:
    "If your server issues its own certificates, save its root certificate as",
  serverCaPathAfter:
    "first. ohmail verifies certificates and has no way to skip that.",
  serverReached: (server: string, address: string) => `Reached ${server}. Signing in as ${address}.`,
  serverChecking: "Checking your server…",
  serverContinue: "Continue",
  /* ── THE HOST A REFUSAL NAMED, AS A PRESS ─────────────────────────────────────────────────
     Shared by both doors through `DoorProblem`, and it names the host rather than saying "use
     this": a control whose accessible name is a verb and a pronoun tells a screen-reader listener
     nothing about which server is being offered. The wording follows the field it fills
     ("Incoming server (IMAP)").

     ONE KEY PER TRANSPORT rather than one key and a protocol argument. The protocol name would
     then be a literal in the component that chose it, which is exactly what the copy census
     refuses — and it caught this: `"IMAP"` and `"SMTP"` in `DoorProblem.tsx`. Two keys also let
     German put the word where its grammar wants it. */
  useSuggestedImapHost: (host: string) => `Use ${host} as the IMAP server`,
  useSuggestedSmtpHost: (host: string) => `Use ${host} as the SMTP server`,

  /* ── DOOR THREE: a hosted ohmail account ─────────────────────────────────────────────────── */
  cloudTitle: "Sign in to ohmail Cloud",
  cloudLeadSignIn: (machine: string) =>
    `The copy of your mail on this ${machine} is where you left it. Signing in happens in the `
    + "mail engine on this machine — the password and the code go straight there and are not "
    + "kept anywhere else.",
  /* THE DIALOG SAYS WHY IT IS OPEN when the engine knows (`/health.session`): the server refused
     this install's session with a code, or the saved sign-in cannot be read. Without a cause the
     ordinary lead above is said. No window length in the expiry sentence: a server can set its own.
     A revoke takes this computer's copy (`cloud-engine.ts`), so its two sentences say so. */
  cloudLeadRevoked: (machine: string) =>
    `This ${machine} was signed out — from another device, or after a security check. The copy `
    + "of your mail here was removed.",
  /* A reuse sweep's own refusal: this install presented a sign-in already renewed. The server
     cannot tell another device from this one's own older state, so neither is named. */
  cloudLeadReused: (machine: string) =>
    `This ${machine} used a sign-in that had already been renewed. That is what a restored backup, `
    + "a copied home folder or a stolen sign-in looks like, so ohmail ended this sign-in everywhere. "
    + "Sign in again. If you did not restore or copy anything, change your password. The copy of "
    + "your mail here was removed.",
  cloudLeadExpired: (machine: string) =>
    `Your sign-in on this ${machine} expired after a long time without use. The copy of your mail `
    + "here is where you left it.",
  cloudLeadSealFailed: (machine: string) =>
    `The sign-in saved on this ${machine} could not be read, so it has to be made again. The copy `
    + "of your mail here is where you left it.",
  /* The rail's line while ohmail Cloud is not answering or the sign-in cannot be saved — a notice
     over the mail, never the dialog: the session is still there and the engine keeps retrying. */
  cloudUnreachableTitle: "Reconnecting to the cloud…",
  serverUnreachableTitle: "Reconnecting to your server…",
  cloudUnreachableWhy: "The mail already here keeps reading; new mail arrives once it answers.",
  cloudSealPausedTitle: (machine: string) => `This ${machine} would not save your sign-in.`,
  cloudSealPausedWhy: "New mail waits until it can; you stay signed in.",
  cloudLead:
    "Your account is organized on our servers and this app keeps a copy. Signing in happens in "
    + "the mail engine on this machine — the password and the code go straight there and are not "
    + "kept anywhere else.",
  cloudAddress: "Your ohmail address",
  cloudBrowserHint:
    "Your browser opens ohmail.app. Sign in there if you are not already, then press “Open "
    + "ohmail” on that page and this app comes forward signed in.",
  cloudOpenBrowser: "Open ohmail.app",
  cloudHandoffLabel: "Or type the code the page shows",
  cloudHandoffHint: "The code works once and lasts a couple of minutes.",
  cloudUsePassword: "Use my password instead",
  cloudUseBrowser: "Sign in with browser",
  /* The one sentence the chooser says about the machine rather than about the mailbox. */
  noBrowser: (machine: string) =>
    `This ${machine} would not open a browser. The page is at ohmail.app/link-desktop.`,
  /* The same fact about a link in a message, and the address rather than a remedy: the causes
     are several (no browser, none set as default, no xdg-open) and the person can act on the
     address whichever it is. The shell shortens a long one — see `DesktopGate`. */
  linkNoBrowser: (machine: string, address: string) =>
    `This ${machine} would not open a browser. The address is ${address}.`,
  /* ohmail's own gate refused it (an address of the wrong shape, one no surface drew, a press the
     window did not count as the person's): the computer is not to blame, so it is not named. */
  linkNotOpened: (address: string) => `Open this link in your browser: ${address}.`,
  /* Either toast's one action: the whole address, uncut, to the clipboard. */
  linkCopyAddress: "Copy address",
  linkAddressCopied: "Address copied.",
  linkAddressNotCopied: "Select the link and copy it again.",
  browserSignInFailed: "The browser sign-in could not be started.",
  cloudApproveTryAgain: "Browser sign-in couldn’t start. Try again in a moment.",
  /* The Cloud door's way to an account. The press leads to the purchase step, so a store build
     says the setup sentence instead (`linksOutToBilling`). */
  cloudNoAccount: "No account yet?",
  cloudCreateAccount: "Create one in your browser",
  forgotPassword: "Forgot your password?",
  resetBrowserFailed: "The password reset page could not be opened in your browser.",
  cloudJoinNoBrowser: (machine: string) =>
    `This ${machine} would not open a browser. The page is at ohmail.app/join.`,
  cloudSetupOnWeb: "Mailboxes are connected in ohmail on the web. Sign in here once yours is connected.",
  /* The one-confirm sign-in: the page names this machine and the person confirms there. The
     address label is for a FRESH door only, and says what the address is for. */
  cloudApproveHint: (machine: string) =>
    `Your browser opens ohmail.app. Confirm this ${machine} there — nothing to type here.`,
  cloudBrowserCode: "Enter the six-digit code shown in your browser",
  cloudBrowserRetry: "Check the code in your browser and try again.",
  cloudBrowserVerify: "Verify code",
  cloudApproveCode: "Enter this code in your browser only",
  cloudApproveWaiting: "Waiting for your browser…",
  cloudApproveBusy: "The ohmail server is busy. Still waiting.",
  cloudApproveUnreachable: "Retrying the connection…",
  cloudApproveExpired: "This request expired before it was confirmed. Start again.",
  cloudTypeCodeInstead: "Type a code instead",
  cloudApproveInstead: "Confirm in the browser instead",
  cloudAddressForDoor: (machine: string) => `The ohmail mailbox this ${machine} will hold`,
  /* The first-run door asks nothing before the browser; the address lives under the code path, and
     the claim's refusals each have their own sentence rather than the engine's English. */
  cloudSignInWithCode: "Sign in with a code instead",
  cloudApproveDenied: "This request was declined in the browser.",
  cloudApproveUsed: "This request was already used. Start again.",
  cloudApproveOwned: (machine: string) =>
    `This ${machine} holds the mail of a different ohmail account, so the browser cannot sign it in `
    + `to this one. Type the address of the account you want: its mail then replaces the other copy `
    + `on this ${machine}.`,
  cloudApproveDoorChanged: (machine: string) =>
    `This ${machine} was set up another way while you were confirming, so nothing was signed in. `
    + "Start again.",
  cloudApproveNotSaved: (machine: string) =>
    `This ${machine} could not save the sign-in. Try again; if it keeps failing, quit ohmail and `
    + "open it again.",

  /* ── THE HOST-JOIN CARD: paste the link, see what answered, then pair ────────────────────
     Two phases in one card, the self-hosted door's shape and for its reason: everything that can
     go wrong with a link goes wrong before anybody has committed to anything, and each failure
     becomes a sentence about the LINK rather than about a pairing that did not take.

     "Only the desktop app gives one out; the phone app cannot" is said in the lead rather than on
     the tile, because this is the moment somebody goes looking for the link — and looking on the
     wrong device is the mistake the sentence exists to prevent. */
  hostAskLead:
    "Paste the pairing link from ohmail on that computer — Settings → Devices → Add a device. "
    + "Only the desktop app gives one out; the phone app cannot.",
  hostLink: "Pairing link",
  /* A URL SHAPE, so it is deliberately identical in both catalogues — `serverOriginPlaceholder`
     is the precedent and the reason is the same: it is not a sentence, and translating the
     example would make it stop matching what the other computer actually hands out. It is a
     key rather than a literal because the copy census reads every rendered string, and a
     placeholder is rendered. */
  hostLinkPlaceholder: "https://…/pair#…",
  hostLinkHint: "It works once and expires five minutes after it was made.",
  hostCheck: "Check the link",
  hostChecking: "Reaching that computer…",
  hostReached: (host: string) => `Reached ${host}.`,
  /* SPLIT AROUND THE KEY, which is a value and not a word — it is rendered mono, in its own
     element, and must never wrap. Two keys rather than one placeholder for `serverCaHint`'s
     reason: a placeholder would render the characters as ordinary prose. */
  hostReachedLanBefore: "Over your network. Its key:",
  hostReachedLanAfter: "— the same characters as under Settings → Devices there.",
  hostReachedTs: (machine: string) =>
    `Over your Tailscale, with a certificate this ${machine} could verify.`,
  hostPairLead: (machine: string) =>
    `Pairing adds this ${machine} to that computer's Devices list, where it can be removed at any `
    + "time. Your mail then comes from that computer and a copy is kept here.",
  hostPair: "Pair",
  hostPairing: "Pairing…",
  hostLinkMissing: "Paste the pairing link first.",
  hostLinkShape:
    "That is not a pairing link. It looks like https://…/pair#… and comes from Settings → Devices "
    + "on that computer.",
  /* ── THE REFUSALS, ONE SENTENCE PER `kind` ─────────────────────────────────────────────
     The engine names WHAT it refused and this names what to do about it — the `guideKey`
     arrangement. An engine sentence is English for ever (its prose is literals in another
     process), and a German card should not drop into English at the one moment something went
     wrong; a kind this build has never heard of still gets the engine's own words rather than
     silence. Three of these are the phone's, ported with "phone" replaced by this machine's
     word — the same three refusals about the same ceremony, and two spellings of "that
     computer's key has changed" is how two surfaces come to disagree. */
  hostRefuseCleartext:
    "That link is a plain, unencrypted address, and ohmail will not send your mail over one. A "
    + "computer running ohmail gives out a secure link — take it from Settings → Devices there.",
  hostRefuseNoPin:
    "That link does not carry that computer's key, so ohmail cannot tell its connection apart "
    + "from anything else on your network. Make a new link from its Settings → Devices.",
  hostRefusePinChanged:
    "That computer's key has changed since this link was made, so ohmail stopped rather than "
    + "trusting it. If ohmail was reinstalled there or restored from a backup, make a new link "
    + "from its Settings → Devices. If not, something on your network is answering for it.",
  hostRefuseNotOhmail: (host: string) =>
    `Something answered at ${host}, but it is not ohmail. Check the link came from Settings → `
    + "Devices on that computer.",
  /* A DESKTOP RUNNING OHMAIL THAT IS NOT SHARING. The remedy is a switch on the OTHER machine,
     which is why this sentence names the pane rather than suggesting a different link. */
  hostRefuseNotServing: (host: string) =>
    `ohmail is running on ${host}, and it has not been set up to let your other devices use it. `
    + "Turn that on there, under Settings → Devices, and make a new link.",
  hostRefuseManaged:
    "That link is from ohmail Cloud, not from a computer of yours. Go back and choose “ohmail "
    + "Cloud”.",
  hostRefuseServer: (host: string) =>
    `${host} is a server you run, not a computer sharing its mail. Go back and choose “Your own `
    + "server”.",
  /* ── THE HOST WAS REINSTALLED AT THE SAME ADDRESS ────────────────────────────────────────
     A different account behind a familiar name. Neither comparison the engine already makes can
     see it — the address did not change and neither did the server — so without a way out this
     refusal repeats for ever with nothing to press.

     THE SENTENCE NAMES THE COST BEFORE THE VERB IS OFFERED, and it names both halves: the mail
     held here for the other account is discarded, and a FRESH code is needed because the one just
     used has already been spent at that computer. Leaving the second half out would send somebody
     to press Start over with a code that cannot work, and the failure would look like the refusal
     they were already stuck on. */
  hostRefuseAccountMismatch: (host: string) =>
    `This computer holds mail from a different account on ${host} — it looks like ohmail was `
    + `reinstalled there. Starting over discards the mail held here for that other account and `
    + `reads ${host}'s mailbox fresh. Your mail on the server is not touched. You will need a new `
    + "pairing link, because the one you just used has been spent.",
  /* ── A PAIRING ATTEMPTED WHILE AN EARLIER START-OVER IS STILL PENDING ────────────────────
     NOT the success card's sentence, and the difference is the whole of this key. That card says
     "Pairing finished — this computer is now paired with {host}", which on this arm is false in
     both halves: nothing was paired, and the pairing that IS waiting is a different one the
     person asked for earlier.

     "Your pairing link has not been used" is a fact about the engine's ordering rather than a
     reassurance: it refuses this before spending the token, precisely so a restart does not cost
     somebody a single-use code. Saying so is what stops a person going back to the other computer
     for a link they do not need. */
  hostRefuseRestartFirst: (host: string) =>
    `Nothing was paired. This computer is still finishing an earlier start over — quit ohmail and `
    + `open it again, then pair with ${host}. Your pairing link has not been used, so it will `
    + "still work.",
  hostStartOver: "Start over",
  hostStartingOver: "Starting over…",
  hostRefuseSpent:
    "That link is spent or expired. Make a new one from Settings → Devices on that computer.",
  /* THE LINK CHECK'S OWN THREE: the other computer says the link cannot pair, asked by the token's
     hash before anything here is set up — so each sentence can say nothing was changed. */
  hostRefuseLinkUsed:
    "That link was used before, so nothing was changed here. Make a new one from Settings → "
    + "Devices on that computer.",
  hostRefuseLinkExpired:
    "That link has expired, so nothing was changed here. Make a new one from Settings → Devices on "
    + "that computer.",
  hostRefuseLinkRevoked:
    "That link was taken back on that computer, so nothing was changed here. Make a new one from "
    + "its Settings → Devices.",
  hostRefusePairingUndone: (host: string) =>
    `The pairing was stopped here before ${host} answered, so nothing was changed here.`,
  /* THE LINK CHECK'S OTHER ANSWERS (`cloud-probe.ts`, `host-pin-probe.ts`): what answered at the
     link's address, or why nothing could be checked. Nothing here has been configured yet. */
  hostRefuseNotAnswering: (host: string) =>
    `${host} answered, but not the way ohmail does. Check the link came from Settings `
    + "→ Devices on that computer.",
  hostRefuseNotSetUp: (host: string) =>
    `ohmail on ${host} has not been set up yet. Finish setting it up there, then make `
    + "a new link.",
  hostRefuseNothingListening: (host: string) =>
    `Nothing is answering at ${host}. Check that ohmail is open on that computer, then `
    + "try again.",
  hostRefuseTimedOut: (host: string) =>
    `${host} did not answer in time. Check that it is on, awake and on the same `
    + "network as this computer.",
  hostRefuseCertName: (host: string) =>
    `${host} answered with a certificate for a different name, so ohmail stopped. Make `
    + "a new link from Settings → Devices on that computer.",
  hostRefuseCertDate: (host: string) =>
    `${host} answered with a certificate that is not valid right now. Check the date `
    + "and time on both computers.",
  hostRefuseCertTrust: (host: string) =>
    `${host} answered with a certificate this computer does not trust, so ohmail `
    + "stopped. Make a new link from Settings → Devices on that computer.",
  hostRefuseUnknownName: (host: string) =>
    `This network does not know the name ${host}. Check the link, and that both `
    + "computers are on the same network.",
  hostRefuseNoIdentity: (host: string) =>
    `Something answered at ${host}, but it did not show an identity ohmail can check. `
    + "Check the link came from Settings → Devices on that computer.",
  hostRefuseUnreachable: (host: string) => `Could not reach ${host}.`,
  /* THE OTHER COMPUTER ANSWERED THE REDEEM WITH A REFUSAL OF ITS OWN — not a spent code, not an
     outage. The remedy is the same place the link came from. */
  hostRefuseRefused: (host: string) =>
    `${host} refused this pairing. Make a new link from Settings → Devices there and try again.`,
  /* The rest of the redeem's refusals, so none reads in the engine's English: the other
     computer's rate limit, an account it did not name, and three this install refuses itself. */
  hostRefuseRateLimited: (host: string) =>
    `Too many pairing attempts reached ${host} from here. Wait a few minutes, then try again.`,
  hostRefuseAccountUnnamed: (host: string) =>
    `${host} did not say which account this pairing belongs to, and this computer already holds `
    + `mail for one. Update ohmail on ${host}, then pair again.`,
  hostRefuseSignedIn:
    "This computer is already signed in, so nothing was paired. Sign out first, then pair again.",
  hostRefuseIdentityPending:
    "This computer is waiting for a browser confirmation for ohmail Cloud, so nothing was paired. "
    + "Finish or cancel that first, then pair again.",
  hostRefuseUnsupportedPlatform: (host: string) =>
    `This build of ohmail cannot tell ${host} what kind of computer this is, and pairing without `
    + "that would list it there as a browser. Nothing was paired.",
  hostRefuseNoSession: (host: string) =>
    `${host} accepted the link and sent back no session, so nothing was paired. Make a new link `
    + "from Settings → Devices there and try again.",
  /* The refused card's way out to the other doors; "Back" there read as undoing the refusal. */
  hostChooseAnother: "Choose another way",
  /* ── SHARED BY MORE THAN ONE CARD ────────────────────────────────────────────────────────── */
  password: "Password",
  totpLabel: "Code from your authenticator app",
  signIn: "Sign in",
  signingIn: "Signing in…",
  signOut: "Sign out",
  back: "Back",
  cancel: "Cancel",
  reload: "Reload",
  /* The shell reloaded the window after its web process died (`renderer-reloaded.ts`). */
  rendererReloaded: "ohmail's window stopped and was reloaded.",
  rendererReloadedDismiss: "Dismiss",
  /* A quit waits for the update's install to finish writing the app (`update-closing.ts`). */
  updateClosing: "Installing the update. ohmail closes when it is done.",
  mailboxLabel: "Mailbox",
  mailboxesLabel: "Mailboxes",
  doorNotChosen: "Not chosen",
  doorNoneWhy: "No mailbox has been chosen on this install yet.",

  /* ── THE OTHER COMPUTER IS NOT ANSWERING — a STANDING FACT, not a transient ────────────
     These six sentences travel to the shared shell as strings on a prop rather than as
     catalogue keys: the line renders in the rail, shared code the browser also compiles, and
     the browser never has a paired desktop — keeping the words in this window's namespace
     keeps them out of a payload that can never render them. WHAT MAY NOT BE CUT from
     `hostFootStaleWhy`: "nothing can be changed until that computer is back" — the only thing
     on screen saying why the next press will be refused; if the line must shorten, the middle
     clause goes and that one stays. NO RETRY CONTROL, deliberately: the mirror already asks
     every twenty seconds, and a button doing what already happens claims agency nobody has. */
  hostFootStale: (host: string) => `Can't reach ${host}.`,
  hostFootStaleWhy: (when: string, machine: string) =>
    `Last answered ${when}. This ${machine} shows the copy it holds; nothing can be changed until `
    + "that computer is back. If it will not be:",
  hostFootUnknown: (host: string) => `Can't reach ${host} yet.`,
  /* WHICH ONE THING TO CHECK, chosen from the origin's shape (`hostViaOf`). Getting it wrong
     costs one wrong thing to check, which is why it is allowed to be a derivation. */
  hostCheckLan: (machine: string) =>
    `Check that computer is on and that this ${machine} is on the same network.`,
  hostCheckTs: "Check that computer is on and signed in to your Tailscale.",
  hostFootSettings: "Settings → Desktop",
  /* ── SETTINGS → ABOUT ────────────────────────────────────────────────────────────────────── */
  aboutAppLabel: "ohmail for desktop",
  aboutAppWhy: "The build running in this window.",
  /* A NIGHTLY PREVIEW SAYS SO, on the mark every screen carries and in the row under the build.
     Two mark keys, because a build made from a checkout names no commit and a sentence is never
     glued from parts. */
  previewMark: (commit: string) => `Preview build ${commit}`,
  previewMarkUnstamped: "Preview build",
  aboutPreviewLabel: "Preview build",
  aboutPreviewWhy:
    "A nightly build of the next version. It keeps its own data, apart from an installed ohmail, "
    + "and the next night's build replaces it.",
  aboutPreviewUnstamped: "Built from a checkout",
  aboutPublisher: "Published by",
  aboutPublisherWhy: "The company that writes this app.",
  aboutLicence: "Licence",
  aboutLicenceWhy:
    "Free software. The source of this app is published, and you may build it yourself.",
  aboutInstallHead: "This install",
  aboutOpenedThrough: "Opened through",
  aboutDoorLocalValue: "Your own mail server",
  aboutDoorCloudValue: "An ohmail Cloud account",
  aboutDoorServerValue: "Your ohmail server",
  aboutDoorCloudWhy:
    "A hosted account. The organizing happens on our servers and this app keeps a copy.",
  aboutDoorServerWhy: "A server you run does the organizing; this app keeps a copy.",
  aboutDoorHostValue: "Another computer of yours",
  /* THE LAST SENTENCE IS INVARIANT #5's CONTROL, and it is pinned here rather than merely
     written: a paired install never dials the hosted service — its engine talks to one origin,
     the one on the pairing link. If that ever stopped being true this sentence would be the
     first false thing on the pane, which is why it is stated on the pane rather than in a
     comment. */
  aboutDoorHostWhy: (host: string, machine: string) =>
    `ohmail on ${host} opens your mailbox and organizes it; this ${machine} reads and acts `
    + "through it. Nothing about your mail is sent to us.",
  aboutDoorLocalWhy:
    "This computer opens your mailbox directly. Nothing about your mail is sent to us.",
  aboutMailNote:
    "Your mail lives in your mailbox, on your own server. ohmail files it into folders there, "
    + "where every other mail app you own can see them, and keeps a copy on this computer so the "
    + "app is fast and works offline. Stop using ohmail and your mail is exactly where you left "
    + "it.",
  aboutLinksCloud:
    "Privacy and the list of companies we rely on: ohmail.app/privacy and "
    + "ohmail.app/subprocessors. Source: github.com/trafficflowhq/ohmail.",
  aboutLinksLocal: "Privacy: ohmail.app/privacy. Source: github.com/trafficflowhq/ohmail.",
  /* ── THE DIAGNOSTIC FILE: written beside the log, sent by nobody but the person ─────────── */
  diagnosticLabel: "Diagnostic file",
  diagnosticWhy:
    "Writes one file about how this install is running: versions, counts, error codes and "
    + "recent log events, never addresses, subjects or folder names. Nothing is sent.",
  diagnosticAction: "Write file",
  diagnosticWriting: "Writing…",
  diagnosticWritten: (path: string) =>
    `Written to ${path}. Nothing was sent. Attach it to a message to us yourself if you want us `
    + "to look.",
  diagnosticFailed: "The file could not be written. Nothing was sent.",

  /* ── WHAT THIS INSTALL DOES WITH THE MAILBOX IT NAMES — see `install-role.ts` ────────────── */
  mailboxWhyOrganizes: "The mailbox this copy of ohmail organizes.",
  mailboxWhyReadsNamed: (name: string) =>
    `The mailbox this copy of ohmail reads. ${name} organizes it.`,
  mailboxWhyReads: "The mailbox this copy of ohmail reads. Another ohmail organizer organizes it.",
  mailboxWhyReadsNobody:
    "This copy of ohmail reads the mailbox. Nobody organizes it yet. "
    + "To organize it here, choose Run setup under Settings → Mailboxes.",
  /* THE PAIRED DOOR'S OWN ROW. `mailboxWhyOrganizes` would be the answer here today and it is
     false: the rows this install mirrors are the HOST's organizer rows, so the reader predicate
     sees nothing to object to and the pane claims this machine organizes a mailbox it only
     reads. Naming the computer is what makes the sentence checkable by the person reading it. */
  mailboxWhyViaHost: (machine: string, host: string) =>
    `The mailbox this ${machine} reads through ${host}, which organizes it.`,

  /* ── SETTINGS → DESKTOP ──────────────────────────────────────────────────────────────────── */
  paneLabel: "Desktop",
  installConnectedThrough: "Connected through",
  doorCloudWhy:
    "A hosted ohmail account. The organizing happens on our servers and this app keeps a copy.",
  doorLocalWhy:
    "Your own mail server, opened by this computer. Nothing about your mail is sent to us.",
  /* ── THE PAIRED DOOR'S "CONNECTED THROUGH" ROW ──────────────────────────────────────────
     The origin appears HERE and nowhere else on screen. The rail names the computer, which is
     what somebody is looking at; this is where they go to tell two machines apart, and two
     laptops with the same name on two tailnets read alike everywhere else. */
  doorHostWhyLan: (host: string, machine: string) =>
    `ohmail on ${host} organizes; this ${machine} reads and acts through it, over your network.`,
  doorHostWhyTs: (host: string, machine: string, origin: string) =>
    `ohmail on ${host} organizes; this ${machine} reads and acts through it, over your Tailscale `
    + `(${origin}).`,
  /* ── AND ITS CREDENTIAL ROW ──────────────────────────────────────────────────────────────
     "Account session · Signed in" is the hosted door's row and says the wrong thing twice here:
     there is no account, and what would end this is somebody pressing Remove on the OTHER
     computer. The row names the thing that can actually be taken away, and where. */
  credHostLabel: "Pairing",
  credHostLiveValue: "Paired",
  credHostLiveWhy: (machine: string, host: string) =>
    `This ${machine} is on ${host}'s Devices list. Removing it there ends the pairing.`,
  credHostOutValue: "Not paired",
  credHostOutWhy: (host: string, machine: string) =>
    `The pairing with ${host} has ended. Pair again below, or set this ${machine} up on its own.`,
  credHostCheckingWhy: "The mail engine has not answered about the pairing yet.",
  /* ── THE CONNECTION ROW — PERMANENT, IN EVERY STATE ──────────────────────────────────────
     Including `current`. A row that appears only when something is wrong is a row nobody knows
     to look for on the day it is missing, and this one answers a question ("is the other machine
     reachable?") that a person asks BEFORE anything has gone wrong as often as after. */
  connLabel: "Connection",
  connCurrentValue: "Reachable",
  connCurrentWhy: (when: string) => `Last answered ${when}.`,
  connStaleValue: "Unreachable",
  connStaleWhy: (when: string, machine: string) =>
    `Last answered ${when}. This ${machine} shows the copy it holds; nothing can be changed until `
    + "that computer is back.",
  connUnknownValue: "Not reached yet",
  credCloudLabel: "Account session",
  credCloudLiveValue: "Signed in",
  credCloudLiveWhy: "This install holds a session for your hosted account.",
  credCloudOutValue: "Signed out",
  credCloudOutWhy: "There is no session for this account on this machine. Sign in again below.",
  credCloudCheckingValue: "Checking",
  credCloudCheckingWhy: "The mail engine has not answered about this account's session yet.",
  /* THE SEAL THAT DID NOT LAND — `/health.sealed`. A rotation the disk refused used to be a log
     line while the door reported the rotation done, so the first anybody heard of it was a
     password prompt after the next restart. Said here, where the session is described, and only
     while the engine says so. */
  credSealFailedNote: (machine: string) =>
    `You’re still signed in while this ${machine} retries saving your sign-in.`,
  credReadyValue: "Stored",
  /* ── WHERE THE KEY ACTUALLY IS, BOTH PLACES ─────────────────────────────────────────────
     `resolve_install_key` asks the FILE first and returns from it; a key read from the keystore
     is mirrored into that file on the way past, so on every launch after the first the file is
     what answers. Naming only the keychain describes a store the app does not read from. */
  credReadyWhy: (machine: string) =>
    `Sealed under this install's key — kept in this ${machine}'s keychain and mirrored to a file `
    + "beside the app's data — and working.",
  credAbsentValue: "Not stored",
  credAbsentWhy: (machine: string) =>
    `No mailbox password is stored on this ${machine}, so nothing is being synced yet.`,
  credUnreadableValue: "Needs re-entering",
  credUnreadableWhy:
    "Something is stored, and this install's key does not open it. Entering it again seals it "
    + "afresh; no mail is affected.",
  credForeignValue: "Server changed",
  credForeignWhy:
    "The stored password was set up for a different mail server than this install is now using, "
    + "so it has not been sent to the server it is set to. Open the mailbox settings, confirm the "
    + "server you want and enter its password; no mail is affected.",
  credUnknownValue: "Unknown",
  credUnknownWhy:
    "The mail engine did not say, which happens when it is newer than this window. Nothing is "
    + "wrong.",
  engineLabel: "Mail engine",
  engineWhyStarting:
    "The process that opens your mailbox is coming up. Nothing is being synced until it does.",
  engineWhyStopped:
    "The process that opens your mailbox is not running, so nothing is being synced.",
  engineWhyFailed: "The process that opens your mailbox stopped and did not come back.",
  engineWhyNoKey: (machine: string) =>
    `This ${machine}'s keystore would not answer, so the stored password cannot be opened.`,
  engineWhyUnknown:
    "The mail engine did not say what it is doing, which happens when it is newer than this "
    + "window.",
  engineRunning: "Running",
  engineStarting: "Starting…",
  engineRestarting: "Restarting…",
  engineStopped: "Stopped",
  engineFailed: "Startup failed. Restart the app.",
  selfHostProbeFailed: "Check the server address and try again.",
  selfHostProbeNeedsSetup: "Open your server’s address in a browser and finish setup before signing in.",
  selfHostProbeManaged: "This is ohmail Cloud. Go back and choose ohmail Cloud.",
  selfHostProbeLocal: "On the other computer, open Settings → Devices and turn on access for your other devices. Then use the pairing code it shows.",
  installSignOutFailed: "Still signed in. Try signing out again.",
  selfHostProbeAddress: "Check the server address and try again.",
  selfHostProbeRefused: (address: string) => `Nothing is answering at ${address}. Check the address and port.`,
  selfHostProbeWrongServer: (address: string) => `Something answered at ${address}, but it is not an ohmail server.`,
  selfHostProbeTrust: (address: string, file: string) =>
    `This computer does not trust the certificate at ${address}. Save the server’s root certificate as ${file} at the location shown above, then open ohmail again.`,
  selfHostProbeName: "The certificate is for another address. Use the address it was issued for.",
  selfHostProbeValidity: "The server’s certificate is not currently valid. Check the date and time on both computers.",
  gateShellUnavailable: "Mailbox unavailable. Try opening it again.",
  gateReload: "Reload the app to try again.",
  selfHostSignInCredentials: "Check your sign-in details and try again.",
  selfHostSignInCode: "The code was refused. Try the current code from your authenticator app.",
  selfHostSignInUnreachable: "The server could not be reached. Try again.",
  selfHostSignInAccount: "This app is set up for a different account.",
  selfHostSignInRateLimit: "There were too many sign-in attempts. Wait a few minutes and try again.",
  selfHostSignInLocked: "There were too many failed sign-in attempts. Wait fifteen minutes and try again.",
  selfHostSignInEnrollment: "Set up an authenticator in your browser, then sign in here.",
  selfHostSignInFailed: "Sign-in failed. Try again.",
  selfHostNoAddress: "Your server's address is missing.",
  selfHostInvalidAddress: "That does not look like a server address. Enter the address you use to open ohmail in your browser.",
  selfHostNoMailbox: "Your ohmail address on that server is missing.",
  selfHostInvalidMailbox: "That does not look like a mailbox address.",
  selfHostCouldNotUndo: "This computer is now set up for that address. Open this door again to give a different one.",
  selfHostConfigureFailed: "Server settings unchanged. Try again.",
  selfHostStillStarting: "Still starting. Try again shortly.",
  /* THE MACHINE'S WORD, WHERE IT USED TO SAY "computer" REGARDLESS. The sentence one row above
     already resolved it; this one did not, so a Windows install read "This computer's keystore"
     beside "This PC's keystore would not answer, so …". One fact, one word. */
  engineNoKey: (machine: string) => `This ${machine}'s keystore would not answer.`,
  engineNotConfigured: "No mailbox chosen",
  engineUnknown: "Not in this build",
  installChangingHead: "Sign-in",
  installNameLinux: "ohmail on Linux",
  installNameMac: "ohmail on Mac",
  installNameWindows: "ohmail on Windows",
  installThisComputer: "This computer",
  installAccount: "Account",
  installUnreachable: "Unreachable",
  installConnectionUnknown: "Unknown",
  installMailboxCount: (count: number, role: "reader" | "organizer"): string => `${count} · ${role === "reader" ? "reader" : "organizes"}`,
  installSignInAgain: "Sign in again",
  installSignInAgainWhy:
    "Your hosted session has gone. Signing in happens in the mail engine on this machine.",
  /* ── PAIR AGAIN, offered only when the pairing has ended ────────────────────────────────
     "The copy here is kept" is a claim about `enforceMirrorOwner`: a redeem against the SAME
     account over the running engine keeps the mirror, and only a door CHANGE discards it. If the
     re-pair ever went through a reconfigure this sentence becomes false and goes with it. */
  installPairAgain: "Pair again",
  installPairAgainWhy: (host: string, machine: string) =>
    `The pairing with ${host} has ended. A new link from its Settings → Devices pairs this `
    + `${machine} again; the copy here is kept.`,
  /* ── SETTING THIS MACHINE UP ON ITS OWN ──────────────────────────────────────────────────
     The description LEADS with the condition — "If {host} will not come back." — so that a person
     reading the pane in the ordinary case does not read the row as a recommendation. It is on the
     pane in every connection state, because leaving a host is a thing somebody may do on purpose
     and a control that appears only during a failure is one nobody can plan with.

     "The copy from {host} is discarded and read again from the server" is the switch's real
     behaviour, not a softer version of it: `enforceMirrorOwner` discards a mirror whose owner
     changed, and the door change here is exactly that. Saying "frozen" would be the hosted
     door's sentence borrowed for a path that does not freeze anything. */
  takeoverLabel: (machine: string) => `Set this ${machine} up on its own`,
  takeoverAction: "Set up on its own…",
  takeoverWhy: (host: string, machine: string) =>
    `If ${host} will not come back. This ${machine} then opens your mail server itself and takes `
    + `over the organizing. The copy from ${host} is discarded and read again from the server; the `
    + `mailboxes ${host} held are listed first.`,
  takeoverLead: (machine: string, host: string) =>
    `This ${machine} will open your mail server itself and organize it, as ${host} did. The copy `
    + `from ${host} is discarded and read again from the server. Nothing on the server changes `
    + "until you agree to organize, one mailbox at a time.",
  takeoverRoster: (host: string) => `Mailboxes ${host} held`,
  /* "THE SERVERS ARE FILLED IN" WAS HERE AND IT WAS FALSE. The roster is read from the mirrored
     `GET /mailboxes` rows, and that answer carries an address and no IMAP or SMTP host at all —
     so nothing could have been pre-filled and the sentence promised a convenience the next screen
     would not deliver. What the roster genuinely gives somebody is the LIST: which mailboxes the
     other computer was organizing, and what they are called. That is what it now says. */
  takeoverRest: (count: number) =>
    count === 1
      ? "The other mailbox: add it afterwards under Settings → Mailboxes."
      : `The other ${count} mailboxes: add them afterwards under Settings → Mailboxes.`,
  /* THE ROSTER COULD NOT BE READ — never an empty list presented as "none". A takeover started
     from the revoked notice runs outside the mail client, where the shared facts hook does not
     exist, and a read that fails there must not be spelled the same as a host that held nothing.
     The `MailboxProbe` null-versus-empty rule, said on screen. */
  takeoverRosterUnknown: (host: string) =>
    `Could not read which mailboxes ${host} held; enter the server by hand.`,
  installSwitch: "Mail server or account",
  installSwitchWhy: (machine: string) =>
    `Open a different mail server, or move between this ${machine} and your hosted account. The `
    + "copy of your mail from this one is frozen where it is rather than deleted, so coming back "
    + "does not cost a full re-sync.",
  installSwitchAction: "Switch",
  /* ── THE PAIRED DOOR'S THREE VARIANTS OF ROWS THAT ALREADY EXIST ─────────────────────────
     Each differs from the sentence above it in the one way that matters: the hosted wording says
     "the login — the stored password, or the session for your hosted account", and a paired
     install has neither. What it has is a pairing with a named computer, and what a person needs
     to know is that ending it takes nothing off either machine's disk. */
  installSwitchWhyHost: (host: string, machine: string) =>
    `Open a different door: your own mail server, another computer, or a hosted account. The copy `
    + `from ${host} on this ${machine} is discarded; your mailbox itself is untouched.`,
  /* AN UNDONE PAIRING THE OTHER COMPUTER DID NOT TAKE BACK. It names where to look and promises
     nothing: this install holds no session there any more, so only that computer can remove it. */
  pairingLeftAt: (host: string, machine: string) =>
    `A pairing with ${host} did not finish. This ${machine} may still be listed on ${host} under `
    + "Settings → Devices.",
  /* A SIGN-OUT ITS SERVER DID NOT CONFIRM. This install is signed out either way; the account's own
     list may still show it, and only that list can say, so the sentence names where it is. */
  signedOutStillListed: (machine: string, where: string) =>
    `Signed out on this ${machine}. It may still be listed under Settings → Devices on ${where} until `
    + "it is removed there.",
  /* THE WINDOW'S CHANGES KEPT ON THIS COMPUTER for an account that is not signed in here: they are
     sent under their own keys when that account signs in again on this computer, and only then. */
  changesWaiting: (count: number, who: string, machine: string) =>
    `${count === 1 ? "One change" : `${count} changes`} for ${who} waiting on this ${machine}. `
    + `Sent when ${who} signs in again here.`,
  installSignOutWhyHost: (host: string, machine: string) =>
    `Ends the pairing with ${host} and forgets which mailbox this is. Your mail stays on this `
    + `${machine} and on your server.`,
  installSignOutConfirmWhyHost: (machine: string, host: string) =>
    `The copy of your mail already on this ${machine} stays where it is. What is cleared is the `
    + `pairing with ${host} and which door this install came in by. Nothing is removed from your `
    + "mail server.",
  installSignOutConfirm: "Sign out of this mailbox?",
  installSignOutConfirmWhy: (machine: string) =>
    `The copy of your mail already on this ${machine} stays where it is. What is cleared is the `
    + "login — the stored password, or the session for your hosted account — and which door this "
    + "install came in by. Nothing is removed from your mail server.",
  installSigningOut: "Signing out…",
  installSignOutWhy: (machine: string) =>
    `Clears the login and forgets which mailbox this is. Your mail stays on this ${machine} and `
    + "on your server.",
  /* ── "NEVER PASSES THROUGH THE APP'S WINDOW" WAS FALSE OF THE WINDOW IT IS TYPED INTO ────
     The mailbox password is typed here and travels from here to the engine over the bridge. What
     never passes through this window is a HOSTED account's session, which the engine establishes
     itself — so the sentence says that, and keeps the two halves that are measured true: nothing
     secret reaches the settings file (`refuse_secrets`), and nothing of it reaches us. */
  installPasswordNote:
    "Your mailbox password goes from this window straight to the mail engine on this computer, "
    + "which seals it under this install's key. It is never written to the app's settings file, "
    + "and it never reaches us. A hosted account's session is not typed at all: the engine "
    + "establishes that itself, and this window never holds it.",

  /* ── SETTINGS → GENERAL: the mailto row, and the one-time ask over the mail ──────────────── */
  mailtoLabel: "Default mail app",
  mailtoIsDefaultWhy: "Email links on this computer open a new message in ohmail.",
  mailtoWhy: "Which app opens email links (mailto) on this computer.",
  mailtoAsking: "Asking…",
  mailtoMakeDefault: "Make default",
  mailtoAskingSystem: "Asking the system…",
  mailtoAskTitle: "Open email links with ohmail?",
  mailtoAskBody:
    "Clicking an email address anywhere on this computer would start a new message here. You can "
    + "change this later in Settings.",
  mailtoNotNow: "Not now",
  mailtoDone: "Done",
  mailtoAfterDialog: "macOS is applying the change — confirm its dialog if one appears.",
  mailtoAfterSettings: "Windows Settings is open — choose ohmail under Default apps.",
  mailtoAfterSet: "Mail links on this computer open in ohmail now.",
  mailtoAfterPending: "The change was sent to your desktop, and it has not taken effect yet.",
  mailtoAfterSent: "The request was sent.",
  mailtoStateOther: "Another app",
  mailtoStateUnknown: "Not known",
  mailtoStateChecking: "Checking…",

  /* ── THE GATE, THE BOOT AND THE THINGS THAT GO WRONG ─────────────────────────────────────── */
  gateCannotOpen: "ohmail cannot open your mailbox",
  gateFoot:
    "Your mail is untouched. It is on your own server, or in your hosted account, and this app "
    + "has not changed either.",
  gateTryAgain: "Try again",
  /* Where there is no engine to restart (the shell did not answer, or this build carries none),
     the press only asks again, and its label says so. */
  gateReadAgain: "Read again",
  /* ── THE KEY STORE WOULD NOT ANSWER — before any mailbox was chosen, so no "your mailbox" ──
     The library's own error ("Couldn't access platform storage: SS error: …") is the log's; the
     card names the store in this platform's words and the remedy, which is a relaunch: the shell
     resolves the key once, at launch. */
  gateKeyringTitle:
    "This computer's keyring is not available",
  gateKeyringWhy:
    "ohmail keeps the key that protects your mailbox passwords in your login keyring, and the keyring did not answer: it is locked, or this computer has none. Unlock it, or create a login keyring (in GNOME with Passwords and Keys, in KDE with KWallet), then press Try again.",
  gateKeychainWhy:
    "ohmail keeps the key that protects your mailbox passwords in your login keychain, and the keychain did not answer. Unlock the login keychain in Keychain Access, then press Try again.",
  gateCredentialsWhy:
    "ohmail keeps the key that protects your mailbox passwords in Windows Credential Manager, and it did not answer. Press Try again; if it keeps happening, ohmail's log file has the details.",
  /* ── A LOCKED LOCAL STORE, in person words ───────────────────────────────────────────────
     The engine reclaims a provably-stale lock on its own; what reaches this card is a record it
     cannot read (a torn file after a power cut) or a live process it cannot tell apart from a
     second engine. The press removes the first and a dead process's lock, never a running one's:
     after a restart that is the previous copy's engine, still closing. Never the engine's JSON. */
  gateLockedStore:
    "Another copy of ohmail may still be running on this computer, or the app did not close "
    + "cleanly last time. ohmail can remove the leftover lock and try again, but never while "
    + "another copy is using it.",
  gateUnlockRetry: "Unlock and retry",
  /* The press kept the lock because its process is still running: the one refusal that may name
     another copy, and only as the likely one, since a recycled pid is a running program too. */
  gateUnlockRefused:
    "The lock was kept: the program holding it is still running, most likely another copy of "
    + "ohmail. Wait a moment and press again; if it keeps happening, restart this computer.",
  /* The press found no engine to start (an inert plan: the key store did not answer, for one). */
  gateUnlockNoEngine:
    "Nothing was removed: ohmail could not get the mail engine ready to start. Press again "
    + "in a moment; if it keeps happening, ohmail's log file has the details.",
  /* The shell did not answer inside the bridge's deadline, so what the press did is not known. */
  gateUnlockNoAnswer: "ohmail did not answer in time. If this card is still here in a moment, press again.",
  /* Any other structured failure names the engine's word for it and where the detail lives —
     never the raw log line. The word is a pointer a person can report, not a sentence. */
  gateEngineReported: (name: string) =>
    `The mail engine could not start (${name}). Quit ohmail and open it again; if it keeps `
    + "happening, ohmail's log file has the details.",
  /* ── A LOCAL STORE THE ENGINE CANNOT OPEN ────────────────────────────────────────────────
     Quitting and reopening runs the same open again, so this card does not suggest it. The one
     press that helps sets the store aside (kept) and makes a new one from the mailbox. */
  gateStoreUnopenable:
    "The copy of your mail on this computer could not be opened. Start over sets it aside and "
    + "makes a new one from your mail; you may be asked for your mailbox password again.",
  gateStartOver: "Start over on this computer",
  gateStartOverRefused:
    "The copy could not be set aside, so nothing was changed. ohmail's log file has the details.",
  gateRetryRefused:
    "The mail engine could not be started again, so nothing changed. ohmail's log file has the details.",
  /* The key store asked again and still did not answer: the card stays, with its press. */
  gateKeyringStillLocked: "Still not available, so nothing changed.",
  /* THE LOCK SCREEN'S SIGN-OUT, REFUSED BY THE SHELL. The session stays, so the button does too. */
  accessLockSignOutRefused: (reason: string) =>
    `Signing out did not finish (${reason}). Press Sign out to try again.`,
  gateWindowSessionGone: "This window’s session ended. Sign in from the main window to continue.",
  gateSessionGone:
    "You were signed out of your hosted account, so this install stopped receiving new mail. "
    + "What was already here is kept; sign in again to reconnect.",
  /* ── NO LONGER PAIRED — its own sentence and its own two actions ─────────────────────────
     `gateSessionGone` says "You were signed out of your hosted account", which on this door names
     an account that has never existed. And one action is not enough here: a person whose pairing
     was revoked either wants it back or wants to stop depending on the other machine, and the
     second of those is the whole point of the product. `gateFoot` below still holds — the mail is
     on the person's own server either way. */
  gateUnpaired: (machine: string, host: string) =>
    `This ${machine} is no longer paired with ${host}. Pair again from its Settings → Devices, or `
    + `set this ${machine} up on its own. The copy of your mail here is kept.`,
  /* …and when the pairing was revoked there (`refresh_revoked`): the engine removed the copy. */
  gateUnpairedRemoved: (machine: string, host: string) =>
    `This ${machine} is no longer paired with ${host}. Pair again from its Settings → Devices, or `
    + `set this ${machine} up on its own. The copy of your mail here was removed.`,
  /* ── A PAIRING THAT WORKED AND NEEDS THE APP REOPENED ────────────────────────────────────
     The card for the one state where nothing is wrong and nothing can be done from inside the
     window. The old mailbox's copy is thrown away on the next launch — the engine cannot do it
     while its own database is open — so until then this install holds a session it may not use.

     IT LEADS WITH THE SUCCESS, because the two states around it lead with failure and a person
     arriving here has just pressed something destructive on purpose. Then the one action, in
     plain words: quit ohmail and open it again. There is deliberately no Relaunch button — this
     window has no command that restarts the app, and a button that did nothing would be worse
     than a sentence that is true. */
  gateRestartTitle: "Pairing finished",
  gateRestart: (host: string) =>
    `This computer is now paired with ${host}. Quit ohmail and open it again to finish `
    + "connecting — the copy of the mail that was here before is replaced on the next start.",
  gatePairAgain: "Pair again",
  gateOwn: "Set up on its own",
  /* ── THE HOSTED ACCOUNT WAS DELETED ─────────────────────────────────────────────────────
     Neither a sign-out nor a broken mailbox, so neither of their sentences. The one way on is
     this computer on its own; `gateFoot` below says the mail on the person's server is fine. */
  gateAccountErased: (machine: string) =>
    `The ohmail account this ${machine} was signed in to was deleted, so its copy of your mail `
    + `was removed from this ${machine}. Set this ${machine} up on its own to keep reading your mail `
    + `from your own server.`,
  gateOpening: "Opening…",
  bootCreatingStore: "Setting up your local mail store…",
  bootOpeningStore: "Opening your local mail store…",
  bootReplayingWal: "Replaying recent changes…",
  bootMigrating: "Updating your local mail store…",
  /* THE SAME SENTENCE, COUNTING. The engine names each migration as it starts it, so the window
     can say how far along the upgrade is — and the number is the difference between a wait a
     person can sit through and a still card they take for a hang (measured: 3 min 58 s behind the
     line above, reported as "stuck"). Only where there is more than one to count; one migration
     has nothing to say that the sentence does not. */
  bootMigratingOf: (applied: number, total: number) =>
    `Updating your local mail store… (${applied} of ${total})`,
  /* Said UNDER the line, and only once the wait has proved itself (five seconds in the phase).
     Saying it immediately would promise a long wait to every launch that has none. */
  bootMigratingSlow: "This can take several minutes on a large mailbox.",
  bootCompacting: "Compacting your local mail store — one-time maintenance…",
  errorUnknown: "Something went wrong and said nothing about what.",
  errorRefused: (status: string) => `The request was refused (${status}).`,
};

/**
 * The live view of the `desktopDoor` namespace. Read it, never the constant above: every member
 * is a getter (or a formatter) over whatever catalogue the host has set, so the same object
 * answers English before a provider exists and German after one does.
 */
export const DOOR_COPY: typeof EN = liveCopy("desktopDoor", EN, {
  installMailboxCount: ["count", "role"],
  doorLocalName: ["machine"],
  diagnosticWritten: ["path"],
  previewMark: ["commit"],
  doorHostSay: ["machine"],
  hostReached: ["host"],
  hostReachedTs: ["machine"],
  hostPairLead: ["machine"],
  hostRefuseNotOhmail: ["host"],
  hostRefuseNotServing: ["host"],
  hostRefuseAccountMismatch: ["host"],
  hostRefuseRestartFirst: ["host"],
  hostRefuseServer: ["host"],
  hostRefuseUnreachable: ["host"],
  hostRefuseRefused: ["host"],
  hostRefuseRateLimited: ["host"],
  hostRefuseAccountUnnamed: ["host"],
  hostRefuseUnsupportedPlatform: ["host"],
  hostRefuseNoSession: ["host"],
  hostRefuseNotAnswering: ["host"],
  hostRefuseNotSetUp: ["host"],
  hostRefuseNothingListening: ["host"],
  hostRefuseTimedOut: ["host"],
  hostRefusePairingUndone: ["host"],
  accessLockSignOutRefused: ["reason"],
  hostRefuseCertName: ["host"],
  hostRefuseCertDate: ["host"],
  hostRefuseCertTrust: ["host"],
  hostRefuseUnknownName: ["host"],
  hostRefuseNoIdentity: ["host"],
  hostFootStale: ["host"],
  /* TWO VALUES, and the ORDER here is the argument order of the formatter above, never the
     order the placeholders happen to appear in the German sentence — German puts `machine`
     first in several of these. `liveCopy` maps positional arguments onto named ICU values, so a
     translation may reorder the words freely and this list is what keeps the values attached to
     the right holes. */
  hostFootStaleWhy: ["when", "machine"],
  hostFootUnknown: ["host"],
  hostCheckLan: ["machine"],
  mailboxWhyViaHost: ["machine", "host"],
  doorHostWhyLan: ["host", "machine"],
  doorHostWhyTs: ["host", "machine", "origin"],
  credHostLiveWhy: ["machine", "host"],
  credSealFailedNote: ["machine"],
  credHostOutWhy: ["host", "machine"],
  connCurrentWhy: ["when"],
  connStaleWhy: ["when", "machine"],
  installPairAgainWhy: ["host", "machine"],
  takeoverLabel: ["machine"],
  takeoverWhy: ["host", "machine"],
  takeoverLead: ["machine", "host"],
  takeoverRoster: ["host"],
  takeoverRest: ["count"],
  takeoverRosterUnknown: ["host"],
  installSwitchWhyHost: ["host", "machine"],
  pairingLeftAt: ["host", "machine"],
  signedOutStillListed: ["machine", "where"],
  changesWaiting: ["count", "who", "machine"],
  installSignOutWhyHost: ["host", "machine"],
  installSignOutConfirmWhyHost: ["machine", "host"],
  gateRestart: ["host"],
  selfHostProbeRefused: ["address"],
  selfHostProbeWrongServer: ["address"],
  selfHostProbeTrust: ["address", "file"],
  gateEngineReported: ["name"],
  gateUnpaired: ["machine", "host"],
  gateUnpairedRemoved: ["machine", "host"],
  gateAccountErased: ["machine"],
  aboutDoorHostWhy: ["host", "machine"],
  localLead: ["machine"],
  serverSignInLead: ["machine"],
  serverReached: ["server", "address"],
  cloudLeadSignIn: ["machine"],
  cloudLeadRevoked: ["machine"],
  cloudLeadReused: ["machine"],
  cloudLeadExpired: ["machine"],
  cloudLeadSealFailed: ["machine"],
  cloudSealPausedTitle: ["machine"],
  cloudApproveHint: ["machine"],
  cloudAddressForDoor: ["machine"],
  cloudApproveOwned: ["machine"],
  cloudApproveDoorChanged: ["machine"],
  cloudApproveNotSaved: ["machine"],
  noBrowser: ["machine"],
  linkNoBrowser: ["machine", "address"],
  linkNotOpened: ["address"],
  cloudJoinNoBrowser: ["machine"],
  mailboxWhyReadsNamed: ["name"],
  credReadyWhy: ["machine"],
  credAbsentWhy: ["machine"],
  engineWhyNoKey: ["machine"],
  engineNoKey: ["machine"],
  installSwitchWhy: ["machine"],
  installSignOutConfirmWhy: ["machine"],
  installSignOutWhy: ["machine"],
  errorRefused: ["status"],
  /* TWO VALUES, in the ARGUMENT order of the formatter above — the same rule as `connStaleWhy`
     and the takeover lines: a translation may put the total first and this list is what keeps
     each number attached to its own hole. */
  bootMigratingOf: ["applied", "total"],
});

/**
 * THE WORD FOR THE MACHINE THIS BUILD RUNS ON, in the reader's language.
 *
 * `machineWordOf` (in `platform.ts`) answers the English word and is the fact; this maps that
 * fact onto a catalogue key. Kept here rather than there because `platform.ts` is a pure
 * statement about the build with no catalogue in it, and a test drives every platform through it
 * from one machine.
 */
export function machineWord(): string {
  switch (MACHINE_WORD) {
    case "Mac": return DOOR_COPY.machineMac;
    case "PC": return DOOR_COPY.machinePc;
    default: return DOOR_COPY.machineComputer;
  }
}

/**
 * WHICH KEY STORE THE KEYRING CARD NAMES, by the platform this build is for (`BUILD_PLATFORM`):
 * the Mac's login keychain, Windows' Credential Manager, and the login keyring everywhere else —
 * the Secret Service a Linux desktop's keyring daemon serves.
 */
export function keyringSentence(platform: string): string {
  switch (platform) {
    case "darwin": return DOOR_COPY.gateKeychainWhy;
    case "win32": return DOOR_COPY.gateCredentialsWhy;
    default: return DOOR_COPY.gateKeyringWhy;
  }
}

export function installName(): string {
  switch (BUILD_PLATFORM) {
    case "linux": return DOOR_COPY.installNameLinux;
    case "darwin": return DOOR_COPY.installNameMac;
    case "win32": return DOOR_COPY.installNameWindows;
    default: return "ohmail";
  }
}
