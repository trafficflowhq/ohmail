/**
 * THE UPLOADS NATIVE CARRIES FOR THE PAGE. A letter to the Cloud with more than 3 MB of files mints a ticket per file
 * (`POST /attachments/staging`) and puts the bytes at the signed URL the ticket names. The page names no host and
 * holds no grant, so the ticket stays here: the page is handed its id and a path of this door, and its PUT there is
 * carried to the ticket's own URL, with the ticket's own method and headers and nothing of the session's.
 *
 * One of these stands per session. A ticket goes with it, once its file is up, or as the oldest past the bound.
 */
import { phoneUploadAdmits } from "../net/upload-admits";
import type { Requests } from "./bridge-kinds";

type HttpAnswer = Requests["http"]["answer"];

/** The path the page puts a file's bytes to; the ticket's id is the segment after it. */
export const STAGED_UPLOAD_PATH = "/cloud/staged-upload/";
/** How long one file's upload may take: a whole file over the person's line. The page waits a little longer. */
export const STAGED_UPLOAD_MS = 5 * 60_000;
/** Tickets kept at once. A dropped one is minted again by the letter's next try, under the same key. */
export const STAGED_TICKETS_KEPT = 64;

const TICKET_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const METHODS = new Set(["PUT", "POST"]);

/** A plain request to a named address: no credential, no cookie, and a redirect is refused. */
export type PlainFetch = (url: string, init: RequestInit) => Promise<Response>;

interface Ticket {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
}

const answer = (status: number, headers: [string, string][], text: string | null): HttpAnswer => ({
  status,
  headers: text === null ? headers : [["content-type", "application/json"], ...headers],
  body: text === null ? null : { as: "text", text },
});
const unstaged = (code: string, retryAfter: number): HttpAnswer =>
  answer(503, [["retry-after", String(retryAfter)]], JSON.stringify({ error: { code } }));

/** The ticket in a mint's answer, or null for one this phone may not use as it stands. */
function ticketOf(text: string): (Ticket & { readonly id: string }) | null {
  let grant: Record<string, unknown> | null;
  try {
    grant = JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  const { id, uploadUrl: url, uploadMethod, uploadHeaders } = grant ?? {};
  const method = uploadMethod ?? "PUT";
  const headers = Object.entries(uploadHeaders ?? {});
  if (typeof id !== "string" || !TICKET_ID.test(id) || typeof url !== "string" || !phoneUploadAdmits(url)) return null;
  if (typeof method !== "string" || !METHODS.has(method) || headers.some(([, value]) => typeof value !== "string")) return null;
  return { id, url, method, headers: Object.fromEntries(headers) as Record<string, string> };
}

/** The ticket a request of the page puts bytes to, or null for any other request. */
export function stagedTicketOf(method: string, path: string): string | null {
  if (method !== "PUT" || !path.startsWith(STAGED_UPLOAD_PATH)) return null;
  const id = path.slice(STAGED_UPLOAD_PATH.length);
  return TICKET_ID.test(id) ? id : null;
}

export class StagedUploads {
  private readonly tickets = new Map<string, Ticket>();

  constructor(private readonly fetch: PlainFetch) {}

  /**
   * What the page reads of a mint that succeeded: the id and this door's path. A ticket that cannot be used here goes
   * out without a path, and the page says that the upload could not be prepared.
   */
  keep(minted: string): string {
    const ticket = ticketOf(minted);
    if (ticket === null) return "{}";
    const { id, ...kept } = ticket;
    this.tickets.delete(id);
    this.tickets.set(id, kept);
    if (this.tickets.size > STAGED_TICKETS_KEPT) this.tickets.delete(this.tickets.keys().next().value!);
    return JSON.stringify({ id, uploadUrl: `${STAGED_UPLOAD_PATH}${id}`, uploadMethod: "PUT", uploadHeaders: {} });
  }

  /** The file's bytes to its ticket. Ends with `signal`, or when the time is up; what comes back is a status alone. */
  async put(id: string, body: BodyInit | undefined, signal: AbortSignal): Promise<HttpAnswer> {
    const ticket = this.tickets.get(id);
    // This app started anew since the mint, or the ticket was the oldest of too many: the next try mints it again.
    if (ticket === undefined) return unstaged("staging_ticket_unknown", 1);
    const upload = new AbortController();
    const end = () => upload.abort();
    const timer = setTimeout(end, STAGED_UPLOAD_MS);
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
    try {
      const res = await this.fetch(ticket.url, {
        method: ticket.method, headers: ticket.headers, body, signal: upload.signal, credentials: "omit", redirect: "error",
      });
      void res.body?.cancel().catch(() => undefined);
      if (res.ok) this.tickets.delete(id);
      const after = res.headers.get("retry-after");
      return answer(res.ok ? 200 : res.status, after === null ? [] : [["retry-after", after]], null);
    } catch {
      return unstaged("staging_unreachable", 5);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
    }
  }
}
