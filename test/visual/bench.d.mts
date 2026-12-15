import type { Browser, Page } from "@playwright/test";
export function openPage(
  browser: Browser,
  options: { origin: string; surface: string; width: number; language: string },
  state: string,
): Promise<{ page: Page; unknown: Set<string> }>;
export function start(surface: string): Promise<{ origin: string; close: () => void }>;
