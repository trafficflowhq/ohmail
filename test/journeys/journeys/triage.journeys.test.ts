import { EVERY_WEB, journey, journeysOf, signedIn, type Guard } from "../bench/web.js";

export const GUARDS: Guard[] = [
  {
    title: "Later, Parked and Resurface are each their own list under their own name, and the rail moves between them",
    rows: [],
    surfaces: EVERY_WEB,
    needs: [],
  },
];

journeysOf("triage", () => {
  journey(GUARDS[0]!, async (b) => {
    const { person } = await signedIn(b);
    await person.arrive("triage");
    await person.see("pile-later");
    await person.act("press", "rail-set-aside");
    await person.see("pile-parked");
    await person.act("press", "rail-resurface");
    await person.see("pile-resurface");
    await person.act("press", "rail-reply-later");
    await person.see("pile-later");
  });
});
