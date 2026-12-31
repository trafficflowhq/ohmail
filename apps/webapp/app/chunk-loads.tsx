"use client";

import { useEffect, type ReactNode } from "react";
import { buildReplaced } from "./build-replaced";
import { mountShellCache } from "./shell-cache";
import { ChunkLoadContext } from "@ohmail/app/frame";

export const page = { reload: (): void => { window.location.reload(); } };
const remedy = { replaced: buildReplaced, reload: () => page.reload() };

const pairedRemedy = { ...remedy, replaced: (cause: unknown) => buildReplaced(cause, true) };

export function BrowserChunkLoads({ children, web = false, paired = false }: {
  children: ReactNode; web?: boolean; paired?: boolean;
}) {
  useEffect(() => web ? mountShellCache() : undefined, [web]);
  return <ChunkLoadContext.Provider value={paired ? pairedRemedy : remedy}>{children}</ChunkLoadContext.Provider>;
}
