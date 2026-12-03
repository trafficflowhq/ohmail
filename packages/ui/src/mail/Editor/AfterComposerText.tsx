import { createContext, useContext, useState, type ReactNode } from "react";

const Slot = createContext<{
  target: HTMLSpanElement | null;
  setTarget: (target: HTMLSpanElement | null) => void;
} | null>(null);

/** Around a composer's editor: what the app's editor says of its text has a place under it. */
export function AfterComposerTextSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLSpanElement | null>(null);
  return <Slot.Provider value={{ target, setTarget }}>{children}</Slot.Provider>;
}

/** The place itself: the end of the line under the text. */
export function AfterComposerTextTarget() {
  const slot = useContext(Slot);
  return <span ref={slot?.setTarget} className="oh-composer-after-text" />;
}

/** The slot under the editor's text: undefined outside a composer, null until it stands. */
export function useAfterComposerTextTarget(): HTMLSpanElement | null | undefined {
  const slot = useContext(Slot);
  return slot === null ? undefined : slot.target;
}
