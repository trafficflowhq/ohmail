import { createHash } from "node:crypto";

/** jsdom has no SubtleCrypto. Keep the digest deterministic within React's test updates. */
export function installInviteLinkDigest(): () => void {
  const previous = Object.getOwnPropertyDescriptor(crypto, "subtle");
  Object.defineProperty(crypto, "subtle", {
    configurable: true,
    value: {
      digest: async (_algorithm: string, bytes: Uint8Array) =>
        Uint8Array.from(createHash("sha256").update(bytes).digest()).buffer,
    },
  });
  return () => {
    if (previous) Object.defineProperty(crypto, "subtle", previous);
    else Reflect.deleteProperty(crypto, "subtle");
  };
}
