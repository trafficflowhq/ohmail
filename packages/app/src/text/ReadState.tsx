import { useText } from "./index.js";

/** A letter's read state as one hidden word, so a row whose only sign is the dot also says it to a screen reader. */
export function ReadState({ unread }: { unread: boolean }) {
  const ohbox = useText("ohbox");
  return <span className="oh-vh">{ohbox(unread ? "row.unread" : "row.read")}</span>;
}
