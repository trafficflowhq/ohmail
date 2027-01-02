import type { CatalogueKey } from "./catalogue.js";
import { PLACES, type AriaRole, type PlaceId } from "./places.js";

/**
 * The controls a journey names. Each is found by its ROLE and its NAME, and the name is the
 * catalogue's text for `key` in the run's language, matched whole.
 *
 * `nameFrom` says where the name comes from when it is not the key alone:
 *  - "key" (the default): the catalogue's text, arguments filled;
 *  - "visible": a name the world gives (a conversation's sender and subject, a tag's own name);
 *  - "none": a landmark that has no name (the page's one `main`).
 */
export interface Control {
  id: string;
  role: AriaRole;
  key: CatalogueKey | null;
  /** The control this one is inside; a place means "inside that place's content". */
  within?: PlaceId | string;
  nameFrom?: "key" | "visible" | "none";
  /** Password inputs have a label but no implicit ARIA role. */
  byLabel?: true;
  wordmark?: "ohcal" | "ohmail";
  nameSuffix?: CatalogueKey;
  /** Another whole name the app uses for the same act. */
  alternateKey?: CatalogueKey;
  /** The composite name of a search result starts with its sender and includes its subject. */
  searchResult?: true;
  /** The app may follow the name with a count ("Ohbox 3"). */
  counted?: true;
  /** The app nests a second control of the same role and name inside this one; the outer one is meant. */
  outer?: true;
  /** A disclosure can be identified by its expanded state even when its name is shared. */
  disclosure?: true;
  /** The app draws this control twice in one place, for the same act; either one is it. */
  either?: true;
}

const c = (id: string, role: AriaRole, key: CatalogueKey | null, more: Partial<Control> = {}): [string, Control] =>
  [id, { id, role, key, ...more }];

const entries: Array<[string, Control]> = [
  // The frame.
  c("content", "main", null, { nameFrom: "none" }),
  // The rail is the frame's own, drawn from the places' registrations: its landmark is the frame's word.
  c("rail", "navigation", "frame.landmark.places"),
  c("open-unsent", "button", "sendingLine.open"),
  c("rail-compose", "button", "frame.dock.write", { within: "rail" }),
  c("rail-ohbox", "button", "ohbox.title", { within: "rail", counted: true }),
  c("rail-action", "button", "action.title", { within: "rail", counted: true }),
  c("rail-reads", "button", "news.title", { within: "rail", counted: true }),
  c("rail-receipts", "button", "receipts.title", { within: "rail", counted: true }),
  c("rail-screener", "button", "screener.title", { within: "rail", counted: true }),
  c("rail-reply-later", "button", "later.title", { within: "rail", counted: true }),
  c("rail-set-aside", "button", "parked.title", { within: "rail", counted: true }),
  c("rail-resurface", "button", "resurface.title", { within: "rail", counted: true }),
  c("rail-history", "button", "history.title", { within: "rail" }),
  c("rail-search", "button", "search.title", { within: "rail" }),
  c("rail-drafts", "button", "drafts.title", { within: "rail", counted: true }),
  c("rail-trash", "button", "trash.title", { within: "rail", counted: true }),
  c("rail-settings", "button", "settings.title", { within: "rail" }),
  c("demo-dismiss", "button", "ribbon.dismiss"),

  // Lists and their rows.
  c("list-new", "list", "ohbox.newForYou", { within: "content" }),
  c("list-earlier", "list", "ohbox.previouslySeen", { within: "content" }),
  c("list-reads", "list", "news.list.label", { within: "content" }),
  c("list-receipts", "list", "receipts.list.label", { within: "content" }),
  c("list-screener", "list", "screener.title", { within: "content" }),
  c("list-history", "list", "history.title", { within: "content" }),
  c("list-drafts", "list", "drafts.title", { within: "content" }),
  c("list-scheduled", "list", "drafts.scheduledTitle", { within: "content" }),
  c("trash-region", "region", "frame.landmark.list", { within: "content" }),
  c("list-trash", "list", "trash.title", { within: "trash-region" }),
  c("trash-letter", "button", null, { within: "list-trash", nameFrom: "visible" }),
  c("conversation", "button", null, { within: "content", nameFrom: "visible" }),
  c("agenda-letter", "button", null, { within: "content", nameFrom: "visible", searchResult: true }),
  // Named with how many it turns once the mailbox may be counted, and by its verb until then.
  c("mark-all-read", "button", "markAll.aria", { within: "content", alternateKey: "markAll.label" }),

  // The open message.
  c("reader", "region", "reader.pane"),
  c("reader-subject", "heading", null, { within: "reader", nameFrom: "visible" }),
  c("thread-message", "button", "message.markFromRead", { within: "reader" }),
  c("letter-link", "link", null, { within: "reader", nameFrom: "visible" }),
  c("letter-picture", "img", null, { within: "reader", nameFrom: "visible" }),
  c("letter", "article", null, { within: "reader", nameFrom: "none" }),
  c("reply", "button", "reader.verb.reply", { within: "reader", alternateKey: "reader.verb.replyToLatest" }),
  c("forward", "button", "message.menuForward", { within: "reader" }),
  c("reader-pane", "region", "reader.pane"),
  c("mark-read", "button", "reader.verb.markRead", { within: "reader-pane" }),
  c("mark-read-item", "menuitem", "reader.verb.markRead", { within: "reader-more" }),
  c("mark-unread", "button", "reader.verb.markUnread", { within: "reader-pane" }),
  c("more", "button", "reader.verb.more", { within: "reader" }),
  c("reader-move", "button", "reader.verb.move", { within: "reader" }),
  c("move-letter", "menuitem", "reader.verb.move", { within: "reader-more" }),
  c("move-receipts", "menuitem", "place.receipts"),
  c("confirm-trash", "button", "reader.verb.move", { within: "trash-question" }),
  c("trash-question", "dialog", "reader.trashAsk"),
  c("reader-more", "menu", "reader.verb.more"),
  c("delete-letter", "menuitem", "reader.verb.delete", { within: "reader-more" }),
  c("undo", "button", "screener.toastUndo"),
  c("park", "button", "reader.verb.aside", { within: "reader" }),
  c("reader-later-group", "button", "reader.verb.laterGroup", { within: "reader" }),
  c("reader-later-menu", "menu", "reader.verb.later"),
  c("park-item", "menuitemradio", "reader.verb.aside", { within: "reader-later-menu" }),
  c("later", "button", "reader.verb.later", { within: "reader" }),
  c("images-blocked", "button", "mailBody.imagesCaption", { within: "content" }),
  c("show-original", "button", "mailBody.design", { within: "content" }),
  c("show-as-text", "button", "mailBody.plain", { within: "content" }),
  c("reply-send", "button", "reply.send", { within: "reader" }),
  c("reply-body", "textbox", "write.reply.text", { within: "reader" }),
  c("reply-people", "button", "write.reply.change", { within: "reader" }),
  c("reply-to", "combobox", "write.to", { within: "reader" }),

  // Compose.
  c("open-window", "menuitem", "frame.windows.open"),
  c("compose-actions", "toolbar", "write.verbs"),
  c("compose-more", "button", "frame.dock.more", { within: "compose-actions" }),
  c("compose-letter", "region", "write.letter"),
  // Write's letter: its people and its subject as the kit's Write names them (`write.to`, `write.subject`).
  c("compose-to", "combobox", "write.to", { within: "content" }),
  c("compose-subject", "textbox", "write.subject", { within: "content" }),
  // Write's letter names its text as the kit's Write draws it (`write.text`).
  c("compose-body", "textbox", "write.text", { within: "content" }),
  c("compose-attachment", "button", "attachments.preview", { within: "content" }),
  c("compose-send", "button", "write.send", { within: "content" }),
  c("compose-undo-send", "button", "write.undo.word", { within: "reader" }),
  c("compose-outgoing", "group", "write.out.text", { within: "reader" }),
  c("compose-later", "button", "write.later.verb", { within: "content" }),
  c("compose-later-menu", "dialog", "write.later.title"),
  c("reload-update", "button", "update.lineReloadAction"),
  c("compose-cancel", "button", "write.discard", { within: "compose-letter" }),
  c("compose-bold", "button", "write.marks.bold", { within: "content" }),

  // Search.
  c("search-box", "textbox", "search.aria", { within: "content" }),
  c("search-results", "list", "search.aria", { within: "content" }),
  c("search-result", "listitem", null, { within: "search-results", nameFrom: "none" }),
  c("search-hit", "button", null, { within: "search-result", nameFrom: "visible", searchResult: true }),

  // The Screener.
  c("screener-sections", "group", "screener.segAria", { within: "content" }),
  c("screener-waiting", "button", "screener.segWaiting", { within: "screener-sections", counted: true }),
  c("screener-screened", "button", "screener.segScreened", { within: "screener-sections", counted: true }),
  c("screener-spam", "button", "screener.segSpam", { within: "screener-sections", counted: true }),
  c("screener-junk", "button", "screener.segJunk", { within: "screener-sections" }),
  c("screener-destinations", "menu", "screener.rowMoreAria", { within: "content" }),

  // The later piles: each its own list, headed by its own name.
  c("pile-later", "heading", "later.title", { within: "content" }),
  c("pile-parked", "heading", "parked.title", { within: "content" }),
  c("pile-resurface", "heading", "resurface.title", { within: "content" }),

  // Mail and Calendar.
  c("products", "group", "frame.products.label"),
  c("calendar-shelf", "button", "calendar.calendars", { disclosure: true }),
  c("calendar-visibility", "switch", null, { nameFrom: "visible" }),
  c("add-letter-to-calendar", "menuitem", "reader.actions.addToCalendar", { within: "reader-more" }),
  c("calendar-new-event", "button", "calendar.create.title"),
  c("calendar-new-form", "dialog", "calendar.create.title"),
  c("calendar-event-title", "textbox", "calendar.create.title", { within: "calendar-new-form" }),
  c("calendar-close-event", "button", "calendar.closeEvent", { within: "calendar-new-form" }),
  c("calendar-invite-from-letter", "button", "calmail.inviteGuest", { within: "calendar-new-form" }),
  c("switch-calendar", "button", "frame.products.cal", { within: "products", wordmark: "ohcal" }),
  c("switch-mail", "button", "frame.products.mail", { within: "products", wordmark: "ohmail" }),

  c("calendar-month", "button", "calendar.view.month"),
  c("calendar-day-hours", "region", "day.hours"),
  c("calendar-new", "button", "calendar.create.title"),
  c("calendar-draft", "dialog", "calendar.create.title"),
  c("calendar-draft-title", "textbox", "calendar.create.title", { within: "calendar-draft" }),
  c("calendar-draft-start-date", "button", "calendar.create.date", { within: "calendar-draft" }),
  c("calendar-draft-start-time", "textbox", "calendar.create.from", { within: "calendar-draft" }),
  c("calendar-draft-end-date", "button", "calendar.create.endDate", { within: "calendar-draft" }),
  c("calendar-draft-end-time", "textbox", "calendar.create.to", { within: "calendar-draft" }),
  c("calendar-add", "button", "calendar.create.add", { within: "calendar-draft" }),
  c("calendar-discard", "button", "calendar.edit.cancel", { within: "calendar-draft" }),

  // Settings.
  c("settings-menu", "navigation", "settings.navAria", { within: "content" }),
  c("settings-pane", "region", "settings.title", { within: "content" }),
  c("language", "radiogroup", "settings.languageAria", { within: "settings-pane" }),
  c("theme", "group", "settings.themeAria", { within: "settings-pane", outer: true }),
  c("theme-dark", "button", "settings.themeDark", { within: "theme" }),
  c("theme-light", "button", "settings.themeLight", { within: "theme" }),
  c("theme-auto", "button", "settings.themeAuto", { within: "theme" }),
  c("language-en", "radio", "settings.languageName.en", { within: "language" }),
  c("language-de", "radio", "settings.languageName.de", { within: "language" }),
  c("notify-master", "switch", "settings.notifyMaster", { within: "settings-pane" }),
  c("notify-news", "switch", "settings.channel.reads.label", { within: "settings-pane" }),
  c("mailbox-connect", "button", "mailboxes.connect", { within: "settings-pane" }),
  c("mailbox-sync", "button", "mailboxes.syncNow", { within: "settings-pane" }),
  c("action-switch", "switch", "settingsScreener.needsAction.switch", { within: "settings-pane" }),
  c("posture", "switch", "settings.screening.postureTitle", { within: "settings-pane" }),
  c("ai-switch", "switch", "settings.aiLabel", { within: "settings-pane" }),
  c("away-switch", "switch", "away.title", { within: "settings-pane" }),
  c("away-message", "textbox", "away.bodyLabel", { within: "settings-pane" }),
  c("away-save", "button", "away.save", { within: "settings-pane", either: true }),
  c("invite-for", "textbox", "invites.mintFor", { within: "settings-pane" }),
  c("invite-make", "button", "invites.mintAction", { within: "settings-pane" }),
  c("rule-revoke", "button", "rules.revoke", { within: "settings-pane" }),
  c("tag-new", "textbox", "settings.tagNew", { within: "settings-pane" }),
  c("tag-add", "button", "settings.tagAdd", { within: "settings-pane" }),
  c("rail-tags", "button", "tags.title", { within: "rail" }),
  c("rail-tag", "button", null, { within: "rail", nameFrom: "visible", counted: true }),
  c("folders-switch", "switch", "settings.folders.useTitle", { within: "settings-pane" }),
  c("signature-editor", "textbox", null, { within: "settings-pane", nameFrom: "visible" }),
  c("signature-save", "button", "settings.signatures.save", { within: "settings-pane" }),
  c("leave-keep", "button", "settings.signatures.leaveKeep"),
  c("about-build", "group", "about.buildLabel", { within: "settings-pane" }),
  c("recovery-codes", "button", "security.codesGenerate", { within: "settings-pane" }),
  c("change-password", "button", "passwordChange.submit", { within: "settings-pane" }),
  c("device-for", "textbox", "devices.addFor", { within: "settings-pane" }),
  c("device-add", "button", "devices.addAction", { within: "settings-pane" }),
  c("sign-out", "button", "account.signOut", { within: "settings-pane" }),
  c("erase-open", "button", "account.begin", { within: "settings-pane" }),
  c("erase-begin", "button", "deleteAccount.begin"),
  c("erase-confirm", "textbox", "deleteAccount.typeLabel"),

  // The doors.
  c("login-email", "textbox", "login.emailLabel"),
  c("login-password", "textbox", "login.passwordLabel", { byLabel: true }),
  c("login-continue", "button", "login.continue"),
];

/** A Settings pane's entry in the Settings menu: the pane place's own landmark. */
for (const [id, place] of Object.entries(PLACES)) {
  if (id.startsWith("settings-")) entries.push(c(`menu-${id}`, place.landmark.role, place.landmark.key, { within: "settings-menu" }));
}

export const CONTROLS: Readonly<Record<string, Control>> = Object.freeze(Object.fromEntries(entries));
export type ControlId = string;

export function control(id: ControlId): Control {
  const found = CONTROLS[id];
  if (!found) throw new Error(`the vocabulary has no control ${JSON.stringify(id)}`);
  return found;
}

/** A conversation's row is named by who it is from and what it is about. */
export const conversationName = (from: string, subject: string): string => `${from}: ${subject}`;
