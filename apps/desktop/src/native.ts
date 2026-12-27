/**
 * THE NATIVE CHROME, from the window's side: the menu bar, the OS notification centre, the
 * badge on the dock icon. All three are the SHELL's to perform — each is an event the shell
 * emits or a command it registers, and this file is the whole of what the window may say about
 * them. The MENU pushes: a chosen item arrives as one event with a view id, and navigation goes
 * through the same function the rail, palette and number keys use. NOTIFICATION and BADGE pull:
 * what counts as unread is a question about mail. The command channel is the runtime's own
 * global (`withGlobalTauri` is false); listening is `plugin:event|listen` under the one grant
 * `core:event:allow-listen`, and emitting is NOT granted — the window cannot make the shell hear.
 */

/** The event the shell emits when a navigation item is chosen from the menu. */
export const MENU_NAVIGATE_EVENT = "menu:navigate";

/** The event the shell emits when a COMMAND item is chosen — compose, settings, search, … */
export const MENU_COMMAND_EVENT = "menu:command";

/**
 * The event the shell emits when an `ohmail://link?code=…` activation arrives. A THIRD channel
 * rather than a third name on the menu's: the payloads are different kinds of value, each union
 * closed on its own terms — a menu payload is one of a fixed list this bundle knows; this one
 * is an opaque server-minted string this bundle deliberately does not pattern-check. Sharing an
 * event would let a shell one version ahead turn one into the other. What arrives is the
 * handoff CODE and never a token — the shell claims nothing; the window sends the code down
 * the same bridge the retyped one has always gone down.
 */
export const LINK_CODE_EVENT = "link:code";

/**
 * The views the menu can reach, in the order it lists them — and therefore the order their
 * ⌘1…⌘7 accelerators run in.
 *
 * SEVEN, and the same seven the rail lists first. It is deliberately not every view: Search has
 * its own key, Settings is not somewhere anybody flicks to, and Tags are the user's own and
 * change. The Rust side names the same list; `menu.rs` carries the reasoning for why the two
 * are written down twice and what keeps them in step.
 */
export const MENU_VIEWS = ["ohbox", "reads", "receipts", "screener", "triage", "parked", "resurface"] as const;

export type MenuView = (typeof MENU_VIEWS)[number];

/** A pile the menu opens at its own address, as the rail does; every other view goes by its name. */
type MenuPileView = "parked" | "resurface";
const PILE_OF_VIEW: Readonly<Record<MenuPileView, "aside" | "resurface">> = { parked: "aside", resurface: "resurface" };

/** A View item's place, opened through the client's own navigation: the rail's way to a pile, `go` for the rest. */
export function openMenuView(
  view: MenuView,
  ways: { go: (view: Exclude<MenuView, MenuPileView>) => void; goPile: (pile: "aside" | "resurface") => void },
): void {
  if (view === "parked" || view === "resurface") ways.goPile(PILE_OF_VIEW[view]);
  else ways.go(view);
}

/**
 * The commands the menu can ask for, and therefore what its ⌘N / ⌘, / ⌘F / ⌘K / ⌘/ items do.
 *
 * Every one is something the client already does. The menu is a second WAY to one implementation
 * and never a second implementation: `DesktopGate` maps each id onto the same call the key or the
 * palette entry makes. The Rust side names the same list; `menu.rs` carries the reasoning for why
 * the two are written down twice and what keeps them in step.
 */
export const MENU_COMMANDS = ["compose", "settings", "search", "palette", "shortcuts"] as const;

type SettingsMenuRoute = `#/settings/${string}` | `#/cal/calendars${string}` | `#/cal/cal-setup${string}`;
export type MenuCommand = (typeof MENU_COMMANDS)[number] | SettingsMenuRoute;

/**
 * The event the shell emits when a `mailto:` activation arrives — and it carries NOTHING.
 *
 * A fourth channel, and a different shape from the third: the link itself waits in the shell
 * until this window CLAIMS it over {@link claimMailto}, take-once. The claim shape exists for
 * the activation that STARTS the app — an event emitted before this bundle's scripts run is an
 * event nobody hears, and a mailto click is precisely the click that launches a closed mail
 * client. The window claims on this poke and once at mount, and the same link can never seed
 * two compose forms.
 */
export const MAILTO_EVENT = "link:mailto";

/** The shell's bounded text handoff for an .ics activation. */
export const CALENDAR_FILE_EVENT = "calendar:file";

/** The commands the shell registers for this file. Named once so a typo is one place. */
const NOTIFY_COMMAND = "notify";
const ALERTS_COMMAND = "alerts_set";
const BADGE_COMMAND = "set_badge";
const OPEN_COMMAND = "open_link";
const MAILTO_CLAIM_COMMAND = "mailto_claim";
const CALENDAR_FILE_CLAIM_COMMAND = "calendar_file_claim";
const DEFAULT_MAIL_STATUS_COMMAND = "default_mail_status";
const DEFAULT_MAIL_REQUEST_COMMAND = "default_mail_request";
const UI_VITALS_COMMAND = "ui_vitals";
const WINDOW_READY_COMMAND = "window_ready";
const TEXT_SIZE_COMMAND = "set_text_size";
const RENDERED_LINKS_COMMAND = "rendered_links_batch";
const LINK_ASK_OPEN_COMMAND = "link_ask_open";
const PAGE_SELECTION_COMMAND = "page_selection";

/**
 * The places on the web this app can open, named as PLACES and never as addresses. A hosted
 * account is administered on the web — plan, password, authenticator — so Settings needs a way
 * OUT to the browser, and the way out is deliberately not a URL: the window passes one of these
 * keys and the shell's own table decides what it means. Were a URL the argument, anything that
 * ever got a string into this page — a mail body, a display name, a sanitizer hole — could open
 * an arbitrary address in the user's real browser, signed in to everything. It also keeps this
 * bundle free of any host name at all, which is the claim the preview artifact is built on.
 */
export const WEB_PLACES = [
  "account", "security", "billing",
  // Connecting, updating or disconnecting a hosted mailbox needs a recent factor.
  // Managed desktop sign-in carries no factor time. The browser handles verification.
  "mailboxes", "calendar",
  // Pairing and revoking devices also need a recent factor in the browser.
  "devices",
  // `storage` is Settings → Storage: Change plan and Add storage mint their page only after a
  // recent second factor, which this window cannot assert, so the press opens the pane there.
  "storage",
  // `link-desktop` is the odd one and worth naming: every other place here administers an
  // account this app is already serving, and this one is opened BEFORE there is a session — it
  // is the browser half of signing in, where the page mints a one-use code the person retypes
  // into the app. Same mechanism, same table, no exception to the no-URL rule.
  "link-desktop",
  // `approve` is the one-confirm sign-in: the page names this computer and the person confirms
  // there. Opened ONLY through {@link openApprovalPage}, with the request id the engine was
  // given; the shell refuses the key without one.
  "approve",
  "privacy", "subprocessors", "support",
  // The Cloud door's sign-up page and the setup behind a sign-in; both lead to the purchase step,
  // so their presses render only where `linksOutToBilling()` is true.
  "join", "setup", "forgot-password",
] as const;

export type WebPlace = (typeof WEB_PLACES)[number];

/**
 * Open one of {@link WEB_PLACES} in the user's own browser. Nothing is fetched here or by the
 * shell: the browser makes the request as itself. A refusal comes back as a rejection for the
 * caller to show. `challenge` IS A VALUE, AND STILL NOT A URL: the sign-in page needs the
 * public half of a PKCE pair whose secret half is in the engine's memory. This window passes
 * the place and the 43 characters; the SHELL decides scheme, host, path and parameter name —
 * refusing a value that is not challenge-shaped, because a page opened without the commitment
 * mints an UNBOUND code while this app goes on holding a verifier. Omitted for every other
 * place, absent rather than empty: the shell's `Option<String>` and "no parameter" are one fact.
 */
export async function openWeb(place: WebPlace, challenge?: string): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(OPEN_COMMAND, challenge ? { key: place, challenge } : { key: place });
}

/** The shell checks that this is still the configured server, then supplies the recovery path. */
export async function openServerPasswordReset(expectedServer: string): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(OPEN_COMMAND, { key: "server-forgot-password", expectedServer });
}

/** Open the configured server's setup in the browser. */
export async function openServerSetup(expectedServer: string): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(OPEN_COMMAND, { key: "server-setup", expectedServer });
}

export type ServerSettingsPane =
  | "account" | "security" | "devices" | "storage" | "mailboxes"
  | "calendar-google" | "calendar-microsoft";

/** Ask the native shell to prepare a browser handoff for the account shown by this frame. */
export async function openServerSettings(
  place: ServerSettingsPane,
  expectedServer: string | undefined,
  expectedAccount: string | null,
): Promise<void> {
  const shell = internals();
  if (!shell || !expectedServer || !expectedAccount) throw new Error("No server account is confirmed");
  await shell.invoke(OPEN_COMMAND, { key: `server-${place}`, expectedServer, expectedAccount });
}

/**
 * Open the approval page for the request the engine holds. `request` IS A VALUE, NOT A URL, for
 * {@link openWeb}'s reason: the shell owns the address and admits exactly a request id (36
 * characters, hex and hyphens) after its own parameter name. The verifier never leaves the engine.
 */
export async function openApprovalPage(request: string): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(OPEN_COMMAND, { key: "approve", request });
}

interface TauriInternals {
  metadata?: { currentWindow?: { label?: string } };
  invoke(command: string, payload?: Record<string, unknown>, options?: unknown): Promise<unknown>;
  transformCallback(callback: (payload: unknown) => void, once?: boolean): number;
}

function internals(): TauriInternals | null {
  const host = globalThis as { __TAURI_INTERNALS__?: Partial<TauriInternals> };
  const found = host.__TAURI_INTERNALS__;
  if (typeof found?.invoke !== "function" || typeof found?.transformCallback !== "function") {
    return null;
  }
  return found as TauriInternals;
}

/**
 * Which view a `menu:navigate` payload names, or null when it names none.
 *
 * A closed union and not a cast. The payload crosses a process boundary, and a shell one version
 * ahead of this bundle could name a view that does not exist here — navigating to it would put
 * the client on its fallback route, which looks like the menu item going to the wrong place.
 * Null is "this window does not know that one", and the caller does nothing.
 */
export function viewOfMenuPayload(payload: unknown): MenuView | null {
  return oneOf(payload, MENU_VIEWS);
}

/**
 * Which command a `menu:command` payload names, or null when it names none.
 *
 * The same closed-union rule as {@link viewOfMenuPayload} and separate from it for the reason
 * `menu.rs` gives: an unknown VIEW and an unknown COMMAND are different facts, and folding both
 * into one union would let a shell one version ahead turn a command this bundle has never heard
 * of into a navigation to a route it does not have.
 */
export function commandOfMenuPayload(payload: unknown): MenuCommand | null {
  const word = menuWord(payload);
  if (word && (/^#\/settings\//.test(word) || /^#\/cal\/(?:calendars(?:\/|[?]|$)|cal-setup(?:[?]|$))/.test(word))) {
    return word as SettingsMenuRoute;
  }
  return oneOf(word, MENU_COMMANDS);
}

function menuWord(payload: unknown): string | null {
  const word = typeof payload === "string" ? payload : (payload as { payload?: unknown } | null)?.payload;
  return typeof word === "string" ? word : null;
}

/** The string a menu event carried, if it is one of `allowed`. */
function oneOf<T extends string>(payload: unknown, allowed: readonly T[]): T | null {
  const raw = menuWord(payload);
  if (raw === null) return null;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : null;
}

/**
 * Run `go` whenever the menu asks for a view. Resolves once the shell has the listener.
 *
 * Never rejects on a missing shell: this bundle is also loaded outside the app (a development
 * server, the render check), and a menu that is not there is not a failure — there is simply
 * nothing to listen to. A shell that IS there and refuses the listen does reject, because that
 * is a capability that was not granted and the app is quietly missing half its menu.
 */
export async function onMenuNavigate(go: (view: MenuView) => void): Promise<void> {
  await listen(MENU_NAVIGATE_EVENT, viewOfMenuPayload, go);
}

/**
 * Run `run` whenever the menu asks for a command. Same contract as {@link onMenuNavigate}.
 */
export async function onMenuCommand(run: (command: MenuCommand) => void): Promise<void> {
  await listen(MENU_COMMAND_EVENT, commandOfMenuPayload, run);
}

/**
 * The handoff code a `link:code` payload carried, or null when it carried none. NOT a closed
 * union like the two above: a menu payload names one of a known list, but a handoff code is a
 * server-minted opaque string — a shape assertion here would be a second, quieter definition of
 * what the account issues, working until the issuer changes and then refusing every valid code
 * with a sentence nobody can see. `doors.ts` declines the same assertion; the shell's parser
 * has already refused every link that is not exactly `ohmail://link?code=…`. What is checked is
 * what a TYPE cannot be trusted for across a process boundary: a non-empty string. The rest is
 * the engine's answer to make.
 */
export function codeOfLinkPayload(payload: unknown): string | null {
  const raw =
    typeof payload === "string"
      ? payload
      : typeof (payload as { payload?: unknown } | null)?.payload === "string"
        ? (payload as { payload: string }).payload
        : null;
  const code = raw === null ? "" : raw.trim();
  return code.length > 0 ? code : null;
}

/**
 * ONE SHELL-SIDE LISTENER FOR THE LIFE OF THE WINDOW, and the latest handler wins. The menu's
 * two are registered once by `DesktopGate`, which mounts once. The sign-in screen mounts
 * whenever somebody picks the hosted door and unmounts on the way back — registering per mount
 * would stack listeners in the SHELL, every stale one firing on the next activation with an
 * old mount's props, submitting one code several times against different closures.
 * Unregistering is deliberately unavailable: it would cost `core:event:allow-unlisten`, a
 * SECOND core permission, and the grant is one receive-only permission on purpose. So:
 * register once, swap the handler — the mount a person is looking at is the one that answers.
 */
let linkCodeHandler: ((code: string) => void) | null = null;
let linkCodeListening = false;

/**
 * Run `run` when a scheme activation hands this window a handoff code.
 *
 * Same contract as {@link onMenuNavigate}: never rejects on a missing shell, because this bundle is
 * also loaded outside the app, and there is simply nothing to listen to there.
 */
export async function onLinkCode(run: (code: string) => void): Promise<void> {
  linkCodeHandler = run;
  if (linkCodeListening) return;
  linkCodeListening = true;
  await listen(LINK_CODE_EVENT, codeOfLinkPayload, (code) => linkCodeHandler?.(code));
}

/** Stop answering activations — the mount that registered is going away and none replaced it. */
export function offLinkCode(run: (code: string) => void): void {
  if (linkCodeHandler === run) linkCodeHandler = null;
}

/**
 * The event the shell emits when a link will not open, wherever it was drawn: the address, at most
 * the shell's gate bound, and why. One listener for the life of the window and the latest handler
 * wins, {@link onLinkCode}'s shape, because the gate re-registers with its toast.
 */
export const LINK_REFUSED_EVENT = "link:refused";
const REFUSED_URL_MAX = 4096;

/**
 * Why a link did not open, in the shell's log word (`Why` in `rendered_links.rs`): ohmail's own gate
 * refused it (`shape`, `unrendered`, `gesture`), or this computer's opener did (`opener`).
 */
export type LinkRefusalWhy = "shape" | "unrendered" | "gesture" | "opener";
const REFUSAL_WHYS: readonly string[] = ["shape", "unrendered", "gesture", "opener"];

/** A refused link: its address and why. */
export interface LinkRefusal {
  url: string;
  why: LinkRefusalWhy;
}

let linkRefusedHandler: ((refusal: LinkRefusal) => void) | null = null;
let linkRefusedListening = false;

/** The refusal a `link:refused` payload carried, or null for anything that is not one. */
export function refusalOfPayload(payload: unknown): LinkRefusal | null {
  const raw = typeof (payload as { url?: unknown } | null)?.url === "string"
    ? payload
    : (payload as { payload?: unknown } | null)?.payload;
  const url = (raw as { url?: unknown } | null)?.url;
  const why = (raw as { why?: unknown } | null)?.why;
  if (typeof url !== "string" || url.length === 0 || url.length > REFUSED_URL_MAX) return null;
  if (typeof why !== "string" || !REFUSAL_WHYS.includes(why)) return null;
  return { url, why: why as LinkRefusalWhy };
}

/** Run `run` when the shell refuses a link a person clicked. */
export async function onLinkRefused(run: (refusal: LinkRefusal) => void): Promise<void> {
  linkRefusedHandler = run;
  if (linkRefusedListening) return;
  linkRefusedListening = true;
  await listen(LINK_REFUSED_EVENT, refusalOfPayload, (refusal) => linkRefusedHandler?.(refusal));
}

/** Stop answering refusals — the registering mount is going away and none replaced it. */
export function offLinkRefused(run: (refusal: LinkRefusal) => void): void {
  if (linkRefusedHandler === run) linkRefusedHandler = null;
}

/**
 * The event the shell emits when it holds the press of a link whose label names another site
 * (`data-ohmail-ask`): the token it holds the press under and the address, which this window names
 * to the person. Only the token goes back ({@link linkAskOpen}). One listener for the life of the
 * window and the latest handler wins, {@link onLinkRefused}'s shape.
 */
export const LINK_ASK_EVENT = "link:ask";

/** A held press: the shell's token and the address it opens on Open. */
export interface LinkAsk {
  token: string;
  url: string;
}

let linkAskHandler: ((ask: LinkAsk) => void) | null = null;
let linkAskListening = false;

/** The held press a `link:ask` payload carried, or null for anything that is not one. */
export function askOfPayload(payload: unknown): LinkAsk | null {
  const raw = typeof (payload as { token?: unknown } | null)?.token === "string"
    ? payload
    : (payload as { payload?: unknown } | null)?.payload;
  const token = (raw as { token?: unknown } | null)?.token;
  const url = (raw as { url?: unknown } | null)?.url;
  if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) return null;
  if (typeof url !== "string" || url.length > REFUSED_URL_MAX) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  } catch {
    return null;
  }
  return { token, url };
}

/** Run `run` when the shell holds a press to ask about. */
export async function onLinkAsk(run: (ask: LinkAsk) => void): Promise<void> {
  linkAskHandler = run;
  if (linkAskListening) return;
  linkAskListening = true;
  await listen(LINK_ASK_EVENT, askOfPayload, (ask) => linkAskHandler?.(ask));
}

/** Stop answering asks — the registering mount is going away and none replaced it. */
export function offLinkAsk(run: (ask: LinkAsk) => void): void {
  if (linkAskHandler === run) linkAskHandler = null;
}

/**
 * Open the press the shell holds under `token`, once. No address crosses: the shell opens what it
 * holds. Rejects with the shell's sentence when it holds nothing under that token any more.
 */
export async function linkAskOpen(token: string): Promise<void> {
  const shell = internals();
  if (!shell) throw new Error("There is no app shell to ask.");
  await shell.invoke(LINK_ASK_OPEN_COMMAND, { token });
}

/**
 * THE ENGINE'S MENU OVER A LETTER. A letter's own frame runs no script, so a right-click in it reaches no page code;
 * the shell's hook shuts the engine's menu there and hands the page the point in CSS px, or no point when the menu
 * key opened it (`letter_menu.rs`). The page opens the menu it opens beside the letter (`engine-menu.ts`).
 */
export const LETTER_MENU_EVENT = "letter:menu";

/** Where the menu was asked for: the point, or `null` for the menu key. `null` overall for any other shape. */
export function letterMenuOfPayload(event: unknown): { at: { x: number; y: number } | null } | null {
  const value = (event as { payload?: unknown } | null)?.payload;
  if (value === null || typeof value !== "object") return null;
  const { x, y } = value as { x?: unknown; y?: unknown };
  if (x === undefined && y === undefined) return { at: null };
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { at: { x, y } };
}

/** Run `open` whenever the shell asks for the page's menu over a letter. Same contract as {@link onMenuNavigate}. */
export async function onLetterMenu(open: (at: { x: number; y: number } | null) => void): Promise<void> {
  await listen(LETTER_MENU_EVENT, letterMenuOfPayload, ({ at }) => open(at));
}

/**
 * The page's half of that question on WebKit, which cannot say which document a right-click landed in: whether the
 * page's own document holds selected text, so a right-click on that text keeps the system's Copy. One bool.
 */
export function reportPageSelection(held: boolean): void {
  const shell = internals();
  if (!shell) return;
  void shell.invoke(PAGE_SELECTION_COMMAND, { held }).catch(() => undefined);
}

/** A targeted shell event belongs only to the window Tauri created with this label. */
export function windowEventTarget() {
  const label = internals()?.metadata?.currentWindow?.label;
  return label ? { kind: "WebviewWindow", label } : { kind: "Any" };
}

/** One `plugin:event|listen`, shared by the two menu channels. */
async function listen<T>(
  event: string,
  parse: (payload: unknown) => T | null,
  run: (value: T) => void,
): Promise<void> {
  const shell = internals();
  if (!shell) return;
  const handler = shell.transformCallback((payload: unknown) => {
    const value = parse(payload);
    if (value !== null) run(value);
  });
  await shell.invoke("plugin:event|listen", {
    event,
    target: windowEventTarget(),
    handler,
  });
}

/** A notice as the shell reads it: a kind, with its numbers and closed words beside it. */
export interface OsNotice {
  readonly kind: string;
  readonly [member: string]: unknown;
}

/**
 * Put one notice in the operating system's notification centre. The window hands over the notice
 * as the gate answered it, a kind and its numbers and closed words, and the SHELL writes the words
 * (`src-tauri/src/notice.rs`): the page has no notification permission under this CSP, and a window
 * that could post any title and body is a door for whatever reached the page. A refusal
 * (notifications off, a platform without them) comes back as a rejection and is the caller's to
 * swallow. NAMED `postOsNotice`, NOT `notify`: the census "nothing draws a notice outside an
 * emitter" keys on a name, and `notify` is also the client-engine's subscriber callback. The
 * notice's full type is the emitter's (`NoticeShell.post`); this file keeps its own shape of it: the
 * first frame's stamp reaches this file and may reach no package, not even for a type.
 */
export async function postOsNotice(
  notice: OsNotice, opening?: NoticeWriter & { letter?: string; details?: { sender: string; subject: string }; summary?: readonly unknown[] },
): Promise<void> {
  const shell = internals();
  if (!shell) {
    if (notice.kind === "cal_invitation") throw new Error("The native notification bridge is unavailable.");
    return;
  }
  await shell.invoke(NOTIFY_COMMAND, opening === undefined ? { notice } : { notice, opening });
}

/** The shell's current document and sign-in, captured when the frame mounts. */
export interface NoticeWriter { document: number; session: number }
type NoticeOpening = NoticeWriter & { scope: string } & ({ letter: string | null } | { event: string; startMs?: number });

let noticeOpening: ((opening: NoticeOpening) => void) | null = null;
let noticeOpeningShell: ReturnType<typeof internals> = null;

/** Keep one native listener and dispatch only to the mounted frame. */
export function watchNoticeOpening(run: (opening: NoticeOpening) => void): () => void {
  noticeOpening = run;
  const shell = internals();
  if (shell && shell !== noticeOpeningShell) {
    noticeOpeningShell = shell;
    void listen("notice:open", readNoticeOpening, (opening) => noticeOpening?.(opening)).catch(() => {
      if (noticeOpeningShell === shell) noticeOpeningShell = null;
    });
  }
  return () => { if (noticeOpening === run) noticeOpening = null; };
}

function readNoticeOpening(event: unknown): NoticeOpening | null {
  const value = (event as { payload?: Partial<NoticeWriter> & {
    scope?: unknown; letter?: unknown; event?: unknown; startMs?: unknown;
  } } | null)?.payload;
  if (!value || typeof value.scope !== "string" || typeof value.document !== "number" ||
      typeof value.session !== "number" || !Number.isSafeInteger(value.document) || !Number.isSafeInteger(value.session)) return null;
  const owner = { document: value.document, session: value.session, scope: value.scope };
  if (typeof value.event === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value.event)) {
    if (value.startMs !== undefined && (typeof value.startMs !== "number" || !Number.isSafeInteger(value.startMs) || value.startMs < 0)) return null;
    return { ...owner, event: value.event, startMs: value.startMs as number | undefined };
  }
  if (value.letter === null || (typeof value.letter === "string" && /^[\w-]{1,128}$/.test(value.letter))) {
    return { ...owner, letter: value.letter };
  }
  return null;
}

let noticeRevision = 0;

/**
 * Hand the shell the calendar's alerts for the mailbox it serves, whole: the set replaces the one before and an
 * empty set takes every alert back. The SHELL rings them at their minute with this window minimized or hidden
 * (`src-tauri/src/alerts.rs`), in its own words; it refuses anything but one closed set made under the mailbox it is
 * serving, and answers the ids it now holds. A refusal comes back as a rejection, the caller's to swallow.
 */
export async function setOsAlerts(set: { readonly scope: string; readonly alerts: readonly unknown[] }, writer: NoticeWriter | null): Promise<string[]> {
  const shell = internals();
  if (!shell || writer === null) return [];
  // Different IPC fetches and their postMessage retries can reach the shell in any order.
  const held = await shell.invoke(ALERTS_COMMAND, { set }, { headers: {
    "x-ohmail-notice-document": String(writer.document),
    "x-ohmail-notice-session": String(writer.session),
    "x-ohmail-notice-revision": String(++noticeRevision),
  } });
  return Array.isArray(held) ? held.filter((id): id is string => typeof id === "string") : [];
}

/**
 * How many pieces of mail the icon should say are waiting.
 *
 * Clamped and floored here rather than at the command, so the number the window believes and
 * the number the icon shows are the same one. Zero means "take the badge off" — not "show a
 * zero", which is a badge that says there is nothing and is still a badge.
 */
export function badgeCount(unread: number): number {
  return Number.isFinite(unread) && unread > 0 ? Math.floor(unread) : 0;
}

/** Set (or, at zero, remove) the dock/taskbar badge. Silent without a shell. */
export async function setBadge(unread: number): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(BADGE_COMMAND, { count: badgeCount(unread) });
}

/**
 * Run `poke` whenever the shell announces a held mailto link. The payload is deliberately
 * ignored — whatever a stale or future shell put in it, the LINK travels only over the claim,
 * where it is parsed by `mailto.ts` under that parser's own contract.
 *
 * A plain registration, `onMenuNavigate`'s shape rather than `onLinkCode`'s: `DesktopGate`
 * registers this once and mounts once.
 */
export async function onMailto(poke: () => void): Promise<void> {
  await listen(MAILTO_EVENT, () => true, () => poke());
}

function calendarFileOfPayload(payload: unknown): string | null {
  const text = (payload as { payload?: { text?: unknown } } | null)?.payload?.text;
  return typeof text === "string" ? text : null;
}

/** Run when the shell has handed this window the contents of an opened calendar file. */
export async function onCalendarFile(run: (text: string) => void): Promise<void> {
  await listen(CALENDAR_FILE_EVENT, calendarFileOfPayload, run);
}

/** Claim the text held for a cold launch, once. */
export async function claimCalendarFile(): Promise<string | null> {
  const shell = internals();
  if (!shell) return null;
  const text = await shell.invoke(CALENDAR_FILE_CLAIM_COMMAND);
  return typeof text === "string" ? text : null;
}

/**
 * Take the mailto link the shell is holding, if any — once. A second claim answers null, which
 * is what makes the warm path (poke → claim) and the cold path (mount → claim) safe to run
 * together: whichever asks first gets the link, the other gets nothing.
 */
export async function claimMailto(): Promise<string | null> {
  const shell = internals();
  if (!shell) return null;
  const raw = await shell.invoke(MAILTO_CLAIM_COMMAND);
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

/**
 * What the OS says about its default mail app, in the shell's three-word vocabulary — and a
 * CLOSED union here, `viewOfMenuPayload`'s rule: a shell one version ahead answering a fourth
 * word must read as "unknown", never as a state this bundle invents a rendering for.
 */
export const DEFAULT_MAIL_STATES = ["default", "not-default", "unknown"] as const;
export type DefaultMailState = (typeof DEFAULT_MAIL_STATES)[number];

/** The shape a request took — which sentence the screen owes the person next. Closed, as above. */
export const DEFAULT_MAIL_HOWS = ["system-dialog", "settings-opened", "set"] as const;
export type DefaultMailHow = (typeof DEFAULT_MAIL_HOWS)[number];

function defaultMailStateOf(payload: unknown): DefaultMailState {
  const raw = (payload as { state?: unknown } | null)?.state;
  return typeof raw === "string" && (DEFAULT_MAIL_STATES as readonly string[]).includes(raw)
    ? (raw as DefaultMailState)
    : "unknown";
}

/**
 * Is ohmail this computer's mail app for mailto links? "unknown" covers every way of not
 * knowing — no shell, a command this shell does not have, a platform tool that would not
 * answer — because a surface that guessed either way would be lying to exactly the person
 * about to act on it.
 */
export async function defaultMailStatus(): Promise<DefaultMailState> {
  const shell = internals();
  if (!shell) return "unknown";
  try {
    return defaultMailStateOf(await shell.invoke(DEFAULT_MAIL_STATUS_COMMAND));
  } catch {
    return "unknown";
  }
}

/**
 * Ask the platform to make ohmail the default mail app, the way the platform allows — the
 * shell decides which that is (macOS's own consent dialog, the Windows Settings page,
 * `xdg-settings` on Linux) and answers with which it did (`how`) plus a fresh read.
 *
 * REJECTS with the shell's sentence when the platform refused; the caller shows it beside the
 * control, `DoorResult.problem`'s rule.
 */
export async function requestDefaultMail(): Promise<{
  how: DefaultMailHow | null;
  state: DefaultMailState;
}> {
  const shell = internals();
  if (!shell) throw new Error("There is no app shell to ask.");
  const answer = await shell.invoke(DEFAULT_MAIL_REQUEST_COMMAND);
  const rawHow = (answer as { how?: unknown } | null)?.how;
  const how =
    typeof rawHow === "string" && (DEFAULT_MAIL_HOWS as readonly string[]).includes(rawHow)
      ? (rawHow as DefaultMailHow)
      : null;
  return { how, state: defaultMailStateOf(answer) };
}

/**
 * The window's own performance numbers, into the log this app already writes. `engine.log` is the
 * artifact somebody sends when an install is slow, and it already carries the sidecar's memory and
 * the webview's; without this it could not say how the WINDOW behaved. Nothing leaves the machine.
 *
 * The argument is a bag of NUMBERS and the shell does not forward it: `vitals.rs` reads the names
 * it knows and composes the line itself, so this cannot carry a subject or an address out.
 * ANSWERS THE CADENCE THE SHELL WANTS, or `null` where there was none. Never surfaced: a refused
 * report has no business anywhere near somebody's mail.
 */
export async function reportUiVitals(
  report: Record<string, number | null>,
): Promise<number | null> {
  const shell = internals();
  if (!shell) return null;
  try {
    const answer = await shell.invoke(UI_VITALS_COMMAND, { reported: report });
    return typeof answer === "number" ? answer : null;
  } catch {
    return null;
  }
}

/**
 * The colour this document's first frame is composed on, as `#rrggbb`, or null when it is not
 * one opaque colour. Read through a 1x1 canvas because a computed colour keeps its space
 * (`oklch(...)` on the paper face) and the shell takes sRGB bytes only.
 */
export function frameCanvas(doc: Document = document): string | null {
  try {
    const css = doc.defaultView?.getComputedStyle(doc.body).backgroundColor ?? "";
    if (!css) return null;
    const ctx = doc.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if (a !== 255) return null;
    return `#${[r, g, b].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return null;
  }
}

/**
 * SETTINGS → TEXT SIZE AS THE WINDOW'S OWN PAGE ZOOM (`text_scale.rs`): layout, hit targets and
 * geometry scale as one, which a CSS zoom on the page cannot give. The shell keeps the size for
 * the next launch. Answers whether the shell took it; `false` where there is no shell or the
 * command is refused, and the caller stamps the browser form instead.
 */
export async function setNativeTextSize(percent: number): Promise<boolean> {
  const shell = internals();
  if (!shell) return false;
  try {
    await shell.invoke(TEXT_SIZE_COMMAND, { percent });
    return true;
  } catch {
    return false;
  }
}

/**
 * THE WINDOW IS SHOWN WHEN THIS ARRIVES. The shell creates it hidden, paints it `canvas` and
 * shows it, so the frames before the web view's first one are this document's own colour and not
 * the toolkit's (`launch_window.rs`). Fire and forget: the shell shows the window at a bound
 * anyway, and a refused report must never reach the page.
 */
export function reportWindowReady(canvas: string | null = frameCanvas()): void {
  const shell = internals();
  if (!shell) return;
  try {
    void shell.invoke(WINDOW_READY_COMMAND, { canvas }).catch(() => undefined);
  } catch {
    /* the shell shows the window at its bound */
  }
}

/**
 * The most surfaces one call carries: the shell refuses a longer one whole (`SURFACES_MAX` in
 * `rendered_links.rs`), and none of that flush's links would then open.
 */
const RENDERED_LINKS_BATCH_MAX = 1024;

/**
 * THE LINKS THE SURFACES DRAW, TO THE SHELL (`rendered_links.rs`): besides the shell's own, the only
 * addresses its new-window door will open, on the person's click. `main.tsx` arms this as the shared
 * renderers' batched sink (`rendered-links.ts`): one call carries every surface's latest report, in
 * order, and an empty list takes a surface away. Not awaited — the shell applies a batch in order,
 * before a later open — and a refused one is said in the log, because it shows up later as a link
 * that will not open. `asks[i]` are the marked links among `urls[i]`, which the shell asks about.
 * A flush of more surfaces than one call may carry goes as several calls, in order.
 */
export function reportRenderedLinksToShell(
  reports: readonly { surface: string; hrefs: readonly string[]; asks?: readonly string[] }[],
): void {
  const shell = internals();
  if (!shell || reports.length === 0) return;
  for (let at = 0; at < reports.length; at += RENDERED_LINKS_BATCH_MAX) {
    const part = reports.slice(at, at + RENDERED_LINKS_BATCH_MAX);
    const surfaces = part.map((r) => r.surface);
    const urls = part.map((r) => [...r.hrefs]);
    const asks = part.map((r) => [...(r.asks ?? [])]);
    try {
      void shell.invoke(RENDERED_LINKS_COMMAND, { surfaces, urls, asks }).catch((err: unknown) => {
        console.error("ohmail: the shell did not take the links on screen", err);
      });
    } catch (err) {
      console.error("ohmail: the shell did not take the links on screen", err);
    }
  }
}

/** Past the scheme crossfade (280 ms) and a view transition's own frame. */
export const CANVAS_SETTLE_MS = 600;

/**
 * KEEP THE SHELL'S CANVAS IN STEP. The report above carries the first frame's canvas; the theme
 * feed, the scheme and the face can change it later in the same launch, and the NEXT launch opens
 * on whatever the shell kept. So any change to what decides the canvas (the root's stamps, the
 * feed's style element, the system scheme) is reported again once it has settled.
 */
export function watchWindowCanvas(doc: Document = document, settleMs = CANVAS_SETTLE_MS): () => void {
  if (!internals() || typeof MutationObserver === "undefined") return () => undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const later = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      reportWindowReady(frameCanvas(doc));
    }, settleMs);
  };
  const root = new MutationObserver(later);
  root.observe(doc.documentElement, { attributes: true });
  const head = new MutationObserver(later);
  head.observe(doc.head, { childList: true, subtree: true, characterData: true });
  const scheme = doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)");
  scheme?.addEventListener?.("change", later);
  return () => {
    root.disconnect();
    head.disconnect();
    scheme?.removeEventListener?.("change", later);
    if (timer !== null) clearTimeout(timer);
  };
}

export function openSecondaryWindow(target: import("@ohmail/app/frame").SecondaryWindow): Promise<boolean> {
  const shell = internals();
  return shell ? shell.invoke("open_secondary_window", { target }).then(() => true) : Promise.resolve(false);
}

export function focusSecondaryComposer(owner: string, id: string): Promise<boolean> {
  const shell = internals();
  return shell
    ? shell.invoke("open_secondary_window", { target: { kind: "compose", owner, id }, focusOnly: true })
      .then((raised) => raised === true, () => false)
    : Promise.resolve(false);
}

export function closeSecondaryWindow(showMain = false): void {
  void internals()?.invoke("close_secondary_window", { showMain }).catch(() => undefined);
}

export function titleSecondaryWindow(title: string): void {
  document.title = title;
  void internals()?.invoke("title_secondary_window", { title }).catch(() => undefined);
}

export function onEngineChanged(run: () => void): () => void {
  let active = true;
  void listen("shell://engine-changed", () => true, () => { if (active) run(); }).catch(() => undefined);
  return () => { active = false; };
}
