/**
 * The two shapes an approval link carries. The page reads them on the server too, so nothing here
 * touches the browser: `approval-return.ts` opens this browser's storage as it loads.
 */

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isApprovalId(value: string): boolean {
  return ID_RE.test(value);
}

export const isApprovalLaunch = (value: unknown): value is string =>
  typeof value === "string" && /^\d{13}\.[0-9a-f]{32}$/.test(value);
