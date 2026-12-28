import { describe, expect, it } from "vitest";

/**
 * Dropping an invite a mail client attached must be accepted while it hovers: the shared rule
 * counts text/calendar AND application/ics, and a string drag stays alone.
 */

const helpers = import.meta.glob("../src/calendar-drag.ts");

function cancelableDrag(items: { kind: string; type: string; name?: string }[]): Event {
  const event = new Event("dragover", { cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { items } });
  return event;
}

async function loadHelpers(): Promise<{ acceptCalendarDrag: (event: DragEvent) => void }> {
  const load = helpers["../src/calendar-drag.ts"] as
    | (() => Promise<{ acceptCalendarDrag: (event: DragEvent) => void }>)
    | undefined;
  expect(load, "calendar-drag module exists").toBeTypeOf("function");
  return await load!();
}

describe("a calendar file item dropped on the window", () => {
  it("accepts application/ics, whatever its case", async () => {
    const { acceptCalendarDrag } = await loadHelpers();
    const lower = cancelableDrag([{ kind: "file", type: "application/ics", name: "invite.ics" }]);
    acceptCalendarDrag(lower as DragEvent);
    expect(lower.defaultPrevented).toBe(true);

    const upper = cancelableDrag([{ kind: "file", type: "Application/ICS", name: "invite.ics" }]);
    acceptCalendarDrag(upper as DragEvent);
    expect(upper.defaultPrevented).toBe(true);
  });

  it("leaves a string item with an ics type uncanceled", async () => {
    const { acceptCalendarDrag } = await loadHelpers();
    const link = cancelableDrag([{ kind: "string", type: "application/ics" }]);
    acceptCalendarDrag(link as DragEvent);
    expect(link.defaultPrevented).toBe(false);
  });
});