import { expect } from "vitest";
import { paneGuards, paneJourneys, openPane } from "../bench/panes.js";
import { EVERY_WEB, WEB, sharedPreferences, journey, journeysOf, signedIn, type Guard } from "../bench/web.js";

const PANE = paneGuards("settings-general");
export const GUARDS: Guard[] = [
  ...PANE,
  { title: "Choosing the dark theme leaves Dark as the pressed choice", rows: [], surfaces: EVERY_WEB, needs: [] },
  { title: "The language row offers both languages, and one is checked", rows: [], surfaces: EVERY_WEB, needs: [] },
  { title: "A reader can change the theme from the rail and return to the saved choice", rows: [], surfaces: WEB, needs: [] },
  { title: "Two browsers share tags, conversation order and folders after reconnecting", rows: [], surfaces: ["W-s"], needs: [],
    tolerates: [/^console: Failed to load resource: net::ERR_INTERNET_DISCONNECTED$/] },
];

journeysOf("settings-general", () => {
  paneJourneys("settings-general", PANE, "theme");
  journey(GUARDS[PANE.length]!, async (b) => {
    const { person } = await openPane(b, "settings-general", "theme");
    await person.act("press", "theme-dark");
    await person.until(async () => (await person.spoken("theme-dark")).pressed === "true", "Dark to be the pressed theme");
    expect((await person.spoken("theme-light")).pressed).toBe("false");
  });
  journey(GUARDS[PANE.length + 1]!, async (b) => {
    const { person } = await openPane(b, "settings-general", "language");
    expect((await person.spoken("language-en")).checked).toBe(String(person.lang === "en"));
    expect((await person.spoken("language-de")).checked).toBe(String(person.lang === "de"));
  });
  journey(GUARDS[PANE.length + 2]!, async (b) => {
    const { person } = await signedIn(b);
    await person.arrive("ohbox");
    const open = async () => {
      await person.act("press", "rail-settings");
      await person.act("press", "menu-settings-general");
      await person.here("settings-general");
    };
    await open();
    await person.act("press", "theme-dark");
    await person.until(async () => (await person.spoken("theme-dark")).pressed === "true", "the dark theme to be selected");
    await person.act("press", "rail-ohbox");
    await person.here("ohbox");
    await open();
    expect((await person.spoken("theme-dark")).pressed).toBe("true");
  });
});
journeysOf(
  "settings-general",
  () => {
    journey(GUARDS[PANE.length + 3]!, sharedPreferences);
  },
  { calendar: true },
);
