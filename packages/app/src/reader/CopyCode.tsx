import { useEffect, useState } from "react";
import { Button } from "@ohmail/ui/base";
import { useText } from "../text/index.js";

/** Prefer the labelled value. Never guess between two different codes or parse a PIN as a number. */
function verificationCode(text: string): string | null {
  const labelled = new Set<string>();
  const isolated = new Set<string>();
  for (const match of text.matchAll(/\b(?:\d{3}[ \u00a0\u202f]\d{3}|\d{4,8})\b/g)) {
    const before = text.slice(Math.max(0, match.index - 48), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 48);
    const value = match[0].replace(/\s/g, "");
    if (/(?:code|pin|otp)(?:\s+(?:is|ist|lautet))?[\s:–-]*$/i.test(before)) labelled.add(value);
    if (/(?:^|\n)[ \t]*$/.test(before) && /^[ \t]*(?:[.!]?\s*$|\n)/.test(after)) isolated.add(value);
    if (/^\s+(?:is|ist)\b/i.test(after)) labelled.add(value);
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
