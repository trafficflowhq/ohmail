import { TextNotKept } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";
import "./column.css";

/** One note over the text that survived a damaged letter: the words that are left stand below it. */
export function DamageNote() {
  const tb = useText("body");
  return (
    <div className="rd-damaged">
      <TextNotKept kind="refused" warn={tb("damaged")} />
    </div>
  );
}
