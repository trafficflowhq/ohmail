import type { Page, TrackerEventDTO } from "@ohmail/wire";
import { and, desc, eq, lt, or } from "drizzle-orm";
import { accountSettings, folderState, messages, messageBodies, recordChange, trackerEvents, type Tx } from "@trafficflow/db";
import { hostOf, isBeaconUrl, isTrackingImageUrl } from "@trafficflow/core/mail";
import { isHeldFolder } from "@trafficflow/core/destinations";
import { imageDimensions } from "@trafficflow/core/image-dimensions";
import { bridgeTx, withAccountTx, type ServiceContext } from "./context.js";
import { ServiceError } from "./errors.js";
import { isUuid, requireUuid } from "./ids.js";
import { clampLimit, decodeKeysetCursor, encodeListCursor } from "./pagination.js";
import { assertPublicHttpUrl, type HostResolver } from "./ssrf-guard.js";
import { pinnedHttpRequest } from "./pinned-fetch.js";

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);

/**
 * The INJECTED server-side fetch port (mirrors ClassifierPort). It takes the url and a `pin` —
 * the validated address(es) the socket must connect to — and NOTHING ELSE: no request object, no
 * headers bag, so the reader's IP / cookies / referer STRUCTURALLY cannot be forwarded to the
 * sender. Tests pass a mock; production passes `nodeRemoteFetch`. `pin` is not client data — it
 * is `assertPublicHttpUrl`'s output, so the port connects to a PRE-VALIDATED address instead of
 * re-resolving the hostname (the DNS-rebinding hole: validate, re-resolve inside `fetch`, land on
 * `169.254.169.254`). SNI and `Host` still carry the hostname; only the packets' destination is
 * pinned. See `pinned-fetch.ts`.
 */
export interface RemoteFetch {
  fetch(url: string, pin: readonly string[], opts?: {
    /**
     * An upper bound on THIS fetch, so a caller following a redirect chain can hand down the
     * time the chain has left. Not caller data — it is the proxy's own budget — so it does not
     * weaken the "no headers bag" guarantee above.
     */
    timeoutMs?: number;
  }): Promise<{
    status: number; contentType: string | null; body: Uint8Array;
    /**
     * The raw `Location` header when `status` is a 3xx, so the caller can validate the hop
     * and follow it. Optional because the port used to drop it: a 3xx was a dead end, and a
     * header nobody could act on was not worth returning.
     */
    location?: string | null;
  }>;
}

/**
 * How many redirects one proxied image may take before we stop.
 *
 * Three covers every shape measured in real mail — `http`→`https`, apex→`www`, brand→CDN,
 * and the two of those that chain — while keeping a redirect loop from becoming an amplifier
 * aimed at us by anyone who can put an `<img>` in an email.
 */
const MAX_REDIRECT_HOPS = 3;

/**
 * The wall-clock budget for a whole redirect chain, checked before each hop after the first.
 * Deliberately close to one hop's own timeout (`REMOTE_TIMEOUT_MS`, 8 s): a chain that has
 * already spent that long is not a picture arriving slowly, it is a chain being used to hold
 * our socket open.
 */
const REDIRECT_CHAIN_BUDGET_MS = 10_000;

/**
 * 424, NOT 5xx, WHEN SOMEBODY ELSE'S SERVER FAILS. Platforms alert on a route's 5xx rate and this
 * route is a catch-all (`/[[...path]]`), so every refused image counted against the whole API —
 * measured over one week, three quarters of the API's 5xx were this route relaying other people's
 * failures. A 5xx claims OUR server failed; here it validated, fetched, and found the answer
 * unusable. 424 Failed Dependency says the true thing: not 404 (message and url are real), not
 * 400 (the request was well-formed), and browsers treat any non-2xx `<img>` alike. Deliberately
 * NOT a 200 placeholder pixel: a soft-fail makes a failed fetch indistinguishable from a refused
 * beacon, in the one feature whose subject is telling the reader which is which.
 */
const UPSTREAM_STATUS = 424;

/**
 * Settle `p`, or reject with an upstream refusal once `ms` has passed.
 *
 * Used to put the SSRF gate's DNS lookup under the same clock as the fetch. It does not CANCEL
 * the underlying work — the gate takes no signal — but it releases the request, which is what
 * the deadline is for: the caller stops waiting and the invocation ends.
 */
async function withDeadline<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ServiceError("upstream_failed", UPSTREAM_STATUS, why, undefined, false)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Is this the network failing, or is it us?
 *
 * Transport failures carry a `code` (`ECONNRESET`, `ENOTFOUND`, `ECONNREFUSED`, `EAI_AGAIN`,
 * TLS `CERT_*`, the HTTP parser's `HPE_*` for an answer that is no HTTP, …) or arrive as the
 * `AbortError` a timeout raises. A `TypeError` from our own code has neither, and must NOT be
 * dressed up as somebody else's outage — that is precisely how a real fault becomes invisible to
 * 5xx alerting.
 */
export function isTransportFailure(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: unknown; name?: unknown };
  if (e.name === "AbortError" || e.name === "TimeoutError") return true;
  if (typeof e.code !== "string") return false;
  // AN ALLOW-LIST, not "has a code". Node gives PROGRAMMING faults string codes too —
  // `ERR_INVALID_ARG_TYPE`, `ERR_OUT_OF_RANGE`, `ERR_ASSERTION` — so "any string code" would
  // put a bug of ours back into the upstream class and hide it from 5xx alerting, which is the
  // whole failure this predicate exists to prevent. A code nobody has classified is OURS until
  // someone says otherwise: absent by default rather than present by default, exactly as the
  // content-type allow-list on the route is.
  // `HPE_` is the parser reading the far side's bytes, `UNABLE_TO_`, `ERROR_IN_` and `CRL_` the check of the
  // certificate it presents: a sender chooses both, and neither is a fault of ours. Every code and family the
  // calendar's request port reads as a failed request is one here too (`test/transport-failure-parity.test.ts`); neither
  // reads `OUT_OF_MEM` (this server's memory) or `ERR_OSSL_` (a cryptography call on our own inputs) so.
  return TRANSPORT_ERROR_CODES.has(e.code) || /^(CERT_|CRL_|ERR_TLS_|ERR_SSL_|HPE_|UNABLE_TO_|ERROR_IN_)/.test(e.code);
}

/** Socket- and DNS-level failures. TLS is matched by prefix above rather than enumerated. */
const TRANSPORT_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT",
  "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "EPIPE", "EADDRNOTAVAIL", "EHOSTDOWN",
  // A handshake that is no TLS at all: a plain server on an https address.
  "EPROTO",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ERR_SOCKET_CONNECTION_TIMEOUT",
  // A socket closed before a write reached it, and a stream closed before its end: the far side going away.
  "ERR_SOCKET_CLOSED", "ERR_STREAM_PREMATURE_CLOSE",
  "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "INVALID_CA", "INVALID_PURPOSE", "PATH_LENGTH_EXCEEDED", "HOSTNAME_MISMATCH",
  // A fault of the certificate that the platform's table does not name (a weak signature, a name its issuer excludes,
  // a critical extension nobody knows): the sender chose that chain too.
  "UNSPECIFIED",
]);

export interface PrivacyServiceDeps {
  remote: RemoteFetch;
  /**
   * The SSRF gate's DNS port. **Required — there is no default**, because a
   * defaulted `node:dns` in a DNS-blocked sandbox would make every test take the
   * refuse branch and ship the permit branch unexecuted. See {@link HostResolver}.
   */
  resolver: HostResolver;
  /**
   * The whole-chain redirect deadline, overridable for the reason `makeNodeRemoteFetch` takes
   * its own limits as parameters: **a limit nobody has seen trip is not evidence that it
   * trips**, and a test that had to wait out the production value would either be slow or
   * would assert the constant instead of the behaviour. Defaults to
   * {@link REDIRECT_CHAIN_BUDGET_MS}.
   */
  redirectBudgetMs?: number;
}

export interface ProxyImageInput {
  messageId: string;
  url: string;
}

export interface ProxyImageResult {
  contentType: string;
  body: Uint8Array;
}

/**
 * The refusals `proxyImage` makes from the input alone, first one wins, or null. Stateless, so the
 * route asks it before the session read (`withImageInputShape`). LENGTH FIRST — `.length` is O(1)
 * and every step after it is not: `u` is sender-chosen and reaches `new URL()`, the SSRF gate, DNS
 * and an outbound fetch ({@link PROXY_URL_MAX_CHARS}). `mid`'s shape here, its ownership after the
 * session, so this answer is the same whether or not a row exists.
 */
export function proxyImageRefusal(input: ProxyImageInput): ServiceError | null {
  const { messageId, url } = input;
  if (url.length > PROXY_URL_MAX_CHARS) {
    return new ServiceError(
      "validation_failed", 400,
      `u is ${url.length} characters; the limit is ${PROXY_URL_MAX_CHARS}`,
    );
  }
  if (!/^https?:\/\//i.test(url)) {
    return new ServiceError("validation_failed", 400, "u must be an http(s) url");
  }
  if (!isUuid(messageId)) return new ServiceError("validation_failed", 400, "mid must be an id");
  return null;
}

// A 1×1 fully-transparent GIF — served in place of a detected tracking pixel so
// the reader's client renders nothing and the sender's chosen bytes are never
// relayed onward. 43 bytes.
const TRANSPARENT_GIF = Uint8Array.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00,
  0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02,
  0x44, 0x01, 0x00, 0x3b,
]);

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * PrivacyService — the spy-pixel blocker.
 *
 * `proxyImage` is the heart: it fetches a remote image SERVER-SIDE through the
 * injected {@link RemoteFetch} (whose url-only signature is why the reader's IP is
 * never leaked), then — when the fetched bytes are a 1×1 pixel OR the url/host is a
 * known tracker/beacon — records a `tracker_events` row and returns a transparent
 * stub (for pixels) or the fetched bytes (for non-pixel remote images). Every
 * method is account-scoped: a cross-account message id is a 404 (IDOR).
 */
export class PrivacyService {
  constructor(private readonly deps: PrivacyServiceDeps) {}

  async proxyImage(ctx: ServiceContext, input: ProxyImageInput): Promise<ProxyImageResult> {
    const { messageId, url } = input;
    const refusal = proxyImageRefusal(input);
    if (refusal) throw refusal;
    // Ownership BEFORE the SSRF gate, so an unauthorised caller cannot make us
    // spend a DNS lookup on a name of their choosing. Cheap syntactic refusals
    // (the shape checks above) stay in front of both.
    await this.requireOwnedMessage(ctx, messageId);

    /**
     * AUTHORIZATION IS ENFORCED HERE, OR NOT AT ALL. Two grants, either sufficient, both SERVER
     * facts: the reader pressed "Show images" for THIS message
     * (`message_bodies.loaded_remote_content`), or the ACCOUNT loads images automatically (mail
     * 0048: `account_settings.block_remote_images_at` NULL; an absent row IS the default). The
     * second grant authorizes the shipped auto default and never covers a held letter (its
     * `folder_state.desired_folder` is the Screener, Screened out or Spam: a sender not let in
     * learns nothing from an open); an opted-out account's urls are refused
     * whatever a client claims. `TrackerEventDTO.blocked` derives from the same two facts, so a
     * fetched image is never reported "blocked". 403 not 404 (the message is real and owned);
     * `retryable: false` — the remedy is `POST /messages/:id/load-remote`.
     */
    const [body] = await ctx.db
      .select({ loaded: messageBodies.loadedRemoteContent, folder: folderState.desiredFolder })
      .from(messages)
      .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .leftJoin(folderState, eq(folderState.messageId, messages.id))
      .where(and(eq(messages.id, messageId), eq(messages.accountId, ctx.accountId)))
      .limit(1);
    const grants = await this.imageGrants(ctx);
    if (!imagesGranted(body?.loaded, body?.folder, grants)) {
      throw new ServiceError(
        "remote_content_not_loaded", 403,
        "remote content for this message has not been loaded by the reader",
        undefined, false,
      );
    }

    /**
     * THE PIXEL PREFERENCE IS ENFORCED BEFORE THE FETCH, for the trackers the server knows. The
     * client's own refusal cannot know this list; an ESP's click host serving `r/abc.jpg` arrives
     * here as "a picture", and classifying AFTER the fetch has already told the sender about the
     * open. So a tracking host outside its shared image namespace or a
     * beacon-shaped url is refused the FETCH while the pixel switch stands (mail 0072), whatever
     * the images grant says; the reader gets the transparent stub a fetched 1×1 gets, and the
     * event is recorded so the feed can say who tried. The post-fetch dimension check stays: the
     * half that needs the bytes — any other host's undeclared 1×1.
     */
    const host = hostOf(url);
    const trackerByUrl = isTrackingImageUrl(url);
    if (trackerByUrl && !grants.pixels) {
      await this.recordTracker(ctx, {
        messageId,
        kind: isBeaconUrl(url) ? "pixel" : "remote_image",
        trackerHost: host || null,
        url,
      });
      return { contentType: "image/gif", body: TRANSPARENT_GIF };
    }

    // The SSRF gate. Refuses userinfo, odd ports, `.onion`/`.local`, and any
    // host whose LITERAL or RESOLVED address is loopback/private/link-local/CGNAT
    // (and their IPv4-mapped forms). Throws before a socket is opened; the
    // `redirect: "manual"` in nodeRemoteFetch is the other half, since this can
    // only speak about the url it was given. It RETURNS the validated addresses,
    // and pinning the fetch to them is what closes the DNS-rebind window — without
    // the pin the port would re-resolve the name and a rebinding server could send
    // the second lookup to a private address.
    /**
     * A REDIRECT IS A HOP THROUGH THE GATE AGAIN, NOT A REFUSAL. A 3xx used to be refused because
     * `Location` names a url the gate never saw; the remedy is to validate it — same gate, run
     * again. Refusing blocked pictures, not trackers: scheme, apex-to-www and brand-to-CDN
     * redirects are how ordinary mail serves images; a beacon points at its own host. Safety is
     * enforced PER HOP: every url passes `assertPublicHttpUrl` and is fetched PINNED to the
     * addresses that validation resolved. Plus: the scheme is re-checked (`Location: file://…` is
     * refused before the gate); the tracker classification runs on every hop (else a 302 to the
     * beacon bypasses the pixel switch); the hop count is capped (a loop is an amplifier).
     */
    let currentUrl = url;
    let currentHost = host;
    let sawTracker = trackerByUrl;
    /* The host that CLASSIFIED as a tracker, which is not always the host the chain ends on.
       `ct.sendgrid.net` redirecting to `cdn.example.com` is a sendgrid beacon; recording the
       CDN would name the wrong party in the one feed whose entire subject is who tried to
       spy on the reader. Set once, at the hop that tripped the classifier. */
    let trackerHost = trackerByUrl ? host : null;
    /* The URL that tripped the classifier, kept with its host for the same reason: the schema
       documents `tracker_events.url` as the remote url that was classified, and storing the
       host of one hop beside the url of another would make the row describe two parties. */
    let trackerUrl = trackerByUrl ? url : null;
    let fetched: Awaited<ReturnType<RemoteFetch["fetch"]>> | undefined;

    /**
     * A deadline for the WHOLE chain, not just for each hop.
     *
     * The hop cap bounds how many REQUESTS we make; it does not bound how long we hold the
     * socket. The port's timeout is per-fetch, so a four-fetch chain of servers that each
     * stall just under it holds a serverless invocation for four times the intended budget —
     * a 4× amplification that the hop cap alone does not touch, handed to anyone who can put
     * an `<img>` in an email. Checking elapsed time before STARTING another hop bounds the
     * whole operation at roughly this budget plus one hop's timeout.
     */
    const startedAt = Date.now();

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const budget = this.deps.redirectBudgetMs ?? REDIRECT_CHAIN_BUDGET_MS;
      const remaining = budget - (Date.now() - startedAt);
      if (hop > 0 && remaining <= 0) {
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS, "remote image took too long to redirect", undefined, false,
        );
      }

      /* THE LOOKUP IS INSIDE THE DEADLINE TOO, and it is the half that was missed first time.
         Handing the remaining budget to the fetch bounds the SOCKET; it says nothing about
         `assertPublicHttpUrl`, which resolves the hostname before any socket exists. A sender
         who redirects to a fresh name whose DNS simply never answers could therefore hold the
         invocation open indefinitely — no SSRF, but a resource-exhaustion primitive handed to
         anyone who can put an `<img>` in an email, and invisible to a test whose resolver
         answers instantly. `withDeadline` covers the gate as well as the fetch. */
      const pin = await withDeadline(
        assertPublicHttpUrl(currentUrl, this.deps.resolver),
        Math.max(1, remaining),
        "remote image host took too long to resolve",
      ).catch((err: unknown) => {
        // On a HOP the gate's wording blames `u` for a Location the caller never sent — re-said
        // naming the redirect. Hop 0 keeps the gate's own words: `u` IS this route's query
        // parameter there, and `img-route-ships-with-its-resolver.test.ts` pins that wording.
        if (hop > 0 && err instanceof ServiceError && err.message.includes("not a permitted url")) {
          throw new ServiceError(
            err.code, err.httpStatus,
            "the image redirected to an address this proxy will not follow",
            err.details, err.retryable,
          );
        }
        throw err;
      });

      // Fetch server-side, connected ONLY to the pinned address. The port takes the
      // url and the pin → no client header can ride along, and no second DNS lookup
      // can undo the gate. The sender sees OUR request, never the reader's.
      /* RE-READ THE CLOCK. `remaining` above was measured BEFORE the gate, and the gate does
         DNS — so handing that stale number to the fetch grants the socket a budget that was
         already spent on the lookup. A name that resolves just inside the deadline would then
         get a whole fresh timeout of its own, and DNS-plus-fetch could run to nearly twice the
         chain budget. One clock, read at each point it is used. */
      const leftForFetch = budget - (Date.now() - startedAt);
      if (leftForFetch <= 0) {
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS, "remote image took too long to redirect", undefined, false,
        );
      }
      fetched = await this.deps.remote.fetch(currentUrl, pin, { timeoutMs: leftForFetch });

      if (fetched.status < 300 || fetched.status >= 400) break;

      if (hop === MAX_REDIRECT_HOPS) {
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS,
          `remote image redirected more than ${MAX_REDIRECT_HOPS} times`, undefined, false,
        );
      }

      const location = fetched.location ?? null;
      if (!location) {
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS,
          `remote image responded ${fetched.status} with no Location`, undefined, false,
        );
      }
      // THE SAME CEILING ON EVERY HOP, because a redirect target is the same kind of value
      // arriving from a different party — and the one the caller never saw. Bounding only the
      // entry url would leave the chain able to grow one, which is the shape of a bound that
      // stops at the first door. See {@link PROXY_URL_MAX_CHARS}.
      if (location.length > PROXY_URL_MAX_CHARS) {
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS,
          "remote image redirected to an over-long url", undefined, false,
        );
      }

      // Resolved against the url that produced it, so a relative `Location: /img/x.png`
      // — which is legal and common — is a hop rather than a parse failure.
      let next: string;
      try {
        next = new URL(location, currentUrl).toString();
      } catch {
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS, "remote image redirected to an unparseable url", undefined, false,
        );
      }
      if (next.length > PROXY_URL_MAX_CHARS) {
        // The RESOLVED url too: a short relative `Location` against a long base is a long url.
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS, "remote image redirected to an over-long url", undefined, false,
        );
      }
      if (!/^https?:\/\//i.test(next)) {
        throw new ServiceError(
          "upstream_failed", UPSTREAM_STATUS, "remote image redirected to a non-http(s) url", undefined, false,
        );
      }

      currentUrl = next;
      currentHost = hostOf(next);
      // The pixel switch applies to where the chain LANDS, not only to where it started.
      if (isTrackingImageUrl(next)) {
        sawTracker = true;
        trackerHost ??= currentHost;
        trackerUrl ??= next;
        if (!grants.pixels) {
          await this.recordTracker(ctx, {
            messageId,
            kind: isBeaconUrl(next) ? "pixel" : "remote_image",
            trackerHost: trackerHost || null,
            url: trackerUrl ?? next,
          });
          return { contentType: "image/gif", body: TRANSPARENT_GIF };
        }
      }
    }

    /* istanbul ignore next — the loop always assigns before it exits. */
    if (!fetched) throw new ServiceError("upstream_failed", UPSTREAM_STATUS, "remote image was never fetched");

    // Any remaining non-2xx is an upstream failure whose body is not an image and must not
    // be relayed as one. See {@link UPSTREAM_STATUS} for why this is not a 5xx.
    if (fetched.status < 200 || fetched.status >= 300) {
      throw new ServiceError(
        "upstream_failed", UPSTREAM_STATUS,
        `remote image responded ${fetched.status}`, undefined, false,
      );
    }

    /**
     * A BODY WE CANNOT SIZE IS NOT RELAYED. The sizer reads every family `GET /img` serves, so an
     * unsized body is a format no label admits under a false label (a decoder picks by bytes) or a
     * truncated header — and relaying it is how a disguised 1×1 would be drawn unrecorded. Refused
     * before any event is written and whatever the pixel switch says: this is "an image we cannot
     * name is not an image we will serve", applied to the bytes.
     */
    const dims = imageDimensions(fetched.body);
    if (dims === null) {
      throw new ServiceError(
        "upstream_failed", UPSTREAM_STATUS, "the remote image's format could not be read", undefined, false,
      );
    }
    const pixelByDims = dims.w <= 1 && dims.h <= 1;
    const detected = sawTracker || pixelByDims;

    if (detected) {
      await this.recordTracker(ctx, {
        messageId,
        kind: pixelByDims ? "pixel" : "remote_image",
        // A pixel detected only by its BYTES has no classifying host — the url it came from
        // is the honest answer there; a url-classified tracker keeps the host that tripped it.
        trackerHost: trackerHost ?? currentHost ?? null,
        // A pixel detected only by its BYTES has no classifying url — the hop it arrived on is
        // the honest answer; a url-classified tracker keeps the url that tripped it.
        url: trackerUrl ?? currentUrl,
      });
    }

    // A detected pixel → transparent stub (never relay the beacon's bytes). Any
    // other image (incl. a real image from a tracker host) → the fetched bytes.
    if (pixelByDims) {
      return { contentType: "image/gif", body: TRANSPARENT_GIF };
    }
    return { contentType: fetched.contentType ?? "application/octet-stream", body: fetched.body };
  }

  /**
   * Who tried to follow the reader, for the feed. Through the account's erasure fence: a picture may
   * load for seconds, and an account deleted meanwhile gets no row about its mail any more.
   */
  private async recordTracker(
    ctx: ServiceContext, event: Pick<typeof trackerEvents.$inferInsert, "messageId" | "kind" | "trackerHost" | "url">,
  ): Promise<void> {
    await withAccountTx(ctx, async (tx) => {
      await tx.insert(trackerEvents).values({ ...event, accountId: ctx.accountId, detectedAt: ctx.now() });
    });
  }

  /**
   * THE ACCOUNT'S TWO GRANTS, IN ONE READ. `auto` is mail 0048's opt-out inverted: NULL —
   * and an ABSENT ROW, which is every account that never changed anything — is the product
   * default, images load without a press. `pixels` is mail 0072's opt-out read straight:
   * NULL/absent means tracking pixels are refused, a stored instant means the account asked
   * for them. Kept as one method because two call sites (the proxy gate and the tracker
   * feed's `blocked` flag) must answer identically or the feed lies about what the gate did.
   */
  private async imageGrants(ctx: ServiceContext): Promise<{ auto: boolean; pixels: boolean }> {
    const [row] = await ctx.db
      .select({
        blockedAt: accountSettings.blockRemoteImagesAt,
        pixelsAt: accountSettings.loadTrackingPixelsAt,
      })
      .from(accountSettings)
      .where(eq(accountSettings.accountId, ctx.accountId))
      .limit(1);
    return {
      auto: (row?.blockedAt ?? null) === null,
      pixels: (row?.pixelsAt ?? null) !== null,
    };
  }

  /**
   * "Load anyway": flip `message_bodies.loadedRemoteContent = true` so
   * getBody returns remote content unblocked. Existing grants from before sync was
   * added publish on the next press, just like new grants. 404 if the message
   * is not owned by the account.
   */
  async loadRemote(ctx: ServiceContext, messageId: string): Promise<void> {
    await this.requireOwnedMessage(ctx, messageId);
    await withAccountTx(ctx, async (tx) => {
      const [changed] = await tx.update(messageBodies)
        .set({ loadedRemoteContent: true, remoteContentPublished: true })
        .where(and(
          eq(messageBodies.accountId, ctx.accountId),
          eq(messageBodies.messageId, messageId),
          eq(messageBodies.remoteContentPublished, false),
        ))
        .returning({ messageId: messageBodies.messageId });
      if (!changed) return;
      await recordChange(tx, {
        accountId: ctx.accountId,
        entityType: "message",
        entityId: messageId,
        op: "update",
        meta: null,
      });
    });
  }

  /**
   * The "who tried to spy on you" feed. Account-scoped, newest-first,
   * optionally filtered to a single message. Keyset-paginated by (detectedAt, id).
   */
  async listTrackerEvents(
    ctx: ServiceContext,
    opts: { messageId?: string; cursor?: string; limit?: number } = {},
  ): Promise<Page<TrackerEventDTO>> {
    const limit = clampLimit(opts.limit);
    const filters = [eq(trackerEvents.accountId, ctx.accountId)];
    if (opts.messageId) filters.push(eq(trackerEvents.messageId, opts.messageId));
    if (opts.cursor) {
      const c = decodeCursor(opts.cursor);
      filters.push(or(
        lt(trackerEvents.detectedAt, c.detectedAt),
        and(eq(trackerEvents.detectedAt, c.detectedAt), lt(trackerEvents.id, c.id)),
      )!);
    }

    // Join the message (sender + account scope) and its body (blocked flag). THE JOIN CARRIES ITS
    // OWN ACCOUNT PREDICATE. Both `trackerEvents` inserts run behind `requireOwnedMessage`, so
    // the ids agree by construction today — but isolation must be STRUCTURAL, and this projection
    // reads a COUNTERPARTY ADDRESS off the joined row: one inconsistent, schema-valid
    // `tracker_events` row (a future writer, a backfill, a restore) would put another account's
    // sender address into this feed with nothing objecting. The predicate is free:
    // `tracker_events_account_message_idx` is `(account_id, message_id)` and `messages` is
    // reached by primary key — a comparison on a row the plan was fetching anyway.
    const rows = await ctx.db.select({
      id: trackerEvents.id,
      messageId: trackerEvents.messageId,
      kind: trackerEvents.kind,
      trackerHost: trackerEvents.trackerHost,
      detectedAt: trackerEvents.detectedAt,
      fromAddress: messages.fromAddress,
      loaded: messageBodies.loadedRemoteContent,
      folder: folderState.desiredFolder,
    }).from(trackerEvents)
      .innerJoin(messages, and(
        eq(messages.id, trackerEvents.messageId),
        eq(messages.accountId, ctx.accountId),
      ))
      .leftJoin(messageBodies, eq(messageBodies.messageId, trackerEvents.messageId))
      .leftJoin(folderState, eq(folderState.messageId, trackerEvents.messageId))
      .where(and(...filters))
      .orderBy(desc(trackerEvents.detectedAt), desc(trackerEvents.id))
      .limit(limit + 1);

    const pageRows = rows.slice(0, limit);
    // The SAME grants the proxy gate checks, so `blocked` states the account's CURRENT posture
    // toward this tracker: refused unless an images grant exists AND the pixel switch is off.
    const grants = pageRows.length > 0
      ? await this.imageGrants(ctx)
      : { auto: false, pixels: false };
    const items = pageRows.map((r) => toDTO(r, grants));
    const last = pageRows[pageRows.length - 1];
    const nextCursor = rows.length > limit && last
      ? encodeCursor(last.detectedAt, last.id)
      : null;
    return { items, nextCursor };
  }

  /** Prove the message belongs to the caller's account (IDOR → 404). */
  private async requireOwnedMessage(ctx: ServiceContext, messageId: string): Promise<void> {
    // SHAPE before ownership. `?mid=` is caller-chosen on `GET /img` and reaches `messages.id`;
    // a malformed one was 22P02 and a 500 rather than the 400 it plainly is. See `ids.ts`.
    requireUuid(messageId, "mid");
    const [m] = await ctx.db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.accountId, ctx.accountId))).limit(1);
    if (!m) throw new ServiceError("not_found", 404, "message not found");
  }
}

// ── (detectedAt, id) keyset cursor — mirrors MessageService's (date, id). ──
function encodeCursor(detectedAt: Date, id: string): string {
  return encodeListCursor(`${detectedAt.getTime()}:${id}`);
}
function decodeCursor(cursor: string): { detectedAt: Date; id: string } {
  const { millis, id } = decodeKeysetCursor(cursor);
  return { detectedAt: new Date(millis), id };
}

const KIND_MAP: Record<string, TrackerEventDTO["kind"]> = {
  pixel: "tracking_pixel",
  remote_image: "remote_beacon",
  read_receipt: "read_receipt",
};

function toDTO(r: {
  id: string; messageId: string; kind: string; trackerHost: string | null;
  detectedAt: Date; fromAddress: string; loaded: boolean | null; folder: string | null;
}, grants: { auto: boolean; pixels: boolean }): TrackerEventDTO {
  return {
    id: r.id,
    messageId: r.messageId,
    sender: { name: null, address: r.fromAddress },
    pixelHost: r.trackerHost ?? "",
    detectedAt: r.detectedAt.toISOString(),
    kind: KIND_MAP[r.kind] ?? "remote_beacon",
    // The gate's own arithmetic, re-derived at read time: a tracker is currently blocked for
    // this account unless an images grant exists (the press or auto mode) AND the pixel switch
    // is off. `!loaded` alone reported auto-mode fetches as "blocked"; images grants alone
    // would report a pixel the gate refuses pre-fetch as loaded.
    blocked: !(imagesGranted(r.loaded, r.folder, grants) && grants.pixels),
  };
}

/** The images grant `proxyImage` checks and the feed reports: the press, or auto on a letter not held. */
function imagesGranted(
  loaded: boolean | null | undefined, folder: string | null | undefined, grants: { auto: boolean },
): boolean {
  return loaded === true || (grants.auto && !isHeldFolder(folder));
}

/** How long the whole proxied fetch may take, headers and body together. */
const REMOTE_TIMEOUT_MS = 8_000;
/** The most body we will ever buffer for one proxied image. */
const REMOTE_MAX_BYTES = 5 * 1024 * 1024;

/**
 * THE LONGEST `?u=` THE IMAGE PROXY WILL PARSE. The value is sender-chosen — a stranger's HTML —
 * and reaches `new URL()`, the SSRF gate's resolution, DNS, redirect handling and an outbound
 * fetch. It had no application ceiling; the input-bounds census wrongly recorded it as bounded by
 * `JSON_BODY_MAX_BYTES`, which bounds a request BODY, not a GET query string — the real bound was
 * whatever request-line limit the host in front imposed, none on a direct socket. 8 192
 * characters: past every real image URL (the practical browser/proxy request-line ceiling has
 * been ~8 KB for two decades) and small enough that parsing and resolving is bounded work.
 * Applied to each REDIRECT target too — the same value arriving from a different party.
 */
export const PROXY_URL_MAX_CHARS = 8192;

/**
 * Production `RemoteFetch`: a stdlib `http(s).request` PINNED to the address the SSRF gate
 * validated (`pinned-fetch.ts`), forwarding NO client headers — no cookie, no referer, a neutral
 * UA — so the sender sees only OUR server's request. The pin is load-bearing:
 * `assertPublicHttpUrl` validates the name it was handed; a fetch that re-resolves lets a
 * DNS-rebinding server send the second lookup to `169.254.169.254`. This port never follows a
 * redirect: a 302 comes back as a bare 3xx with the `Location` string, and any SECOND request is
 * made by `proxyImage` only after that url passed the gate and got its own pin. The timeout and
 * size cap keep one caller from holding a serverless socket open or buffering gigabytes.
 */
export const nodeRemoteFetch: RemoteFetch = makeNodeRemoteFetch();

/**
 * The same port with the two limits as parameters. Exists so a test can watch the
 * timeout and the cap actually fire in under a second instead of waiting out the
 * production values — a limit nobody has seen trip is not evidence that it trips.
 */
export function makeNodeRemoteFetch(
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): RemoteFetch {
  const timeoutMs = opts.timeoutMs ?? REMOTE_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? REMOTE_MAX_BYTES;
  return { async fetch(url: string, pin: readonly string[], opts: { timeoutMs?: number } = {}) {
    const ac = new AbortController();
    /* The chain's REMAINING budget, never more than this port's own limit. Without it the
       whole-chain deadline could only refuse to START another hop, so a chain of three quick
       redirects followed by one hop that stalls for the full transport timeout still held the
       invocation for the budget PLUS a whole timeout. Taking the smaller of the two makes the
       deadline bound the socket, not merely the loop. */
    const effective = Math.max(1, Math.min(timeoutMs, opts.timeoutMs ?? timeoutMs));
    const timer = setTimeout(() => ac.abort(), effective);
    try {
      const res = await pinnedHttpRequest(url, {
        pin,
        signal: ac.signal,
        // Leaves the building on every proxied image, so it is a PUBLIC brand surface — the one
        // string in this file a sender's analytics can see and log. It said "TrafficFlowMail",
        // the pre-rename name, which the string guard missed because the guard looked for
        // "TrafficFlow Mail" with a space.
        headers: { "user-agent": "ohmail-ImageProxy/1.0" },
      });

      // A redirect's BODY is still dropped unread — a 3xx entity is never the image, and
      // buffering it would be work spent on bytes nobody reads. The `Location` header is
      // returned rather than discarded so `proxyImage` can put it back through the SSRF
      // gate and follow it; this port still never follows one itself, which is what keeps
      // "every socket we open went to an address the gate cleared" true by construction.
      if (res.status >= 300 && res.status < 400) {
        res.stream.destroy();
        const loc = res.headers.location;
        return {
          status: res.status,
          contentType: null,
          body: new Uint8Array(0),
          location: typeof loc === "string" ? loc : null,
        };
      }

      const ct = res.headers["content-type"];
      const body = await readCapped(res.stream, res.headers["content-length"], maxBytes);
      return { status: res.status, contentType: typeof ct === "string" ? ct : null, body };
    } catch (err) {
      /* ── THE TRANSPORT NAMES ITS OWN FAILURES, SO THE ROUTE DOES NOT HAVE TO GUESS ──────
         DNS failure, TLS failure, a connection reset, the abort that fires on the timeout:
         these are the DEPENDENCY failing, and only this layer can tell them apart from a bug
         in ours. Labelling them here is what lets the route stop treating EVERY unknown throw
         as an upstream problem — a blanket 424 up there would have swallowed a database error
         in the ownership check or a `TypeError` in our own code and reported a real outage of
         OURS as somebody else's failed dependency — the same confusion the 424 exists to end,
         pointed the other way. A `ServiceError` (the size cap, say) already knows what it is
         and passes through untouched. */
      if (err instanceof ServiceError) throw err;
      /* ONLY TRANSPORT-SHAPED FAILURES ARE RELABELLED. The first version of this catch took
         every non-`ServiceError`, which put a `TypeError` from our own response handling into
         the 424 class and hid it from the 5xx alerting — the same mistake the route-level
         catch had just been fixed for, one layer down. A programming fault has no `code` and
         is not an abort, so it propagates untouched and surfaces as the 500 it is. */
      if (!isTransportFailure(err)) throw err;
      throw new ServiceError(
        "upstream_unavailable", UPSTREAM_STATUS,
        "the remote image could not be fetched", undefined, false,
      );
    } finally {
      clearTimeout(timer);
    }
  } };
}

/**
 * Read at most `max` bytes from a Node response stream and ABORT the moment the cap is passed.
 * Streaming rather than buffering the whole body is the point: a cap applied after a full read
 * would be a cap on what we RETURN, not on what we ALLOCATE.
 */
async function readCapped(
  stream: import("node:http").IncomingMessage, contentLength: string | string[] | undefined, max: number,
): Promise<Uint8Array> {
  const declared = Number(Array.isArray(contentLength) ? contentLength[0] : contentLength);
  if (Number.isFinite(declared) && declared > max) {
    stream.destroy();
    throw new ServiceError("upstream_failed", UPSTREAM_STATUS, "remote image is too large");
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const value = chunk as Uint8Array;
      total += value.byteLength;
      if (total > max) {
        stream.destroy();
        throw new ServiceError("upstream_failed", UPSTREAM_STATUS, "remote image is too large");
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    // A stream that errors mid-body (a reset, an abort) is an upstream failure, not an image.
    throw new ServiceError("upstream_failed", UPSTREAM_STATUS, "remote image could not be read");
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/** Construct a PrivacyService with an injected RemoteFetch (mock in tests). */
export function makePrivacyService(deps: PrivacyServiceDeps): PrivacyService {
  return new PrivacyService(deps);
}
