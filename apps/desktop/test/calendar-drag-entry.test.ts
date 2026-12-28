import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A calendar file dragged over the primary window must be accepted while it hovers, so the
 * browser delivers the drop. Files are protected during dragover, so the acceptance looks at
 * the item list only, never at bytes.
 */

const helpers = import.meta.glob("../src/calendar-drag.ts");

function cancelableDrag(items: { kind: string; type: string }[]): Event {
  const event = new Event("dragover", { cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { items } });
  return event;
}

async function loadHelpers(): Promise<{ acceptCalendarDrag: (event: Event) => void }> {
  const load = helpers["../src/calendar-drag.ts"] as
    | (() => Promise<{ acceptCalendarDrag: (event: Event) => void; isCalendarType: (type: string) => boolean }>)
    | undefined;
  expect(load, "calendar-drag module exists").toBeTypeOf("function");
  return await load!();
}

describe("a calendar file dragged over the window", () => {
  it("the primary window registers the dragover acceptance next to the drop", () => {
    const main = readFileSync(resolve(process.cwd(), "apps/desktop/src/main.tsx"), "utf8");
    expect(main.match(/^[^\n]*addEventListener\("dragover", acceptCalendarDrag\);$/gm) ?? []).toHaveLength(1);
    expect(main).toMatch(/^if \(!secondary\) window\.addEventListener\("dragover", acceptCalendarDrag\);$/m);
    expect(main).toMatch(/^import \{ acceptCalendarDrag, isCalendarType \} from "\.\/calendar-drag\.js";$/m);
    expect(main).toContain("isCalendarType(file.type)");
  });

  it("cancels a dragover whose items carry a calendar file, with no files on the transfer", async () => {
    const { acceptCalendarDrag } = await loadHelpers();
    const plain = cancelableDrag([{ kind: "file", type: "text/calendar" }]);
    acceptCalendarDrag(plain);
    expect(plain.defaultPrevented).toBe(true);

    const withCharset = cancelableDrag([{ kind: "file", type: "Text/Calendar;charset=utf-8" }]);
    acceptCalendarDrag(withCharset);
    expect(withCharset.defaultPrevented).toBe(true);
  });

  it("leaves a link drag and other file types alone", async () => {
    const { acceptCalendarDrag } = await loadHelpers();
    const link = cancelableDrag([{ kind: "string", type: "text/uri-list" }]);
    acceptCalendarDrag(link);
    expect(link.defaultPrevented).toBe(false);

    const picture = cancelableDrag([{ kind: "file", type: "image/png" }]);
    acceptCalendarDrag(picture);
    expect(picture.defaultPrevented).toBe(false);
  });
});