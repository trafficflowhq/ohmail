import { useEffect, useMemo, useRef, type RefObject } from "react";

type Factor = "code" | "recovery" | "passkey";

/**
 * A sign-in code on its way, and whether its box still holds it; the code itself is not kept. Once it is refused, a
 * code that was judged wrong, or an authenticator's, which has run out by the next try, takes the keys with all of it
 * chosen: the next one, typed or pasted, stands in its place and not behind it, and a slip in a long recovery code can
 * still be put right. Whoever is already typing the next one, or has turned to another way, is left alone.
 */
export function useSentCode(field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>) {
  const held = useRef(false);
  return useMemo(
    () => ({
      sent(): void {
        held.current = true;
      },
      /** The box was typed in, or the person left it. */
      touched(): void {
        held.current = false;
      },
      /** The answer to the code that was sent. */
      refused(factor: Factor, word: string): void {
        if (!held.current) return;
        held.current = false;
        if (factor !== "code" && word !== "bad_code" && word !== "bad_recovery") return;
        field.current?.focus();
        field.current?.select();
      },
    }),
    [field],
  );
}

/** The same, where the page hears the answer as the refusal it draws. */
export function useSentCodeAnswered(
  field: RefObject<HTMLInputElement | null>,
  factor: Factor,
  word: string | null,
) {
  const sentCode = useSentCode(field);
  useEffect(() => {
    if (word !== null) sentCode.refused(factor, word);
  }, [word, factor, sentCode]);
  return sentCode;
}
