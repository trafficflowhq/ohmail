import type { AccessVerdict, EntitlementsPort } from "@trafficflow/db";

export function meteredPort(): EntitlementsPort {
  const verdict: AccessVerdict = {
    ok: true, limits: { mailboxes: 5, storageBytes: null, canAddMailbox: true, aiEnabled: true },
  };
  const access = async (): Promise<AccessVerdict> => verdict;
  return {
    access, accessOrFault: access,
    spend: async (_a, _b, key) => ({ verdict: "ok", charged: true, attempt: key }),
    release: async () => "settled" as const,
    manageLink: async () => ({ url: "https://plane.ohmail.app/manage?token=t" }),
    releaseAccount: async () => "none",
  };
}
