import { expect } from "vitest";
import { calendarDayMenu, WEB, journey, journeysOf, signedIn, type Guard } from "../bench/web.js";

export const GUARDS: Guard[] = [
  { title: "The Day event menu opens by pointer and keyboard", rows: [], surfaces: WEB, needs: [] },
  { title: "Calendar opens from Mail and lets the person return to the Ohbox", rows: [], surfaces: WEB, needs: [] },
  { title: "A Month opened directly keeps its visible weeks when adding an event", rows: [], surfaces: WEB, needs: [] },
  { title: "A new calendar event saves in the current Month", rows: [], surfaces: WEB, needs: [] },
  { title: "A timed event draft shows a date and time for each end", rows: [], surfaces: WEB, needs: [] },
];

journeysOf("calendar", () => {
  journey(GUARDS[0]!, async (b) => {
    const { account, person } = await signedIn(b);
    const title = "Ceramics workshop";
    const fixture = await account.planter.plantCalendarInvitation(title);
    await person.follow(`${b.origin}/#/cal/day/${fixture.date}`);
    await calendarDayMenu(person, title, b.size === "compact");
  });

  journey(GUARDS[1]!, async (b) => {
    const { person } = await signedIn(b);
    await person.arrive("ohbox");
    await person.act("press", "switch-calendar");
    await person.here("calendar");
    await person.act("press", "switch-mail");
    await person.here("ohbox");
  });

  journey(GUARDS[2]!, async (b) => {
    const { account, person } = await signedIn(b);
    const { date } = await account.planter.plantCalendarInvitation("Ceramics workshop");
    await person.follow(b.origin + "/#/cal/month/" + date);
    await person.here("calendar");
    await person.see("calendar-month");
    const before = await person.spoken("calendar-month");
    await person.act("press", "calendar-new");
    await person.see("calendar-draft");
    expect(await person.spoken("calendar-month")).toEqual(before);
    await person.act("press", "calendar-discard");
    await person.gone("calendar-draft");
    expect(await person.spoken("calendar-month")).toEqual(before);
  });

  journey(GUARDS[3]!, async (b) => {
    const { account, person } = await signedIn(b);
    const { date } = await account.planter.plantCalendarInvitation("Ceramics workshop");
    await person.follow(b.origin + "/#/cal/month/" + date);
    await person.here("calendar");
    const before = await person.spoken("calendar-month");
    expect(before.pressed === "true" || before.current === "page").toBe(true);
    await person.act("press", "calendar-new");
    await person.act("type", "calendar-draft-title", { value: "Calendar check-in" });
    await person.act("press", "calendar-add");
    await person.gone("calendar-draft");
    expect(await person.spoken("calendar-month")).toEqual(before);
  });

  journey(GUARDS[4]!, async (b) => {
    const { account, person } = await signedIn(b);
    const { date } = await account.planter.plantCalendarInvitation("Ceramics workshop");
    await person.follow(b.origin + "/#/cal/day/" + date);
    await person.see("calendar-day-hours");
    await person.act("press", "calendar-new");
    await person.act("type", "calendar-draft-title", { value: "Weekend rail trip" });
    await person.see("calendar-draft-start-date");
    await person.see("calendar-draft-start-time");
    await person.see("calendar-draft-end-date");
    await person.see("calendar-draft-end-time");
    await person.act("press", "calendar-discard");
    await person.gone("calendar-draft");
  });
});
