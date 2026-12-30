import { addressesOf } from "../correspondent.js";
import { needsActionHost, senderAddressOf } from "../mailbox-address.js";
import { ruleMatchKey } from "../rule-order.js";
import { customMailDomain, DOTLESS_HOSTS, sameSenderKey } from "../sender-check.js";
import type { ScreenerHoldDetail } from "@ohmail/wire";

/** A veto only. Neither a rule nor a move may use this wider key as its target. */
export function screeningAddress(address: string): string {
  const key = ruleMatchKey(address);
  const normalized = senderAddressOf(key) ?? key;
  // sameSenderKey groups whole companies. Keep the individual mailbox on a private domain.
  return customMailDomain(normalized) ? normalized.replace(/\+[^@]*@/u, "@") : sameSenderKey(normalized);
}

export function screeningProtection(rows: readonly (readonly unknown[])[]) {
  const own = new Set<string>();
  const historicalDomains = new Set<string>();
  const spellings = new Map<string, Set<string>>();
  const senders = new Map<string, ScreenerHoldDetail>();
  const domains = new Map<string, ScreenerHoldDetail>();
  for (const [address, fact] of rows) {
    if (typeof address !== "string") continue;
    if (fact === "own" || fact === "historic") {
      historicalDomains.add(address.slice(address.lastIndexOf("@") + 1).toLowerCase());
      if (fact === "own") own.add(screeningAddress(address));
    } else if (fact === "spelling") {
      // Another spelling can be returned or decided between reading the page and filing.
      const key = screeningAddress(address);
      const variants = spellings.get(key) ?? new Set<string>();
      variants.add(address.toLowerCase());
      spellings.set(key, variants);
    } else if (fact === "domain") {
      const domain = customMailDomain("sender@" + needsActionHost(address));
      if (domain) domains.set(domain, "admitted");
    } else if (fact === "returned" || fact === "decided" || fact === "admitted") {
      const key = screeningAddress(address);
      if (fact === "returned" || !senders.has(key)) senders.set(key, fact);
    }
  }
  const reason = (address: string) => {
    const key = screeningAddress(address);
    return senders.get(key) ?? domains.get(customMailDomain(key));
  };
  return {
    reason,
    own,
    historicalDomains,
    spellings: (address: string) => {
      const key = screeningAddress(address);
      return [...new Set([address, key, ...(spellings.get(key) ?? [])])];
    },
  };
}

export function exclusionReason(category: string | null, noAi: boolean): ScreenerHoldDetail | undefined {
  switch (category) {
    case "otp":
      return "code";
    case "password_reset":
      return "reset";
    case "verification":
      return "verification";
    case "security_alert":
      return "security";
    default:
      return noAi || category !== null ? "excluded" : undefined;
  }
}

/** Only a veto on filing. Older recipients must never teach contacts or admit mail. */
export function sentRecipients(senders: readonly string[]) {
  const wanted = new Set(senders.map(screeningAddress));
  const hosts = new Set([...wanted].map((address) => address.slice(address.lastIndexOf("@") + 1)));
  const addresses = new Set<string>();
  const domains = new Set<string>();
  const reason = (sender: string) => {
    const key = screeningAddress(sender);
    return addresses.has(key) ? "correspondent" : domains.has(customMailDomain(key)) ? "domain" : undefined;
  };
  const collect = (to: unknown, cc: unknown) => {
    for (const address of [...addressesOf(to), ...addressesOf(cc)]) {
      const host = address.slice(address.lastIndexOf("@") + 1);
      if (!hosts.has(host) && !DOTLESS_HOSTS.has(host) && /^[a-z0-9.-]+[a-z0-9]$/u.test(host)) continue;
      const key = screeningAddress(address);
      if (wanted.has(key)) addresses.add(key);
      const domain = customMailDomain(key);
      if (domain && hosts.has(domain)) domains.add(domain);
    }
  };
  return { reason, collect };
}
