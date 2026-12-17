import type { ReactNode } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { Icon } from "@ohmail/ui/base";
import type { MessageHeadProps } from "@ohmail/ui/mail";
import type { Text } from "../text/index.js";

/** The head's mark for a letter the sender flagged as sensitive. */
export function protectionMark(
  sensitivity: EngineMessage["sensitivity"],
  t: Text,
  codeAction?: ReactNode,
): NonNullable<MessageHeadProps["marks"]>[number] | null {
  if (!sensitivity?.sensitive) return null;
  const key = `head.sensitivity.${sensitivity.category ?? "unknown"}`;
  const label = t.has(key) ? t(key) : t("head.sensitivity.unknown");
  return {
    text: label,
    content: (
      <>
        <Icon name="shield" size={16} /> {label}
        {codeAction}
      </>
    ),
  };
}
