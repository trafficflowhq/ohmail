// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { BodyNode } from "../src/BodyText";
import { buildRichNodes } from "../src/MessageBody";

/** Walk one detached fragment exactly as the walker sees a sanitized document. */
function walk(html: string): BodyNode[] | null {
  const host = document.createElement("div");
  host.innerHTML = html;
  return buildRichNodes(host, new Set<string>());
}

/** The one table the walk produced. */
function table(html: string): Extract<BodyNode, { kind: "table" }> | null {
  return walk(html)?.find((n): n is Extract<BodyNode, { kind: "table" }> => n.kind === "table") ?? null;
}

describe("a station kept under its own row group", () => {
  it("resolves a zero row span to the rows left in that group", () => {
    const t = table(
      `<table><tbody><tr><th rowspan="0">Zurich</th><td>08</td></tr>` +
        `<tr><td>09</td></tr></tbody><tbody><tr><td>Bern</td><td>10</td></tr></tbody></table>`,
    );
    expect(t).not.toBeNull();
    expect(t!.rows).toHaveLength(3);
    // Zurich holds the two rows of its group; the next group's row stays its own.
    expect(t!.rows[0]!.cells[0]!.rowSpan).toBe(2);
    expect(t!.rows[1]!.cells[0]!.rowSpan).toBe(1);
  });

  it("keeps an explicit row span and reads a zero column span as one", () => {
    const t = table(
      `<table><tbody><tr><th rowspan="2" colspan="0">Zurich</th><td>08</td></tr><tr><td>09</td></tr></tbody></table>`,
    );
    expect(t).not.toBeNull();
    expect(t!.rows[0]!.cells[0]!.rowSpan).toBe(2);
    expect(t!.rows[0]!.cells[0]!.colSpan).toBe(1);
  });
});