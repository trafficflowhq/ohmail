import { MemoryMirrorStore, MutationRejectedError } from "@ohmail/client-engine";
import { calendarPortOf } from "@ohmail/app-logic/calendar";
import type { World } from "../../packages/app/test/states/calrest-world.js";

export async function withWeeklyOutbox(world: World): Promise<World> {
  const store = new MemoryMirrorStore();
  for (const type of ["calendar_connection", "calendar", "calendar_event"]) {
    for (const { entity } of world.engine.store.entries<{ id: string }>(type))
      await store.putLocal(type, entity.id, entity);
  }
  const engine = Object.assign(world.engine, { store });
  let index = 0;
  let count = 0;
  let advance = 0;
  const unavailable = async (): Promise<never> => {
    throw new Error("Unexpected retry");
  };
  const port = calendarPortOf({
    engine,
    online: window,
    clock: { now: () => Date.now() + advance, uuid: () => String(++index) },
    settings: world.port.settings,
    held: world.port.held,
    load: "none",
    transport: {
      retryCalendarWrite: unavailable,
      dismissCalendarWrite: unavailable,
      async writeCalendar(act, key) {
        if (act.kind !== "calendar_event_delete" || act.scope.kind !== "occurrence")
          throw new Error("Wrong scope");
        if (!navigator.onLine) {
          document.body.dataset.queued = act.scope.at;
          throw new MutationRejectedError("Offline", { retryable: true });
        }
        const record = world.port.events()[0]!.record;
        document.body.dataset.delivered = String(++count);
        return {
          answer: {
            write: { id: key, key, state: "applied", reason: null },
            events: [
              {
                ...record,
                repeat: {
                  ...record.repeat!,
                  excluded: [
                    {
                      kind: "date",
                      value: new Date(Number(act.scope.at)).toISOString().slice(0, 10).replaceAll("-", ""),
                    },
                  ],
                },
              },
            ],
          },
          seq: 1,
        };
      },
    },
  });
  port.activate();
  window.addEventListener("advance", () => {
    advance += 10000;
    port.resumeWrites();
  });
  return { ...world, engine, port };
}
