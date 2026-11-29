import { expect } from "vitest";
import { journey, journeysOf, signedIn, WEB, type Guard } from "../bench/web.js";
import { say } from "../vocabulary/catalogue.js";
import { PEOPLE } from "../vocabulary/world.js";

export const GUARDS: Guard[] = [{
  title: "Calendar visibility changes reach the other window from the main or detached Calendar",
  rows: [], surfaces: WEB, needs: [],
}, {
  title: "The window shortcut opens the active product from main and detached windows",
  rows: [], surfaces: WEB, needs: [],
}, {
  title: "Only the event started from a letter uses its title and guest suggestions",
  rows: [], surfaces: WEB, needs: [],
}, {
  title: "The window shortcut opens the focused letter from the Calendar Agenda",
  rows: [], surfaces: WEB, needs: [],
}];

journeysOf("calendar", () => {
  journey(GUARDS[0]!, async (bench) => {
    for (const detached of [false, true]) {
      const account = await bench.account();
      await account.planter.plantCalendarInvitation("The ceramics workshop");
      const person = await bench.person({ account });
      await person.arrive("ohbox");
      let actor = person;
      const observer = await person.tab();
      if (detached) {
        await person.act("contextPress", "switch-calendar");
        actor = await person.openWindow("press", "open-window");
      } else {
        await person.act("press", "switch-calendar");
      }
      if (detached) {
        await person.act("contextPress", "switch-mail");
        const mail = await person.openWindow("press", "open-window");
        await mail.here("ohbox");
        await mail.closeTab();
      }
      await observer.arrive("calendar");
      const found = { named: say("calsettings.accounts.show", { name: "Studio" }, actor.lang) };
      for (const calendar of [actor, observer]) {
        await calendar.here("calendar");
        await calendar.act("press", "calendar-shelf");
        expect((await calendar.spoken("calendar-visibility", found)).checked).toBe("true");
      }
      await actor.act("press", "calendar-visibility", found);
      await observer.until(async () => (await observer.spoken("calendar-visibility", found)).checked === "false",
        "Calendar to hide the calendar in the other window", 5_000);
      await actor.closeTab();
    }
  });
  journey(GUARDS[1]!, async (bench) => {
    for (const detached of [false, true]) {
      const { person } = await signedIn(bench);
      await person.arrive("ohbox");
      let actor = person;
      if (detached) {
        await person.act("contextPress", "switch-mail");
        actor = await person.openWindow("press", "open-window");
        await actor.here("ohbox");
      }
      await actor.act("contextPress", "switch-calendar");
      const mail = await actor.openWindowByShortcut();
      await mail.here("ohbox");
      await mail.closeTab();
      await actor.act("press", "switch-calendar");
      await actor.here("calendar");
      await actor.act("contextPress", "switch-mail");
      const calendar = await actor.openWindowByShortcut();
      await calendar.here("calendar");
      await calendar.closeTab();
      await actor.closeTab();
    }
  });
  journey(GUARDS[2]!, async (bench) => {
    for (const detached of [false, true]) {
      const account = await bench.account();
      const subject = "The workshop plans";
      await account.planter.plant({ conversations: [{ from: PEOPLE.ben, subject, pile: "ohbox", unread: false }] });
      await account.planter.plantCalendarInvitation("A studio event");
      const person = await bench.person({ account });
      await person.arrive("ohbox");
      const row = { named: `${PEOPLE.ben.name}: ${subject}` };
      const reader = detached ? await person.openWindow("doublePress", "conversation", row) : person;
      if (!detached) await reader.act("press", "conversation", row);
      await reader.see("reader-subject", { named: subject });
      await reader.act("press", "more");
      const calendar = detached ? await reader.openWindow("press", "add-letter-to-calendar") : reader;
      if (!detached) await reader.act("press", "add-letter-to-calendar");
      await calendar.here("calendar");
      await calendar.until(async () => (await calendar.holds("calendar-event-title")) === subject,
        "the event started from the letter to carry its title", 6_000);
      const guest = { args: { name: PEOPLE.ben.name } };
      await calendar.see("calendar-invite-from-letter", guest);
      await calendar.act("press", "calendar-close-event");
      await calendar.gone("calendar-event-title");
      if (!detached) await calendar.act("press", "switch-calendar");
      await calendar.act("press", "calendar-new-event");
      await calendar.until(async () => (await calendar.holds("calendar-event-title")) === "",
        "a fresh event to have an empty title", 3_000);
      await calendar.gone("calendar-invite-from-letter", guest);
      if (detached) {
        await reader.act("press", "more");
        const fromLetter = await reader.openWindow("press", "add-letter-to-calendar");
        await fromLetter.until(async () => (await fromLetter.holds("calendar-event-title")) === subject,
          "the next event started from the letter to carry its title", 6_000);
        await fromLetter.closeTab();
        expect(await calendar.holds("calendar-event-title")).toBe("");
      }
      await calendar.closeTab();
    }
  });
  journey(GUARDS[3]!, async (bench) => {
    const account = await bench.account();
    await account.planter.plantCalendarInvitation("A studio event");
    const subject = "Answer after the workshop";
    await account.planter.plant({ conversations: [{
      from: PEOPLE.ben, subject, pile: "ohbox", triage: "reply_later", unread: false,
    }] });
    const calendar = await bench.person({ account });
    await calendar.arrive("calendar");
    await calendar.follow(bench.origin + "/#/cal/agenda");
    const reader = await calendar.openWindowByShortcut("agenda-letter", { sender: PEOPLE.ben.name, named: subject });
    await reader.see("reader-subject", { named: subject });
    expect(await reader.offered("rail")).toBe(false);
    await reader.closeTab();
    await calendar.closeTab();
  });
});
