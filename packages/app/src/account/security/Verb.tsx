import { Button } from "@ohmail/ui/base";
import { useText } from "../../text/index.js";
import { nameWith, type Outside } from "../way-out/index.js";

/** A line's verb: a short word under the full name it has today, or the word that says it is on its way. */
export function Verb(p: {
  readonly name: string;
  readonly word: string;
  readonly working: boolean;
  readonly off: boolean;
  readonly press: () => void;
  readonly phone?: boolean;
  readonly outside?: Outside;
}) {
  const t = useText("security");
  return p.working ? (
    <Button kind="two" size="s" disabled>
      {t("working")}
    </Button>
  ) : (
    <Button
      kind={p.phone ? "quiet" : "two"}
      size="s"
      mark={p.outside && "go"}
      label={nameWith(p.name, p.outside)}
      disabled={p.off}
      onPress={p.press}
    >
      {p.word}
    </Button>
  );
}
