import { say, type CatalogueKey, type Language } from "./catalogue.js";

/**
 * The places of the app a journey can be in. A place has the address that reaches it and the one
 * thing on screen that says "you are here", by role and catalogue key. The route strings live here
 * and nowhere else; `guards.test.ts` holds each against the router's own lists.
 */
export type AriaRole =
  | "heading" | "navigation" | "main" | "region" | "list" | "listitem" | "listbox" | "option" | "button" | "link" | "tab" | "tablist"
  | "textbox" | "combobox" | "group" | "radiogroup" | "status" | "alert" | "dialog" | "menu" | "menuitem" | "menuitemradio" | "article" | "toolbar"
  | "img" | "separator" | "switch" | "checkbox" | "radio" | "form" | "note" | "feed" | "list";

export interface Place {
  id: string;
  /** `#/…` for a place inside the shell, a path for a door. */
  route: string;
  landmark: { role: AriaRole; key: CatalogueKey; args?: (lang: Language) => Record<string, string | number> };
}

const view = (id: string, key: CatalogueKey): Place => ({ id, route: `#/${id}`, landmark: { role: "heading", key } });
/** A Settings pane is told by its entry in the Settings menu being the current one. */
const pane = (id: string, key: CatalogueKey): Place => ({
  id: `settings-${id}`, route: `#/settings/${id}`, landmark: { role: "button", key },
});

export const PLACES = {
  ohbox: view("ohbox", "ohbox.title"),
  action: view("action", "action.title"),
  reads: view("reads", "news.title"),
  receipts: view("receipts", "receipts.title"),
  screener: view("screener", "screener.title"),
  /** The later piles: Later's own list first, headed by its own name; the rail moves on to Parked and Resurface. */
  triage: { id: "triage", route: "#/later", landmark: { role: "heading", key: "later.title" } },
  history: view("history", "history.title"),
  search: view("search", "search.title"),
  /** Write's place: its letter is the reading column's sheet, named as the kit's Write names it (`write.letter`). */
  compose: { id: "compose", route: "#/compose", landmark: { role: "region", key: "write.letter" } },
  drafts: view("drafts", "drafts.title"),
  trash: view("trash", "trash.title"),
  settings: view("settings", "settings.title"),
  calendar: { id: "calendar", route: "#/cal/week", landmark: { role: "region", key: "calendar.landmark" } },

  "settings-general": pane("general", "settings.general"),
  "settings-notifications": pane("notifications", "settings.notifications"),
  "settings-mailboxes": pane("mailboxes", "settings.mailboxes"),
  "settings-screener": pane("screener", "settings.screener"),
  "settings-needs-action": pane("needs-action", "settings.needsAction"),
  "settings-ai": pane("ai", "settings.ai"),
  "settings-away": pane("away", "settings.away"),
  "settings-billing": pane("billing", "settings.billing"),
  "settings-storage": pane("storage", "settings.storage"),
  "settings-invites": pane("invites", "settings.invites"),
  "settings-tags": pane("tags", "settings.tags"),
  "settings-rules": pane("rules", "settings.rules"),
  "settings-folders": pane("folders", "settings.folders.nav"),
  "settings-signatures": pane("signatures", "settings.signatures.nav"),
  "settings-about": pane("about", "settings.about"),
  "settings-help": pane("help", "settings.help"),
  "settings-security": pane("security", "settings.security"),
  "settings-account": pane("account", "settings.account"),
  "settings-desktop": pane("desktop", "desktopDoor.paneLabel"),
  "settings-devices": pane("devices", "settings.devices"),

  /** The open message: reached by opening a conversation, never by an address of its own. */
  reader: { id: "reader", route: "#/ohbox", landmark: { role: "region", key: "reader.pane" } },

  /** The doors. */
  // The catalogue guard checks this key. The bench finds the sentence by the credential fields inside it.
  gate: { id: "gate", route: "/login", landmark: { role: "heading", key: "login.iAm" } },
  "first-run": {
    id: "first-run",
    route: "/",
    landmark: {
      role: "img",
      key: "join.progressAccount",
      args: (lang: Language) => ({ stage: 1, name: say("join.rail_account", {}, lang), part: 4 }),
    },
  },
  "sign-out": { id: "sign-out", route: "#/settings/account", landmark: { role: "button", key: "account.signOut" } },
  erase: { id: "erase", route: "/account/delete", landmark: { role: "button", key: "deleteAccount.begin" } },
} as const satisfies Record<string, Place>;

export type PlaceId = keyof typeof PLACES;

/** The Settings panes, by the id the router gives them. */
export const PANE_PLACES = Object.keys(PLACES).filter((id) => id.startsWith("settings-")) as PlaceId[];
export const paneIdOf = (place: PlaceId): string => PLACES[place].route.replace("#/settings/", "");
