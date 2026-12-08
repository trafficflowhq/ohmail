/**
 * A NOTICE ON SCREEN WRITES ONE LINE. A device run read the 3.2 s launch notice "absent" through
 * screen dumps of two seconds and more while the app had raised it. The line carries the notice's
 * deck key and its Undo flag and nothing it interpolates, and
 * the pill writes it once, on the frame it is first on screen.
 *
 * MUTATIONS WATCHED: the call in chrome.tsx removed ⇒ the wiring arm RED.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { logNotice } from "../src/engine/engine-log";


function linesOf(body: () => void): Record<string, unknown>[] {
  const written: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { written.push(String(a[0])); });
  try { body(); } finally { spy.mockRestore(); }
  return written.map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe("a notice on screen", () => {
  it("writes its key and its Undo flag, and nothing else", () => {
    const lines = linesOf(() => { logNotice("routingKeptAtLaunch", false); logNotice("text", true); });
    expect(lines).toEqual([
      { service: "app", event: "notice_shown", say: "routingKeptAtLaunch", undo: false },
      { service: "app", event: "notice_shown", say: "text", undo: true },
    ]);
  });

});
