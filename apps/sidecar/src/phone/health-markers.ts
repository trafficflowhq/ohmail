/**
 * The phone's health route checks its device store. A call to the Postgres schema probe
 * or its follow-up checks indicates a composition error.
 */
export function mailTierMarkers(): never {
  throw new Error(
    "the phone engine carries no Postgres schema markers: mailTierMarkers() was called, and only " +
      "a device store exists here",
  );
}

export async function probePostgres(): Promise<never> {
  return mailTierMarkers();
}

export async function postgresHealthResponse(): Promise<never> {
  return mailTierMarkers();
}

export async function hostHealthDetails() {
  return { entitlements: null, aiPricing: null, pager: {}, staffFaults: {} };
}
