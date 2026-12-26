import { useState, type RefObject } from "react";
import { needsActionExclusionOf } from "@ohmail/app-logic/action";
import { AddPanel } from "@ohmail/ui/mail";
import { useText } from "../../text/index.js";
import { SCREENER_NAMESPACE } from "../screener/namespace.js";

/** A sender to leave out, written at the page's foot: a whole address or a domain, and nothing else. */
export function ExcludeSender({
  busy,
  exclude,
  field,
}: {
  readonly busy: boolean;
  readonly exclude: (value: string, after: () => void) => void;
  readonly field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
}) {
  const t = useText(SCREENER_NAMESPACE);
  const [typed, setTyped] = useState("");
  const [invalid, setInvalid] = useState(false);
  const add = () => {
    const value = typed.trim();
    if (!value || busy) return;
    if (needsActionExclusionOf(value) === null) {
      setInvalid(true);
      return;
    }
    // Clear only if the field still holds what was submitted; a next sender typed meanwhile stays.
    exclude(value, () => setTyped((current) => (current === typed ? "" : current)));
  };
  return (
    <AddPanel
      label={t("needsAction.add")}
      placeholder={t("needsAction.addPlaceholder")}
      value={typed}
      refusal={invalid ? t("needsAction.invalidSender") : undefined}
      onChange={(value) => {
        setTyped(value);
        setInvalid(false);
      }}
      name="needs-action-exclude"
      maxLength={254}
      ref={field}
      add={{ label: t("needsAction.addAction"), disabled: busy || !typed.trim(), onPress: add }}
    />
  );
}
