import { describe, expect, it } from "vitest";
import type { EventFormItem, EventFormRow } from "@ohmail/ui/calendar";
import { startDraft } from "../../src/calendar/event-draft.js";
import { whenRows } from "../../src/calendar/when-rows.js";
import type { Text } from "../../src/text/index.js";

const translate = ((key: string) => key) as Text;

function slots(): Extract<EventFormItem, { kind: "slot" }>[] {
  const rows: EventFormRow[] = whenRows({
    draft: startDraft("2026-12-25", 480),
    today: "2026-12-25",
    change: () => {},
    t: translate,
    locale: "en",
    menu: null,
    open: () => {},
    zone: "UTC",
    changeStart: () => {},
    openTime: () => {},
    timeKey: () => {},
    timeZone: "UTC",
  });
  return rows
    .flatMap((row) => row.items)
    .filter((item): item is Extract<EventFormItem, { kind: "slot" }> => item.kind === "slot");
}

describe("the time zone choice announces as a dialog", () => {
  it("gives the time zone slot a dialog popup, closed", () => {
    const zone = slots().find((slot) => slot.label === "create.timeZone");
    expect(zone?.popup).toBe("dialog");
    expect(zone?.expanded).toBe(false);
  });

  it("keeps the start date a closed dialog slot", () => {
    const date = slots().find((slot) => slot.label === "create.date");
    expect(date?.popup).toBe("dialog");
    expect(date?.expanded).toBe(false);
  });
});
