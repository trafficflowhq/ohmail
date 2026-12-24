import { useSettingsStamp } from "@ohmail/app-logic/consent";
import { useEffect, useSyncExternalStore } from "react";
import { createFeed } from "../../host/feed.js";
import type { AiDoor } from "./model.js";
import { useAiSummary } from "./summary.js";

/** The account's own switch and whether its server has a model; `null` while either is not known. */
interface AiChoice {
  readonly enabled: boolean | null;
  readonly model: boolean | null;
}

export type AiChoiceDoor = Pick<AiDoor, "read" | "set" | "model">;

/** One door for the Settings menu's line and the page: what either reads or writes, both say. */
export function aiChoiceOver(door: AiChoiceDoor) {
  const feed = createFeed<AiChoice>({ enabled: null, model: null });
  const begun: Record<keyof AiChoice, number> = { enabled: 0, model: 0 };
  const written: Record<keyof AiChoice, number> = { enabled: 0, model: 0 };
  const learn = async <K extends keyof AiChoice>(
    key: K,
    answer: Promise<AiChoice[K]>,
    isSet = false,
  ): Promise<AiChoice[K]> => {
    let mine = ++begun[key];
    const value = await answer;
    // A set takes its number again once answered: it is newer than every read begun before it.
    if (isSet) mine = ++begun[key];
    if (typeof value === "boolean" && written[key] < mine) {
      written[key] = mine;
      if (feed.read()[key] !== value) feed.set({ ...feed.read(), [key]: value });
    }
    return value;
  };
  const wire = {
    read: () => learn("enabled", door.read()),
    set: (next: boolean) => learn("enabled", door.set(next), true),
    model: () => learn("model", door.model()),
  } as AiChoiceDoor;
  let asking = false;
  return {
    door: wire,
    now: feed.read,
    subscribe: feed.subscribe,
    /** A read that fails leaves the line as it was. */
    refresh() {
      if (asking) return;
      asking = true;
      void Promise.allSettled([wire.read(), wire.model()]).then(() => {
        asking = false;
      });
    },
  };
}

const NONE_READ: AiChoice = { enabled: null, model: null };
const readNone = () => NONE_READ;
const tellNobody = () => () => undefined;

/** The AI entry's value from the account's own switch, read as the menu opens and again when the settings moved. */
export function useAiChoiceSummary(choice: ReturnType<typeof aiChoiceOver> | null) {
  const { enabled, model } = useSyncExternalStore(
    choice?.subscribe ?? tellNobody,
    choice?.now ?? readNone,
    readNone,
  );
  const stamp = useSettingsStamp();
  useEffect(() => choice?.refresh(), [choice, stamp]);
  return useAiSummary(enabled, model);
}
