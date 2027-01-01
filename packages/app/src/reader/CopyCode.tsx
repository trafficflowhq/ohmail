import { useEffect, useState } from "react";
import { Button } from "@ohmail/ui/base";
import { useText } from "../text/index.js";

/** A code as letters write it: one run of digits, or equal groups of three or four with a space or a dash between. */
const CODE =
  /\b(?:\d{3}(?:[ \u00a0\u202f\u2011\u2013-]\d{3}){1,2}|\d{4}[ \u00a0\u202f\u2011\u2013-]\d{4}|\d{4,8})\b/g;
/** The shapes only a code has. Telephone and order numbers and a span of years are written in the other groups too. */
const PLAIN = /^(?:\d{4,8}|\d{3}[ \u00a0\u202f]\d{3})$/;
/** More follows in the same breath: what was found is a part of something longer. */
const GOES_ON = /^(?:[ \u00a0\u202f]\d{3}|[\u2011-][\da-z]|\u2013\d)/i;
/** A length of time or an hour behind the last group: that group is not the code's. */
const TIMED = /^[ \u00a0\u202f](?:s|sec|sek|min|seconds?|sekunden|minutes?|minuten|uhr)\b/i;

/** Prefer the labelled value. Never guess between two different codes, copy a part of one, or parse a PIN as a number. */
function verificationCode(text: string): string | null {
  const labelled = new Set<string>();
  const isolated = new Set<string>();
  for (const match of text.matchAll(CODE)) {
    const before = text.slice(Math.max(0, match.index - 48), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 48);
    const value = match[0].replace(/\D/g, "");
    // A run of five digits and more is whole by itself: a number behind it is another one, unless it is a group as long.
    const next = /^\s(\d+)/.exec(after)?.[1];
    const whole = /^\d{5,}$/.test(match[0]) && next !== undefined && next.length !== value.length;
    if (GOES_ON.test(after) && !whole) continue;
    if (value !== match[0] && TIMED.test(after)) continue;
    const plain = PLAIN.test(match[0]);
    if (/(?:code|pin|otp)(?:\s+(?:is|ist|lautet))?[\s:–-]*$/i.test(before)) labelled.add(value);
    if (plain && /(?:^|\n)[ \t]*$/.test(before) && /^[ \t]*(?:[.!]?\s*$|\n)/.test(after)) isolated.add(value);
    if (
      plain ? /^\s+(?:is|ist)\b/i.test(after) : /^\s+(?:is|ist)\b[^.\n]{0,30}(?:code|pin|otp)\b/i.test(after)
    )
      labelled.add(value);
  }
  const values = labelled.size ? labelled : isolated;
  return values.size === 1 ? [...values][0]! : null;
}

export function CopyCode({ text, copy }: { text: string; copy: (text: string) => Promise<boolean> }) {
  const code = verificationCode(text);
  const t = useText("reader");
  const [result, setResult] = useState<boolean | null>(null);
  useEffect(() => {
    if (result === null) return;
    const timer = setTimeout(() => setResult(null), 1800);
    return () => clearTimeout(timer);
  }, [result]);
  if (!code) return null;
  return (
    <>
      {" "}
      <Button kind="quiet" size="s" onPress={() => void copy(code).then(setResult, () => setResult(false))}>
        {result ? t("head.copied") : t("head.copyCode")}
      </Button>
      <span role="status" className={result ? "oh-vh" : undefined}>
        {result === false ? t("head.copyCodeFailed") : result ? t("head.copied") : null}
      </span>
    </>
  );
}
