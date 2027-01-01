import { useLayoutEffect, useRef, useState } from "react";
import { useEventTitle } from "../use-event-title.js";

/** Beside the card's buttons as long as its words fit there; with one too long for that room it stands under them. */
export function EventHeading({ title, beside }: { title: string; beside: boolean }) {
  const { ref, wording, longest, width } = useEventTitle(title);
  const [under, setUnder] = useState(false);
  const buttons = useRef(0);
  useLayoutEffect(() => {
    const words = ref.current;
    const head = words?.parentElement?.parentElement;
    const view = head?.ownerDocument.defaultView;
    if (!beside || !words || !head || !view || longest === 0) return setUnder(false);
    const box = view.getComputedStyle(head);
    const room =
      Number.parseFloat(box.width) - Number.parseFloat(box.paddingLeft) - Number.parseFloat(box.paddingRight);
    if (!under) buttons.current = room - Number.parseFloat(view.getComputedStyle(words).width);
    setUnder(longest > room - buttons.current);
  }, [ref, beside, longest, width, under]);
  return (
    <h3
      className="oh-text oh-display oh-ecard-title"
      data-under={under ? "" : undefined}
      aria-label={wording === title ? undefined : title}
    >
      <span ref={ref} className="oh-ecard-title-words">
        {wording}
      </span>
    </h3>
  );
}
