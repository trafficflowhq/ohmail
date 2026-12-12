import { EVERY_WEB, WEB, journey, journeysOf, personWith, type Guard } from "../bench/web.js";
import { PEOPLE } from "../vocabulary/world.js";

export const GUARDS: Guard[] = [
  { title: "Park moves the open conversation from the Ohbox into Parked", rows: [], surfaces: WEB, needs: [] },
  { title: "Undo after deleting an open conversation brings it back to the Ohbox", rows: [], surfaces: EVERY_WEB, needs: [] },
];

const LETTER = { from: PEOPLE.ben, subject: "Kiln is fixed", pile: "ohbox", unread: false } as const;

journeysOf("reader", () => {
  journey(GUARDS[0]!, async (b) => {
    const { person, named } = await personWith(b, LETTER);
    await person.arrive("ohbox");
    await person.act("press", "conversation", { named });
    await person.act("press", "reader-later-group");
    await person.act("press", "park-item");
    await person.gone("conversation", { named });
    await person.act("press", "rail-set-aside");
    await person.see("conversation", { named });
  });

  journey(GUARDS[1]!, async (b) => {
    const { person, row, named } = await personWith(b, LETTER);
    await person.arrive("ohbox");
    await person.act("press", "conversation", { named });
    await person.see("reader-subject", { named: row.subject });
    await person.act("press", "more");
    await person.act("press", "delete-letter");
    await person.act("press", "confirm-trash");
    await person.gone("reader-subject", { named: row.subject });
    await person.gone("conversation", { named });
    await person.act("press", "undo");
    await person.see("conversation", { named });
  });
});
