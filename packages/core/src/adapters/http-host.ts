import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { isIP, type Socket } from "node:net";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { canonicalIp, type TrustedProxies } from "./trusted-proxies.js";

export {
  canonicalIp, makeTrustedProxies, parseTlsTerminatorList, parseTrustedProxyEntry, splitTrustedProxyList, systemLookup,
  TRUSTED_PROXY_LOOKUP_MIN_MS, TRUSTED_PROXY_LOOKUP_TIMEOUT_MS, TRUSTED_PROXY_TTL_MS,
  type TlsTerminatorList, type TlsTerminatorRefusal,
  type TrustedProxies, type TrustedProxyEntry, type TrustedProxyNote, type TrustedProxyOptions,
} from "./trusted-proxies.js";

/**
 * The hand-rolled node:http adapter — IncomingMessage/ServerResponse to fetch Request/Response;
 * the route table is the framework. A node-only subpath with two consumers that must not diverge:
 * the self-host server and the sidecar's host door. Five points, held by real-socket tests in
 * both: `Readable.toWeb(req)` with `duplex: "half"` and no body for a body-less request;
 * multi-value `Set-Cookie` via `getSetCookie()`; streaming via `Readable.fromWeb(...).pipe(res)`
 * so SSE frames move as enqueued; a body byte cap plus `headersTimeout`/`requestTimeout`; and an
 * optional CONNECTION bound, because every one of those counts a REQUEST.
 */

export interface AdapterOptions {
  bodyMaxBytes: number;
  headersTimeoutMs: number;
  requestTimeoutMs: number;
  /** Answer the process monitor's loopback HEAD /live before dependency lookups. */
  localLiveness?: boolean;
  /** The process's planned stop. Active event streams finish through their request signal. */
  eventStreamShutdown?: AbortSignal;
  /**
   * How often node sweeps connections for the two timeouts above. Node's default is 30 s, which
   * is also the FLOOR on how late a timeout can fire — production leaves it unset; the adapter
   * test sets it small so the slow-header proof runs in milliseconds instead of half a minute.
   */
  connectionsCheckingIntervalMs?: number;
  /**
   * Serve TLS with this key pair instead of plain HTTP — present only for the LAN door
   * (`apps/sidecar/src/host-lan.ts`), whose one client, a phone's native app, cannot open a
   * cleartext socket on a release build, and whose trust comes from the pairing ceremony's key
   * fingerprint (`apps/sidecar/src/host-lan-tls.ts`). Not a wider TLS feature: the loopback door
   * stays plain behind `tailscale serve`, the self-host server behind the operator's proxy.
   * `https.Server` extends `http.Server`, so every property and method this module touches is the
   * same one — a choice of constructor, not a second adapter.
   */
  tls?: { key: string; cert: string };
  /**
   * The CONNECTION bound — the request bound's missing half. Every cap above counts a REQUEST,
   * and a socket that never finishes its headers is not one, so without this a client could hold
   * as many sockets as the kernel would hand it, each for the whole of {@link headersTimeoutMs}.
   * Node turns the next connection away at the accept and reports it on `drop`; on the TLS door
   * it also bounds the handshake, which is where a socket with no header at all now dies.
   * Absent, node's default (unbounded) stands and neither hook is attached.
   */
  maxConnections?: number;
  /**
   * Called once per socket this server turned away or cut off. The caller decides what to SAY:
   * a flood is exactly the moment a line per socket would be a second denial of service.
   */
  onSocketRefused?: (why: SocketRefusal) => void;
  /**
   * The proxies whose `x-forwarded-for` this server believes (the self-host server's
   * `TF_TRUSTED_PROXIES`). Absent, the socket peer is appended exactly as before, which is what
   * the desktop's two doors rely on. Present, a trusted peer's trusted hops are stripped from the
   * right and the nearest untrusted address becomes the last hop `clientIp()` reads; an untrusted
   * peer is appended, in its canonical spelling.
   */
  trustedProxies?: TrustedProxies;
  /** Authenticate the managed web edge's client address on requests through a trusted peer. */
  clientIpSecret?: string;
  previousClientIpSecret?: string;
  /** A client address supplied by a trusted proxy. An authenticated web address takes precedence. */
  clientIpHeader?: "x-real-ip";
  /**
   * The header a trusted proxy writes its own socket peer into (the self-host external door's
   * `x-ohmail-proxy-peer`). Present, the header never reaches a handler: from an untrusted peer it
   * is dropped unread, from a trusted one it is read, and a client equal to it means the proxy took
   * nobody's word, said once per address as `proxy_peer_is_client`. Absent, nothing changes.
   */
  proxyPeerHeader?: string;
  /** Untrusted forwarding is reported once per listener. Other notes are bounded per kind and peer. */
  onForwardingNote?: (note: ForwardingNote) => void;
}

/** Why a socket was turned away: the connection bound, or no complete request in time. */
export type SocketRefusal = "bound" | "header_timeout";

/**
 * `untrusted_forwarder`: a peer outside the set sent forwarding headers, which usually means a proxy
 * nobody named. `no_client_address`: a trusted peer sent no usable client address.
 * `proxy_peer_is_client`: the client a trusted proxy named is its own socket peer, so it believed
 * nobody's header and every visitor arriving that way shares that address; `peer` is that address.
 * Only an address is carried, never a header's contents.
 */
export interface ForwardingNote {
  kind: "untrusted_forwarder" | "no_client_address" | "proxy_peer_is_client";
  peer: string;
}

/** What {@link toWebRequest} needs to decide the client address; `serve()` resolves the peer first. */
export interface ForwardingTrust {
  proxies: Pick<TrustedProxies, "has">;
  peerTrusted: boolean;
  onNote?: (note: ForwardingNote) => void;
}

/**
 * Node's own answer to a client error, reproduced — ATTACHING a `clientError` listener suppresses
 * the default handler, so a counter that did not answer would turn every 408 into a bare close.
 * `null` means DESTROY, which is node's other branch and the only safe one for a TLS socket: a
 * handshake error arrives here too, and a plaintext line written into a socket that never
 * negotiated is queued forever rather than sent — measured, as a door that stopped closing them.
 */
function clientErrorWire(code: string): string | null {
  if (code === "ERR_HTTP_REQUEST_TIMEOUT") {
    return "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n";
  }
  if (code === "HPE_HEADER_OVERFLOW") {
    return "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n";
  }
  return code.startsWith("HPE_") ? "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n" : null;
}

/** Thrown into the body stream when a chunked body crosses the cap mid-flight. */
export class BodyTooLargeError extends Error {
  constructor() {
    super("request body exceeds the configured cap");
    this.name = "BodyTooLargeError";
  }
}

/** The refusal body, in the API's own error envelope so clients parse one shape everywhere. */
const TOO_LARGE_BODY = JSON.stringify({
  error: { code: "payload_too_large", message: "request body too large" },
});

/** GET/HEAD with a body indicator — see {@link serve}. Same envelope, its own code. */
const BODY_NOT_ALLOWED = JSON.stringify({
  error: { code: "body_not_allowed", message: "GET and HEAD requests must not carry a body" },
});

/**
 * The headers of a refusal that ends the socket — `connection: close` is the load-bearing one.
 * Each refusal answers and then calls `res.destroy()` while the rest of the body is still coming;
 * node defaults to `Connection: keep-alive`, so without this the answer claimed the connection
 * was good and the socket died a moment later. A client reading keep-alive pipelines the next
 * request and keeps feeding the body; both die on a broken pipe, surfacing as a transport fault
 * instead of the 413 actually sent. `res.destroy()` stays: the header announces, destroying stops
 * an over-cap upload from costing bytes.
 */
const REFUSED_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  connection: "close",
} as const;

/**
 * Does this request CARRY a body at all? RFC 9112 §6: a request has a body iff it declares
 * Content-Length or Transfer-Encoding. Reading node's always-present stream instead would turn
 * every body-less POST into "a body is present" one layer up (point 1).
 */
function hasBody(req: IncomingMessage): boolean {
  if (req.headers["transfer-encoding"] !== undefined) return true;
  const len = req.headers["content-length"];
  return len !== undefined && Number(len) > 0;
}

/**
 * Rewrite `x-forwarded-for` so its last hop is the nearest address NOT in the trusted set. From an
 * untrusted peer nothing in the header is believed: the peer is appended. From a trusted peer its
 * trusted hops are stripped from the right; the hop left standing is the client, in canonical
 * spelling. No hop, or one that is not an address, leaves no header at all: an unknown client,
 * which the throttles never share a bucket on. Returns the client a TRUSTED peer named ("" for
 * none, and for an untrusted peer, whose own address is not a client anybody named).
 */
function forwardFor(headers: Headers, peer: string, trust: ForwardingTrust): string {
  const inbound = headers.get("x-forwarded-for");
  if (!trust.peerTrusted) {
    if (peer !== "") headers.append("x-forwarded-for", peer);
    else headers.delete("x-forwarded-for");
    return "";
  }
  const hops = (inbound ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  let i = hops.length - 1;
  while (i >= 0) {
    const hop = canonicalIp(hops[i]!);
    if (hop === "" || !trust.proxies.has(hop)) break;
    i--;
  }
  const client = i >= 0 ? canonicalIp(hops[i]!) : "";
  if (client === "") {
    headers.delete("x-forwarded-for");
    trust.onNote?.({ kind: "no_client_address", peer });
    return "";
  }
  headers.set("x-forwarded-for", [...hops.slice(0, i), client].join(", "));
  return client;
}

/** Verify a fresh proof before canonicalizing its address for throttling. */
export function verifiedClientIp(proof: string | null | undefined, secret: string | undefined, now = Date.now(), futureSkewSeconds = 5): string {
  if (!proof || !secret) return "";
  const match = /^(([0-9a-fA-F:.]{1,45});([0-9]{1,12}));([0-9a-f]{64})$/.exec(proof);
  if (!match) return "";
  const age = Math.floor(now / 1000) - Number(match[3]);
  if (age < -futureSkewSeconds || age > 60) return "";
  const expected = createHmac("sha256", secret).update(match[1]!).digest();
  return timingSafeEqual(expected, Buffer.from(match[4]!, "hex")) ? canonicalIp(match[2]!) : "";
}

const WEB_CLIENT_IP = "x-ohmail-client-ip";

/**
 * Build the fetch Request for one inbound message. Exported for the adapter's own tests. `signal`:
 * the client's leave ({@link serve} aborts it when the socket closes before the answer is written).
 */
type WebRequestOptions = Pick<AdapterOptions, "bodyMaxBytes" | "proxyPeerHeader" | "clientIpSecret" | "previousClientIpSecret" | "clientIpHeader"> & {
  onTooLarge: () => void; trust?: ForwardingTrust; signal?: AbortSignal;
};

function hasForwardingHeaders(req: IncomingMessage): boolean {
  return Object.keys(req.headers).some((name) =>
    name === "forwarded" || name === "via" || name === "x-real-ip" || name.startsWith("x-forwarded-"));
}

export function toWebRequest(req: IncomingMessage, opts: WebRequestOptions): Request {
  return requestFromNode(req, opts).request;
}

function requestFromNode(req: IncomingMessage, opts: WebRequestOptions): { request: Request; socketClientIp: string } {
  // The scheme is nominal — this process sits behind the operator's proxy and nothing downstream
  // reads it; the HOST half is real and feeds the cookie-auth decision (every asserted host must
  // be allow-listed, so a forged Host can only ever turn cookies off).
  const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;

  // rawHeaders, not .headers: node's parsed object has already folded duplicates (joining some
  // with ", " and cookies with "; "), and Headers.append is the semantically correct fold.
  const headers = new Headers();
  // Undefined means absent. Null means the proof arrived in an unexpected form.
  let webProof: string | null | undefined;
  let directAddress: string | undefined;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!;
    // undici refuses to construct a Request carrying forbidden/invalid header names rather than
    // ignoring them; connection-level headers are the socket's business, not the route table's.
    if (/^(connection|keep-alive|transfer-encoding|upgrade|proxy-connection)$/i.test(name)) continue;
    // Vercel's platform reservation ends at its ingress. Only the authenticated web header
    // below can carry its client address across the managed API hop.
    if (/^x-vercel-/i.test(name)) continue;
    if (name.toLowerCase() === WEB_CLIENT_IP) {
      webProof = webProof === undefined ? req.rawHeaders[i + 1]! : null;
      continue;
    }
    if (opts.clientIpHeader !== undefined && name.toLowerCase() === opts.clientIpHeader) {
      if (opts.trust?.peerTrusted) {
        // A repeated field cannot name a single client, even if both values are identical.
        directAddress = directAddress === undefined ? req.rawHeaders[i + 1]!.trim() : "";
      }
      continue;
    }
    try {
      headers.append(name, req.rawHeaders[i + 1]!);
    } catch {
      /* an unrepresentable header name/value never reaches a handler */
    }
  }
  // THE CLIENT ADDRESS: `clientIp()` reads the LAST `x-forwarded-for` hop. Without `trust` the
  // socket peer is appended, so a typed header buys nothing; but behind a proxy that last hop is
  // the PROXY, and every client then shares one throttle bucket and one audit address. With
  // `trust` a trusted peer's word is taken instead (see {@link forwardFor}). The proxy's own peer
  // ({@link AdapterOptions.proxyPeerHeader}) is read only from a trusted peer and never reaches a
  // handler: a client equal to it is a visitor the proxy believed nobody about.
  let proxyPeer = "";
  if (opts.proxyPeerHeader !== undefined) {
    if (opts.trust?.peerTrusted) proxyPeer = canonicalIp(headers.get(opts.proxyPeerHeader) ?? "");
    headers.delete(opts.proxyPeerHeader);
  }
  const now = Date.now();
  const skew = opts.clientIpHeader ? 60 : 5;
  const webIp = opts.trust?.peerTrusted && opts.clientIpSecret
    ? verifiedClientIp(webProof, opts.clientIpSecret, now, skew)
      || verifiedClientIp(webProof, opts.previousClientIpSecret, now, skew)
    : "";
  const clientIp = webIp || (webProof === undefined && directAddress && !directAddress.includes("%") && isIP(directAddress)
    ? canonicalIp(directAddress)
    : "");
  const socketIp = canonicalIp(req.socket?.remoteAddress ?? "");
  let socketClientIp = clientIp || socketIp;
  if (opts.trust && !opts.trust.peerTrusted && socketIp !== "" &&
      (hasForwardingHeaders(req) || webProof !== undefined)) {
    opts.trust.onNote?.({ kind: "untrusted_forwarder", peer: socketIp });
  }
  if (clientIp !== "") {
    headers.set("x-forwarded-for", clientIp);
  } else if (opts.trust?.peerTrusted && opts.clientIpHeader !== undefined) {
    headers.delete("x-forwarded-for");
    opts.trust.onNote?.({ kind: "no_client_address", peer: socketIp });
  } else if (opts.trust) {
    const client = forwardFor(headers, socketIp, opts.trust);
    if (proxyPeer !== "" && client === proxyPeer) opts.trust.onNote?.({ kind: "proxy_peer_is_client", peer: client });
    // A configured client-address header is the authority for this proxy. If it is
    // missing or invalid, a different forwarding header does not establish identity.
    if (opts.clientIpHeader === undefined && client !== "") socketClientIp = client;
  } else {
    const peer = req.socket?.remoteAddress ?? "";
    if (peer) headers.append("x-forwarded-for", peer);
  }
  const method = req.method ?? "GET";
  const init = { method, headers, ...(opts.signal ? { signal: opts.signal } : {}) };
  // GET/HEAD are ALWAYS body-less here — undici refuses to construct them with one, and
  // `serve()` has already answered 400 + destroyed the connection for the body-carrying form,
  // so this branch only decides the Request shape for a caller that bypassed serve (a test).
  if (method === "GET" || method === "HEAD" || !hasBody(req)) {
    return { request: new Request(url, init), socketClientIp };
  }

  // Point 4's second half: the counting transform behind the declared-length check. It errors
  // the stream (so any in-flight read throws) AND tells the server loop, which answers 413 while
  // the response is still writable and destroys the connection.
  let received = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length;
      if (received > opts.bodyMaxBytes) {
        opts.onTooLarge();
        cb(new BodyTooLargeError());
        return;
      }
      cb(null, chunk);
    },
  });
  req.on("error", (err) => cap.destroy(err));

  // Point 1: the socket's own stream, as a web stream, with the half-duplex marker.
  const body = Readable.toWeb(req.pipe(cap)) as unknown as ReadableStream;
  return { request: new Request(url, { ...init, body, duplex: "half" } as RequestInit), socketClientIp };
}

/** Write one fetch Response onto the node response. Exported for the adapter's own tests. */
export async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  if (res.writableEnded || res.headersSent) {
    // The 413 path already answered (a cap hit while the handler was mid-flight); the handler's
    // eventual response has nowhere to go and its stream must still be released.
    await response.body?.cancel().catch(() => { /* nothing to release */ });
    return;
  }
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    // Point 2: never let the folded iterator view of Set-Cookie reach the wire.
    if (key.toLowerCase() === "set-cookie") return;
    headers[key] = value;
  });
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length > 0) headers["set-cookie"] = setCookies;

  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  try {
    // Point 3: frame-by-frame with backpressure — this is what makes SSE stream.
    await pipeline(Readable.fromWeb(response.body as never), res);
  } catch {
    // The client went away mid-stream (an EventSource reconnect, a closed tab). The socket is
    // dead either way; destroying releases the response reader.
    res.destroy();
  }
}

/**
 * Stand the server up around one handler, with the client address established by the socket and
 * its trusted forwarding configuration. The caller owns `listen()` and
 * shutdown ordering (`apps/server/src/index.ts`: close the listener, then the wake hub, then the
 * pool; `apps/sidecar/src/host-listener.ts`: close the listener before the stdio host and the
 * store).
 */
export function makeHttpServer(
  handle: (req: Request, socketClientIp: string) => Promise<Response>,
  opts: AdapterOptions,
): Server {
  const note = onceEachPeer(opts.onForwardingNote);
  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    if (opts.localLiveness && req.method === "HEAD" && req.url === "/live" &&
      canonicalIp(req.socket.remoteAddress ?? "") === "127.0.0.1" && !hasBody(req)) {
      res.writeHead(204).end();
      return;
    }
    void serve(req, res, handle, opts, note).catch(() => {
      // serve() answers its own failures; this catch only covers a socket that died while we
      // were answering, where there is nothing left to say and nobody left to say it to.
      res.destroy();
    });
  };
  const base = opts.connectionsCheckingIntervalMs !== undefined
    ? { connectionsCheckingInterval: opts.connectionsCheckingIntervalMs }
    : {};
  // `https.createServer` passes its options to BOTH `tls.createServer` and node's http server
  // option store, so `connectionsCheckingInterval` keeps working on the TLS door — the two
  // constructors take the same bag, which is why the branch is this narrow.
  // The TLS door's handshake gets the SAME ceiling as a header, because on that door it IS the
  // header's first half: node's default is 120 s, and `headersTimeout` cannot reach a socket
  // that has not finished negotiating — so without this the bounded door had a 120 s hole in it.
  const handshake = opts.tls && opts.maxConnections !== undefined
    ? { handshakeTimeout: opts.headersTimeoutMs }
    : {};
  const server: Server = opts.tls
    ? createTlsServer({ ...base, ...handshake, key: opts.tls.key, cert: opts.tls.cert }, onRequest)
    : createServer(base, onRequest);
  // Point 4: slow-header and slow-body ceilings. requestTimeout bounds RECEIVING the request,
  // so a long-lived SSE RESPONSE is unaffected.
  server.headersTimeout = opts.headersTimeoutMs;
  server.requestTimeout = opts.requestTimeoutMs;
  // Point 5: the CONNECTION bound and its two counted classes — see {@link AdapterOptions}.
  if (opts.maxConnections !== undefined) server.maxConnections = opts.maxConnections;
  const refused = opts.onSocketRefused;
  if (refused !== undefined) {
    server.on("drop", () => refused("bound"));
    // Both classes of "no complete request in time" land on `clientError`: the http one from the
    // header ceiling, and — on the TLS door — the handshake one, which `tls.Server` forwards here
    // rather than destroying once a listener exists.
    server.on("clientError", (err: NodeJS.ErrnoException, socket: Socket) => {
      const code = err.code ?? "";
      if (code === "ERR_HTTP_REQUEST_TIMEOUT" || code === "ERR_TLS_HANDSHAKE_TIMEOUT") {
        refused("header_timeout");
      }
      const wire = clientErrorWire(code);
      if (wire !== null && !socket.destroyed && socket.writable && socket.bytesWritten === 0) {
        socket.end(wire);
        return;
      }
      socket.destroy();
    });
  }
  return server;
}

/** How many (kind, peer) notes one server says; past it a spray of new peers says nothing new. */
const NOTED_PEERS_MAX = 256;

function onceEachPeer(say?: (note: ForwardingNote) => void): ((note: ForwardingNote) => void) | undefined {
  if (!say) return undefined;
  const said = new Set<string>();
  let warnedUntrusted = false;
  return (note) => {
    if (note.kind === "untrusted_forwarder") {
      if (warnedUntrusted) return;
      warnedUntrusted = true;
      say(note);
      return;
    }
    const key = `${note.kind} ${note.peer}`;
    if (said.has(key) || said.size >= NOTED_PEERS_MAX) return;
    said.add(key);
    say(note);
  };
}

async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  handle: (req: Request, socketClientIp: string) => Promise<Response>,
  opts: AdapterOptions,
  note?: (n: ForwardingNote) => void,
): Promise<void> {
  // A GET/HEAD that DECLARES a body is refused outright, connection destroyed. Nothing on this
  // API reads one, and the alternative was a measured bypass of the byte cap: the old adapter
  // built body-less Requests for GET/HEAD without consuming the wire body, and node's own
  // keep-alive dump then read-and-discarded a chunked body UNCOUNTED — an anonymous client
  // could stream to /hello until requestTimeout, past every limit this file owns. Refusing is
  // strictly better than counting here: a capped GET body would still be work nobody asked for.
  const method = (req.method ?? "GET").toUpperCase();
  if ((method === "GET" || method === "HEAD") && hasBody(req)) {
    res.writeHead(400, REFUSED_HEADERS);
    res.end(BODY_NOT_ALLOWED);
    res.destroy();
    return;
  }

  // Point 4's first half: a DECLARED length over the cap is refused before a byte is read.
  const declared = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > opts.bodyMaxBytes) {
    res.writeHead(413, REFUSED_HEADERS);
    res.end(TOO_LARGE_BODY);
    res.destroy();
    return;
  }

  // THE CLIENT'S LEAVE: a socket that closes before the answer is written aborts the request's
  // signal, so a route still working for nobody stops (a question to a geocoder, a held stream).
  // Armed before the one wait below, so a leave during the peer's lookup is not missed either.
  const left = new AbortController();
  res.once("close", () => { if (!res.writableFinished) left.abort(); });

  // The peer's verdict is the one async step (a configured name may need resolving), taken here
  // so `toWebRequest` stays synchronous for its tests.
  let trust: ForwardingTrust | undefined;
  if (opts.trustedProxies) {
    const peer = canonicalIp(req.socket?.remoteAddress ?? "");
    trust = { proxies: opts.trustedProxies, peerTrusted: await opts.trustedProxies.trustsPeer(peer, true) };
    if (note) trust.onNote = note;
  }

  let tooLarge = false;
  const { request: webReq, socketClientIp } = requestFromNode(req, {
    ...(trust ? { trust } : {}),
    ...(opts.proxyPeerHeader !== undefined ? { proxyPeerHeader: opts.proxyPeerHeader } : {}),
    ...(opts.clientIpSecret !== undefined ? { clientIpSecret: opts.clientIpSecret } : {}),
    ...(opts.previousClientIpSecret !== undefined ? { previousClientIpSecret: opts.previousClientIpSecret } : {}),
    ...(opts.clientIpHeader !== undefined ? { clientIpHeader: opts.clientIpHeader } : {}),
    signal: left.signal,
    bodyMaxBytes: opts.bodyMaxBytes,
    onTooLarge: () => {
      tooLarge = true;
      if (!res.headersSent) {
        res.writeHead(413, REFUSED_HEADERS);
        res.end(TOO_LARGE_BODY);
      }
      // A client mid-way through an over-cap upload must not keep feeding the socket.
      res.destroy();
    },
  });

  // Platform probes may arrive without client metadata. Keep the normal handler's health verdict.
  if (opts.clientIpHeader && trust?.peerTrusted && !webReq.headers.has("x-forwarded-for")
      && !((webReq.method === "GET" || webReq.method === "HEAD")
        && ["/health", "/live"].includes(new URL(webReq.url).pathname))) {
    res.writeHead(503, REFUSED_HEADERS);
    res.end(JSON.stringify({ error: { code: "client_unavailable", message: "Cannot verify this network." } }));
    return;
  }
  const response = await handle(webReq, socketClientIp);
  if (tooLarge) {
    await response.body?.cancel().catch(() => { /* released */ });
    return;
  }
  const shutdown = opts.eventStreamShutdown;
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!shutdown || mediaType !== "text/event-stream") {
    return writeWebResponse(res, response);
  }

  // The route already closes its stream on request abort. The writer can then finish
  // the HTTP response normally, including the final chunk.
  const finish = () => left.abort();
  if (shutdown.aborted) finish();
  else shutdown.addEventListener("abort", finish, { once: true });
  try {
    await writeWebResponse(res, response);
  } finally {
    shutdown.removeEventListener("abort", finish);
  }
}
