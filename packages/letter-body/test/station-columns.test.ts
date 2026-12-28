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

/** The row spans of every cell, row by row. */
function rowSpans(t: Extract<BodyNode, { kind: "table" }> | null): number[][] {
  return (t?.rows ?? []).map((r) => r.cells.map((c) => c.rowSpan));
}

const TWO_GROUPS =
  `<table><tbody><tr><th rowspan="{N}">Zurich</th><td>08</td></tr>` +
  `<tr><td>09</td></tr></tbody><tbody><tr><td>Bern</td><td>10</td></tr></tbody></table>`;

describe("a station stays under its own heading", () => {
  it("clips a row span that reaches past its row group", () => {
    const t = table(TWO_GROUPS.replace("{N}", "3"));
    expect(t).not.toBeNull();
    expect(t!.rows).toHaveLength(3);
    // Zurich holds only its group's two rows; Bern keeps the first cell of row three.
    expect(rowSpans(t)).toEqual([[2, 1], [1], [1, 1]]);
  });

  it("leaves a row span that already fits its group alone", () => {
    const t = table(TWO_GROUPS.replace("{N}", "2"));
    expect(t).not.toBeNull();
    expect(t!.rows).toHaveLength(3);
    expect(rowSpans(t)).toEqual([[2, 1], [1], [1, 1]]);
  });
});