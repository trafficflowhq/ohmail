import { useId, useLayoutEffect, useState } from "react";
import { Menu } from "../../base/index.js";
import { Icon } from "../../icons/Icon.js";
import "./blocked-images.css";

export interface BlockedImagesProps {
  /** What was kept out of the letter, in two words: "Tracker blocked", "Images blocked". */
  caption: string;
  /** The one sentence a press opens. */
  sentence: string;
  describe?: boolean;
  pictures?: { label: string; onPress: () => void };
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}

/** What was kept out of a letter, shown as one shield in the message's head; the sentence only when asked. */
export function BlockedImages({
  caption,
  sentence,
  describe,
  pictures,
  open,
  onOpen,
  onClose,
}: BlockedImagesProps) {
  const description = useId();
  const [chip, setChip] = useState<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (!describe || !chip) return;
    const doc = chip.ownerDocument;
    // The description is addressable by the chip without becoming part of the reader’s body.
    const note = doc.createElement("span");
    note.id = description;
    note.setAttribute("role", "tooltip");
    note.hidden = true;
    note.textContent = sentence;
    doc.body.append(note);
    return () => note.remove();
  }, [chip, describe, description, sentence]);
  return (
    <>
      <button
        ref={setChip}
        type="button"
        className="oh-control oh-blocked"
        aria-label={caption}
        aria-description={open || (describe && chip) ? undefined : sentence}
        data-tip={sentence}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={!open && describe && chip ? description : undefined}
        onClick={onOpen}
      >
        <Icon name="shield" size={16} />
      </button>
      <Menu
        open={open && chip !== null}
        onClose={onClose}
        anchor={chip ?? undefined}
        label={caption}
        describedBy={`${description}-note`}
        kind="card"
        right
        anchored
      >
        <p id={`${description}-note`} className="oh-text oh-blocked-said" role="note">
          {sentence}
        </p>
        {pictures ? (
          <button
            type="button"
            className="oh-control oh-menu-item"
            onClick={() => {
              onClose();
              pictures.onPress();
            }}
          >
            <Icon name="image" size={20} />
            <span className="oh-menu-word">{pictures.label}</span>
          </button>
        ) : null}
      </Menu>
    </>
  );
}
