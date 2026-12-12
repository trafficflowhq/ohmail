import { expect } from "vitest";
import { journey, journeysOf, personWith, signedIn, WEB, type Guard } from "../bench/web.js";
import { say } from "../vocabulary/catalogue.js";
import { PEOPLE } from "../vocabulary/world.js";

export const GUARDS: Guard[] = [{
  title: "The same letter is delivered once from the main window or a detached composer",
  rows: [], surfaces: WEB, needs: [],
}, {
  title: "Drafts raises its detached editor from either Mail window and reopens it after close",
  rows: [], surfaces: WEB, needs: [],
}, {
  title: "The window shortcut moves the focused draft to its own composer",
  rows: [], surfaces: WEB, needs: [],
}];

const demoWindow: Guard = {
  title: "More opens a new window while the draft editor has focus",
  rows: [], surfaces: ["W-d"], needs: [],
};
GUARDS.push(demoWindow);

journeysOf("compose", () => {
  journey(demoWindow, async (bench) => {
    const { person } = await signedIn(bench);
    const subject = "A note for the workshop";
    const body = "Bring the minutes.";
    await person.arrive("ohbox");
    await person.act("press", "rail-compose");
    await person.act("type", "compose-subject", { value: subject });
    await person.act("write", "compose-body", { value: body });
    await person.act("press", "compose-more");
    const composer = await person.openWindow("press", "open-window");
    expect(await composer.holds("compose-subject")).toBe(subject);
    expect(await composer.text("compose-body")).toBe(body);
    await person.gone("compose-subject");
    await composer.closeTab();
  });

  journey(GUARDS[0]!, async (bench) => {
    for (const detached of [false, true]) {
      const { person } = await signedIn(bench);
      const subject = "A note about the garden";
      const body = "The seedlings are ready.";
      await person.arrive("ohbox");
      const observer = await person.tab();
      await observer.arrive("drafts");
      await person.act("press", "rail-compose");
      await person.act("type", "compose-subject", { value: subject });
      await person.act("write", "compose-body", { value: body });
      const named = `${say("drafts.noRecipient", {}, person.lang)}: ${subject}`;
      await observer.see("conversation", { named });
      let composer = person;
      if (detached) {
        await person.act("press", "compose-more");
        composer = await person.openWindow("press", "open-window");
      }
      await composer.see("compose-subject");
      expect(await composer.holds("compose-subject")).toBe(subject);
      expect(await composer.text("compose-body")).toContain(body);
      await composer.act("type", "compose-to", { value: ["ben", "lichtgrat.example"].join("@") });
      const start = bench.heard.length;
      await composer.act("press", "compose-send");
      await observer.until(async () => bench.heard.slice(start).some(({ method, pattern, status }) =>
        method === "POST" && pattern === "/drafts/:id/send" && status === 200), "the server to confirm Send");
      expect(bench.heard.slice(start).filter(({ method, pattern }) => method === "POST" && pattern === "/drafts/:id/send")).toHaveLength(1);
      await observer.gone("conversation", { named: ["ben", "lichtgrat.example"].join("@") + ": " + subject });
      await observer.gone("conversation", { named });
      await composer.closeTab();
    }
  });
  journey(GUARDS[1]!, async (bench) => {
    for (const detached of [false, true]) {
      const { person, named } = await personWith(bench, {
        from: PEOPLE.ben, subject: "Kiln is fixed", pile: "ohbox", unread: false,
      });
      const subject = "Notes for the workshop";
      const revised = "Revised workshop notes";
      const words = "Bring the minutes.";
      const revisedWords = `${words} Include the drawings.`;
      await person.arrive("ohbox");
      let mail = person;
      if (detached) {
        await person.act("contextPress", "conversation", { named });
        mail = await person.openWindowByShortcut();
        await mail.here("ohbox");
      }
      const sender = say("drafts.noRecipient", {}, mail.lang);
      await person.act("press", "rail-compose");
      await person.act("type", "compose-subject", { value: subject });
      await person.act("write", "compose-body", { value: words });
      await person.act("contextPress", "compose-actions");
      const editor = await person.openWindow("press", "open-window");
      await editor.see("compose-subject");
      await mail.arrive("drafts");
      await mail.act("press", "conversation", { named: `${sender}: ${subject}` });
      await mail.until(() => editor.hasFocus(), "the existing draft editor to receive focus", 4_000);
      expect(await editor.text("compose-body")).toBe(words);
      await editor.act("type", "compose-subject", { value: revised });
      await editor.act("keyIn", "compose-body", { value: "ControlOrMeta+A" });
      await editor.act("write", "compose-body", { value: revisedWords });
      await mail.see("conversation", { named: `${sender}: ${revised}` });
      await mail.gone("compose-subject");
      await editor.closeTab();
      await mail.act("press", "conversation", { named: `${sender}: ${revised}` });
      await mail.see("compose-subject");
      expect(await mail.holds("compose-subject")).toBe(revised);
      expect(await mail.text("compose-body")).toBe(revisedWords);
      await mail.gone("conversation", { named: `${sender}: ${subject}` });
      await mail.closeTab();
    }
  });
  journey(GUARDS[2]!, async (bench) => {
    const { person } = await signedIn(bench);
    await person.arrive("ohbox");
    await person.act("press", "rail-compose");
    const subject = "A note for the garden";
    const body = "Bring the seedlings.";
    await person.act("type", "compose-subject", { value: subject });
    await person.act("write", "compose-body", { value: body });
    const composer = await person.openWindowByShortcut("compose-subject");
    expect(await composer.holds("compose-subject")).toBe(subject);
    expect(await composer.text("compose-body")).toBe(body);
    await person.gone("compose-subject");
    await composer.closeTab();
    await person.closeTab();
  });
});
