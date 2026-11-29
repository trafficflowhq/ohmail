import { useRef, type MouseEvent } from "react";

const SEND_REPEAT_MS = 500;
const SEND_REPEAT_SLOP = 6;

export function useSendRepeatGuard(replying: boolean) {
  const sendPress = useRef<{ button: HTMLButtonElement; time: number; x: number; y: number } | null>(null);
  return (event: MouseEvent<HTMLDivElement>) => {
    // Keyboard and assistive activations have no pointer click count.
    if (event.detail === 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button || !event.currentTarget.contains(button)) return;
    const at = { button, time: event.timeStamp, x: event.clientX, y: event.clientY };
    const previous = sendPress.current;
    const send = replying && button.matches('[data-id="send"], [data-id="send_done"]');
    // Send can replace its toolbar before the next click. Touch taps can each report detail 1.
    if (
      !send &&
      previous !== null &&
      !previous.button.isConnected &&
      at.time - previous.time <= SEND_REPEAT_MS &&
      Math.hypot(at.x - previous.x, at.y - previous.y) <= SEND_REPEAT_SLOP
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    sendPress.current =
      send && !button.disabled && button.getAttribute("aria-disabled") !== "true" ? at : null;
  };
}
