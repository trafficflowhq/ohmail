import { eq } from "drizzle-orm";
import { accounts } from "./schema-mail.js";
import type { Tx } from "./change-log.js";
import { UNMETERED_ACCESS, type AccessPort } from "./entitlements-port.js";

/** Account settings for managed AI. Missing rows leave dispatch permission unknown. */
export async function readAiSwitch(db: Tx, accountId: string): Promise<boolean | undefined> {
  const [row] = await db.select({ aiEnabled: accounts.aiEnabled }).from(accounts)
    .where(eq(accounts.id, accountId)).limit(1);
  return row?.aiEnabled;
}

/** Hosted dispatch permission from the entitlements service. */
export async function readManagedModelPermission(accountId: string, access: AccessPort): Promise<boolean> {
  const verdict = await access.accessOrFault?.(accountId, { forDispatch: true });
  return verdict !== undefined && verdict !== "fault" && verdict !== UNMETERED_ACCESS && verdict.ok === true
    && (verdict.dispatchAiEnabled ?? verdict.limits.aiEnabled) === true;
}

export async function readManagedModelConsent(db: Tx, accountId: string, access: AccessPort): Promise<boolean> {
  return await readManagedModelPermission(accountId, access) && await readAiSwitch(db, accountId) === true;
}

/**
 * May a model read this account's mail now? The account's own switch answers on every host; a host that meters asks
 * the plan as well. Without a plan to ask, only a switch turned off says no, as the settings screen reads it.
 */
export async function readModelConsent(db: Tx, accountId: string, access: AccessPort | undefined): Promise<boolean> {
  return access ? readManagedModelConsent(db, accountId, access) : (await readAiSwitch(db, accountId)) ?? true;
}

/** A withdrawal drops the work. Callers distinguish it from an unavailable model. */
export class ModelConsentWithdrawn extends Error {
  override readonly name: string = "ModelConsentWithdrawn";
}

/**
 * Needs action stopped a question before it left because its sender was excluded after the run began: a
 * deliberate stop, never a provider fault. A withdrawal for this one letter, so every circuit that passes a
 * withdrawal through untouched passes this one too.
 */
export class NeedsActionSenderExcluded extends ModelConsentWithdrawn {
  override readonly name: string = "NeedsActionSenderExcluded";
}

/** Share one live consent check across a request's participants and provider retries. */
export function modelConsentGate(read: () => boolean | Promise<boolean>, withdrawn = false) {
  const allowed = async (): Promise<boolean> => {
    if (withdrawn) return false;
    try {
      if (await read() !== true) withdrawn = true;
    } catch {
      // An unavailable consent read leaves the request without permission to continue.
      withdrawn = true;
    }
    return !withdrawn;
  };
  return {
    get withdrawn() {
      return withdrawn;
    },
    allowed,
    async beforeDispatch() {
      if (!(await allowed())) throw new ModelConsentWithdrawn();
    },
  };
}
