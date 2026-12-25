import type { Locator, Page } from "@playwright/test";

export interface Match {
  selector: string;
  includes?: string;
  hidden?: boolean;
  value?: string;
  attribute?: [string, string];
}

export function measurePress(
  target: Locator,
  perform: () => Promise<void>,
  effect: Match[][],
  timeoutMs: number,
  eventType: "pointerdown" | "keydown",
): Promise<{ ms: number | null; why?: string; inputMs?: number; presentedMs?: number }>;

export function measureScroll(
  page: Page,
  scroller: Locator,
  options: { screens: number; timeoutMs: number },
): Promise<{
  reached?: boolean;
  firstMoveMs?: number | null;
  frameCount?: number;
  maxFrameMs?: number | null;
}>;
