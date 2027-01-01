import { isMailWidgetAction } from "./mail-widget-record";

/** Native verifies the account before the phone reads a widget's destination. */
const EVENT = /^[A-Za-z0-9._:-]{1,128}$/;
const TAG = /^[0-9a-f]{64}$/;
const WIDGET_DATE = /^(?:d[0-9]{4}-[0-9]{2}-[0-9]{2}|m[0-9]{4}-[0-9]{2}-01|invitations)$/;

/** Older widget links and reminder notifications use a publication identifier. */
export const isWidgetGeneration = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export function calendarWidgetSelection(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [selector, action, id, start, extra] = value.split("/");
  if (typeof selector !== "string") return false;
  if (isWidgetGeneration(selector)) {
    return id === undefined && (action === undefined || WIDGET_DATE.test(action) || /^[ej](?:[0-9]|[12][0-9]|3[0-5])$/.test(action));
  }
  if (!TAG.test(selector) || action === undefined) return false;
  if (WIDGET_DATE.test(action)) return id === undefined;
  return id !== undefined && (action === "r" ? TAG.test(id) : (action === "e" || action === "j") && EVENT.test(id)) &&
    start !== undefined &&
    /^(?:0|[1-9][0-9]{0,15})$/.test(start) && Number(start) <= 8_640_000_000_000_000 && extra === undefined;
}

export function mailWidgetSelection(selector: unknown, action: unknown): boolean {
  if (typeof selector !== "string" || typeof action !== "string") return false;
  // A notice tap opens the letter the handle stands for: only a generation carries it, never a tag.
  if (isWidgetGeneration(selector)) return action === "notice" || isMailWidgetAction(action);
  if (!TAG.test(selector)) return false;
  if (action.startsWith("a:") || action.startsWith("r:")) return EVENT.test(action.slice(2));
  return isMailWidgetAction(action) && !/^[ra][0-4]$/.test(action);
}

export function widgetGeneration(url: string | null, scheme: string): string | null {
  const prefix = scheme + "://calendar-widget/";
  if (url === null || !url.startsWith(prefix)) return null;
  const generation = url.slice(prefix.length);
  return calendarWidgetSelection(generation) ? generation : null;
}

/** A reminder with no visible event still belongs to its day. */
export interface WidgetTarget { readonly event: string | null; readonly startMs: number }
export function readWidgetTarget(raw: unknown): WidgetTarget | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw) ||
      Reflect.ownKeys(raw).length !== 2 || !Object.prototype.hasOwnProperty.call(raw, "event") ||
      !Object.prototype.hasOwnProperty.call(raw, "startMs")) return null;
  const { event, startMs } = raw as Partial<WidgetTarget>;
  return (event === null || (typeof event === "string" && EVENT.test(event))) && typeof startMs === "number" &&
    Number.isSafeInteger(startMs) && startMs >= 0 ? { event, startMs } : null;
}

export interface MailWidgetLink { readonly generation: string; readonly action: string }
type WidgetListener<T> = (value: T) => unknown;

class WidgetArrival<T> {
  private pending: T | null = null;
  private received = false;
  private listeners = new Set<WidgetListener<T>>();

  readonly flush = () => {
    const value = this.pending;
    if (value === null) return;
    for (const listener of this.listeners) {
      if (listener(value) === false) continue;
      if (this.pending === value) this.pending = null;
      break;
    }
  };

  readonly hasPending = () => this.pending !== null;

  readonly hasReceived = () => this.received;

  // The mark says a destination arrived outside the router's startup: only a tap or a recovery sets
  // it, and a startup link finding the mark is the older one this guard drops.
  receive(value: T, fromStart = false) {
    if (!fromStart) this.received = true;
    this.pending = value;
    this.flush();
  }

  readonly watch = (listener: WidgetListener<T>) => {
    this.listeners.add(listener);
    this.flush();
    return () => { this.listeners.delete(listener); };
  };
}

const mailArrivals = new WidgetArrival<MailWidgetLink>();
const calendarArrivals = new WidgetArrival<string>();
export const watchMailWidgetLinks = mailArrivals.watch;
export const watchWidgetLinks = calendarArrivals.watch;
export const hasMailWidgetLink = mailArrivals.hasPending;
export const hasCalendarWidgetLink = calendarArrivals.hasPending;
export function flushWidgetLinks(): void {
  mailArrivals.flush();
  calendarArrivals.flush();
}

let lastWidgetPath: string | null = null;

export function captureInitialWidgetLink(path: string): boolean {
  return path === lastWidgetPath || captureWidgetLink(path);
}

export function captureWidgetLink(path: string, routerInitial = false): boolean {
  if (typeof path !== "string") return false;
  const mail = /^(?:ohmail|ohmail-preview):\/\/mail-widget\/(.*)$/.exec(path);
  if (mail) {
    const [generation, action, extra] = mail[1]!.split("/");
    if (extra === undefined && generation !== undefined && action !== undefined && mailWidgetSelection(generation, action)) {
      // A delayed startup URL older than a destination this queue already took must not reopen it,
      // and must not replace the accepted destination the next restore compares against.
      if (!routerInitial || !mailArrivals.hasReceived()) {
        lastWidgetPath = path;
        mailArrivals.receive({ generation, action }, routerInitial);
      }
      return true;
    }
    return true;
  }
  const scheme = ["ohcal", "ohcal-preview"].find((name) => path.startsWith(name + "://calendar-widget/"));
  if (!scheme) return false;
  const generation = widgetGeneration(path, scheme);
  if (generation !== null) {
    if (!routerInitial || !calendarArrivals.hasReceived()) {
      lastWidgetPath = path;
      calendarArrivals.receive(generation, routerInitial);
    }
  }
  return true;
}

export function calendarWidgetPlace(action: string): string | null {
  if (action === "invitations") return "#/cal/week?panel=invitations";
  const place = /^([dm])(\d{4}-\d{2}-\d{2})$/.exec(action);
  if (!place) return null;
  return `#/cal/${place[1] === "m" ? "month" : "day"}/${place[2]}`;
}
