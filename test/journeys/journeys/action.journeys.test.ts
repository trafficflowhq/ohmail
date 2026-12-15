import { expect } from "vitest";
import { openPane } from "../bench/panes.js";
import { WEB, journey, journeysOf, type Guard } from "../bench/web.js";

export const GUARDS: Guard[] = [
  { title: "Action stays out of the rail until it is turned on", rows: [], surfaces: WEB, needs: [] },
];

journeysOf("action", () => {
  journey(GUARDS[0]!, async (b) => {
    const { person } = await openPane(b, "settings-needs-action", "action-switch");
    expect((await person.spoken("action-switch")).checked).toBe("false");
    await person.arrive("ohbox");
    await person.see("rail-screener");
    await person.gone("rail-action");
  });
});
