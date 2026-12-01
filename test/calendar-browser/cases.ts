import { afterAll, beforeAll, describe, it } from "vitest";
import { benchOf, sizeOf } from "../journeys/bench/seam.js";
import { startBench } from "../journeys/bench/web.js";
import { checkMonthViewSwitch, checkPhoneDayDraftHours, createInEveryView } from "./creation.js";
import { checkMidnightAllDayToggle, checkSuggestedEndDate, walkTimedTrips } from "./lifecycle.js";

export function calendarBrowserCases() {
  const setting = benchOf();
  describe.skipIf(setting?.id !== "web" || setting.setting === "W-d")("Calendar in the built web app", () => {
    let bench: Awaited<ReturnType<typeof startBench>>;
    beforeAll(async () => {
      bench = await startBench(
        setting?.setting === "W-m" ? "managed" : "selfhost",
        "calendar",
        { calendar: true },
        sizeOf(),
      );
    }, 900_000);
    afterAll(async () => bench?.stop());

    it("keeps the view and visible dates through every calendar creation entry", async () => {
      await createInEveryView(bench);
      await checkSuggestedEndDate(bench);
      await checkMidnightAllDayToggle(bench);
    }, 180_000);

    it("keeps the scrolled Day hours when saving a draft at phone width", async () => {
      await checkPhoneDayDraftHours(bench);
    });

    it("keeps the selected month when switching from every dated view", async () => {
      await checkMonthViewSwitch(bench);
    });

    it("walks timed trips through edits, gestures, invitations and provider writebacks", async () => {
      await walkTimedTrips(bench);
    }, 240_000);
  });
}
