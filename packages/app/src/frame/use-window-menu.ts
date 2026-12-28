import { useState } from "react";

/** Menu target pair that folds away while its window is gone, and opens again only on a fresh press. */
export function useWindowMenu<T>(available: boolean) {
  const [target, setTarget] = useState<T | null>(null);
  /* A target that outlives its window is dropped here, so restoring the window cannot bring it back. */
  if (target !== null && !available) setTarget(null);
  return [target, setTarget] as const;
}
