"use client";

import { createContext, useContext } from "react";

export const PublicSessionClaim = createContext<() => boolean>(() => true);

/** Ask the host whether the public door might already have a session to resume. */
export function usePublicSessionClaim(): () => boolean {
  return useContext(PublicSessionClaim);
}
