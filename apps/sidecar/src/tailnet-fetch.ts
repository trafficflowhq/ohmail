import { Resolver } from "node:dns/promises";
import { Agent } from "node:https";
import type { LookupFunction } from "node:net";
import { rootCertificates } from "node:tls";
import { isBlockedAddress, nodeHostResolver, pinnedLookup } from "@trafficflow/core/net";

import { isTailnetOrigin } from "./cloud-origin.js";
import { httpsRequestOf, responseOf } from "./host-pin-probe.js";

/**
 * The connection to a computer named on a tailnet. The system resolver answers first, so Tailscale's
 * DNS and a hosts entry both count. But a name that was ever published with Tailscale Funnel has a
 * public record too, and that address is a relay which accepts the connection and hangs up. Node
 * dials the first address that accepts, so an answer naming the relay beside the computer ended in
 * "Could not reach". Here an address that is not public wins. The certificate is still checked
 * against the name by the ordinary authorities: an address decides where to knock, never who is there.
 */

/** Tailscale's own resolver, the same address on every device that runs it. */
const TAILSCALE_RESOLVER = "100.100.100.100";
const TAILSCALE_RESOLVER_WAIT_MS = 1_500;
/** An idle connection is closed after this long, the platform `fetch`'s own figure. */
const IDLE_CONNECTION_MS = 4_000;

/** Who is asked for a name's addresses. The defaults are the shipped ones; a test hands its own. */
export interface TailnetResolvers {
  system: (host: string) => Promise<string[]>;
  tailscale: (host: string) => Promise<string[]>;
}

const RESOLVERS: TailnetResolvers = {
  system: (host) => nodeHostResolver.resolve(host),
  tailscale: async (host) => {
    const resolver = new Resolver({ timeout: TAILSCALE_RESOLVER_WAIT_MS, tries: 1 });
    resolver.setServers([TAILSCALE_RESOLVER]);
    return resolver.resolve4(host);
  },
};

/** 100.64.0.0/10, the range every tailnet address comes from. */
function isTailnetAddress(address: string): boolean {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(address);
}

/** The addresses to dial: the system's that are not public, else Tailscale's, else the system's answer. */
export async function tailnetAddresses(host: string, ask: TailnetResolvers = RESOLVERS): Promise<string[]> {
  const system = await ask.system(host).catch((err: unknown) => ({ err }));
  const own = Array.isArray(system) ? system.filter(isBlockedAddress) : [];
  if (own.length > 0) return own;
  const tailnet = (await ask.tailscale(host).catch(() => [])).filter(isTailnetAddress);
  if (tailnet.length > 0) return tailnet;
  if (Array.isArray(system)) return system;
  throw system.err;
}

/**
 * A `fetch` for that computer. The public authorities Node ships decide who it is, named here because
 * the process may trust more: one a person installed for their own server must not vouch for a paired
 * computer. `trust.ca` is a test's authority in their place.
 */
export function createTailnetFetch(
  ask: TailnetResolvers = RESOLVERS, trust: { ca: string | readonly string[] } = { ca: rootCertificates },
): typeof fetch {
  const lookup: LookupFunction = (host, options, callback) => {
    tailnetAddresses(host, ask).then(
      (addresses) => { pinnedLookup(addresses)(host, options, callback); },
      (err: NodeJS.ErrnoException) => { callback(err, ""); },
    );
  };
  const connections = new Agent({ keepAlive: true, timeout: IDLE_CONNECTION_MS, lookup, ca: [trust.ca].flat() as string[] });
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    responseOf(await httpsRequestOf(input, init)(connections));
}

/** The transport for a paired computer without a pin: the one above for a tailnet name. */
export function doorFetch(origin: string): typeof fetch {
  return isTailnetOrigin(origin) ? createTailnetFetch() : fetch;
}
