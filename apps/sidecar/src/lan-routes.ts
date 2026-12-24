import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { jsonResponse, type Route } from "@trafficflow/api/local";

/**
 * The one route the LAN ceremony needs — which addresses this computer could serve on
 * (`GET /local/lan/candidates`, the IPv4 addresses of real interfaces). The rule is "an explicit
 * second bind to a CHOSEN interface, never `0.0.0.0` blindly", so the window must OFFER the choice,
 * and the process that owns the sockets can enumerate them (`os.networkInterfaces()`). Window-only,
 * stdio door only — mounted beside `localAiRoutes`, never in `desktopHostRoutes`, so a paired device
 * cannot enumerate the host's interfaces — and mounted UNARMED, since the ceremony offers LAN before
 * host mode exists. Filtered: internal/non-IPv4 (loopback is the host door's bind), 169.254/16
 * link-local, and 100.64/10 (Tailscale's CGNAT, where the real HTTPS path already exists).
 */

/** One offerable interface address. */
export interface LanCandidate {
  address: string;
  /** The interface's own name (`en0`, `eth0`, `Wi-Fi`) — the operator's handle on "which one". */
  name: string;
}

/** Is this IPv4 address in 100.64.0.0/10 — the CGNAT range Tailscale uses? */
function isCgnat(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return a === 100 && b !== undefined && b >= 64 && b <= 127;
}

/** Is this one of the two addresses Tailscale gives a computer, the IPv4 one or the IPv6 one? */
function isTailnetAddress(address: string): boolean {
  return address.toLowerCase().startsWith("fd7a:115c:a1e0:") || isCgnat(address);
}

/** The addresses this machine could serve same-network access on, filtered as the header says. */
export function lanCandidates(
  interfaces: () => ReturnType<typeof networkInterfaces> = networkInterfaces,
): LanCandidate[] {
  const out: LanCandidate[] = [];
  for (const [name, list] of Object.entries(interfaces())) {
    for (const iface of list ?? []) {
      if (iface.internal || iface.family !== "IPv4") continue;
      if (iface.address.startsWith("169.254.") || isCgnat(iface.address)) continue;
      out.push({ address: iface.address, name });
    }
  }
  return out;
}

/** Long enough for Windows, which tries a refused port again for about two seconds. */
const ACCEPT_WAIT_MS = 5000;
/** A program that listens accepts at once. For an address whose silence decides nothing. */
const GLANCE_MS = 1000;

/**
 * Does something on this computer accept a connection at one of its own addresses? Only a refused
 * connection says that nothing does; `null` is every other failure, which says neither.
 */
export function accepts(
  address: string, port: number, waitMs = ACCEPT_WAIT_MS, dial: typeof connect = connect,
): Promise<boolean | null> {
  return new Promise((resolve) => {
    const socket = dial({ host: address, port });
    const answer = (open: boolean | null): void => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(waitMs, () => answer(null));
    socket.once("connect", () => answer(true));
    socket.once("error", (err: NodeJS.ErrnoException) => answer(err.code === "ECONNREFUSED" ? false : null));
  });
}

/**
 * Is a program on this computer reachable by its Tailscale addresses on `port`, without Tailscale
 * publishing anything there? A publication on that port would take its place for every other device,
 * and Tailscale's own state does not say. Only this computer's own addresses are ever asked.
 *
 * The IPv4 address decides where there is one: a Mac answers there and stays silent at its own
 * Tailscale IPv6 address, whether or not anything listens. The IPv6 one can still say that a program
 * does. With no Tailscale address on this computer, or no clear answer at the one that decides, it
 * is `null`: nobody can tell, which is not free.
 */
export async function listensOnTailnet(
  port: number,
  interfaces: () => ReturnType<typeof networkInterfaces> = networkInterfaces,
  asks: (address: string, port: number, waitMs?: number) => Promise<boolean | null> = accepts,
): Promise<boolean | null> {
  const own = Object.values(interfaces()).flatMap((list) => list ?? [])
    .map((iface) => iface.address).filter(isTailnetAddress);
  const v4 = own.filter(isCgnat);
  const deciding = v4.length > 0 ? v4 : own;
  const [decided, glanced] = await Promise.all([
    Promise.all(deciding.map((address) => asks(address, port))),
    Promise.all(own.filter((address) => !deciding.includes(address)).map((address) => asks(address, port, GLANCE_MS))),
  ]);
  if ([...decided, ...glanced].includes(true)) return true;
  return decided.length > 0 && decided.every((open) => open === false) ? false : null;
}

/**
 * The routes the host ceremony needs. `candidates` is closed over nothing — the answer is the
 * machine's, read fresh per request. `pin` is closed over a THUNK, not a value, so the window always
 * reads the identity the engine actually holds; a captured value would let a route mounted before the
 * identity resolved answer `null` for the life of the process. The fingerprint is not a secret (a
 * public key's hash is public — anything completing a handshake learns it), so the route protects
 * nothing by being narrow; it is narrow anyway for `candidates`' reason — `desktopHostRoutes` is what
 * a paired device reaches, and adding anything it does not need is how that surface grows one
 * reasonable-looking route at a time. `listens` is the shell's question before it publishes: it may
 * open no socket itself.
 */
export function localLanRoutes(fingerprint: () => string | null): Route[] {
  return [
    {
      method: "GET",
      pattern: "/local/lan/candidates",
      relay: false,  /* served by this engine; never forwarded */
      cost: "read",
      handler: async () => jsonResponse({ items: lanCandidates() }, { status: 200 }),
    },
    {
      method: "GET",
      pattern: "/local/lan/pin",
      relay: false,  /* served by this engine; never forwarded */
      cost: "read",
      // `null` is the honest answer in three different states — same-network access was never
      // turned on, it was refused at config, or its key could not be established — and the
      // window renders the same thing for all three: no pairing link for this address. Which of
      // the three it is is `lanState`'s to say, and it says it in one sentence.
      handler: async () => jsonResponse({ fingerprint: fingerprint() }, { status: 200 }),
    },
    {
      method: "GET",
      pattern: "/local/lan/listens",
      relay: false,  /* served by this engine; never forwarded */
      cost: "read",
      handler: async (req) => {
        const port = Number(new URL(req.url).searchParams.get("port"));
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          return jsonResponse({ error: { code: "invalid_request", message: "a port between 1 and 65535" } }, { status: 400 });
        }
        return jsonResponse({ listens: await listensOnTailnet(port) }, { status: 200 });
      },
    },
  ];
}
