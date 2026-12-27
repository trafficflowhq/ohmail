/**
 * KEEPING WALK NEWS FROM THE OPEN ITEM WHEN A PENDING ITEM LEAVES: a refresh may drop the row a step came from, and
 * the next step must start from the first id still in the stream — the row shown ahead first, then the open, current
 * or standing one — not fall back to the first row for a step down or nowhere for a step up.
 */
import { describe, expect, it } from "vitest";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { stepOf } from "../../src/stream/keys.js";

function modelOf(
  ids: string[],
  place: { openId: string | null; current: string | null; standingId: string | null },
): StreamModel {
  return {
    items: ids.map((id) => ({ id })),
    stepTo: () => {},
    ...place,
  } as unknown as StreamModel;
}

describe("walking from the open item when a pending item leaves", () => {
  it("steps on from the open item when the row shown ahead is gone", () => {
    const model = modelOf(["a", "b", "d", "e"], { openId: "b", current: "a", standingId: null });
    expect(stepOf(model, 1, "c"), "down from the open item").toBe("d");
    expect(stepOf(model, -1, "c"), "up from the open item").toBe("a");
  });

  it("lets the row shown ahead win over the open item", () => {
    const model = modelOf(["a", "b", "d", "e"], { openId: "b", current: "a", standingId: null });
    expect(stepOf(model, 1, "e"), "down from the last item").toBeNull();
    expect(stepOf(model, -1, "e"), "up from the last item").toBe("d");
  });
});
