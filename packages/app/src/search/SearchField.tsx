/**
 * SEARCH'S FIELD: the kit's find field, named Search, in no form and with no name, so what is typed is asked by the
 * app and never kept by the browser. The frame says when a press asks for the keys (`search-focus.ts`); a mouse finds them here at once. Enter asks the whole
 * mailbox at once (the arrows, Enter on a result and Escape are the list's own keys in the registry). The time the search took
 * stands at its end. A person set stands before the words as one control that lets them go, and so does Backspace
 * in an empty field; what is typed then searches their mail.
 */
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { chordMatches } from "@ohmail/app-logic/keys";
import { FindField } from "@ohmail/ui/base";
import { useText } from "../text/index.js";
import { useSearchFocus } from "../frame/commands.js";
import { useSignal } from "../frame/feeds.js";

export function SearchField({
  model,
  onType,
  onEnter,
  named,
  focusOnMount,
}: {
  model: SearchListModel;
  focusOnMount: boolean;
  onType: (q: string) => void;
  /** The person set, as their control names them (their address where another of the name is known); null for none. */
  named: string | null;
  /** Enter: the question asked at once, or the person a `from:` or `to:` being typed names first. True when the press
      is done with that, so the key is swallowed and the registry's Enter binding does not also run. */
  onEnter: () => boolean;
}) {
  const t = useText("search");
  const { boxRef, person } = model;
  const focusInitially = useRef(focusOnMount);
  const feed = useSearchFocus();
  const request = useSignal(feed);
  useLayoutEffect(() => {
    const first = focusInitially.current;
    focusInitially.current = false;
    /* One request is one focus: taken once, a request never raises the keyboard on a later mount. */
    const fresh = feed.read() === request ? request : null;
    if (!first && fresh === null) return;
    const box = boxRef.current;
    if (!box) return;
    if (fresh !== null) feed.set(null);
    box.focus({ preventScroll: true });
    if (first || fresh?.select) box.select();
  }, [boxRef, feed, request]);
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    /* keyCode 229: some input methods report neither isComposing, yet still own the key. */
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    /* A held Enter asks once: its repeats are not new questions. */
    if (chordMatches("Enter", event.nativeEvent)) {
      /* A picked person or words only now asked swallow the key: the registry skips prevented events, so its Enter
         binding cannot also open a result of the question before in the same press. */
      if (!event.repeat && onEnter()) event.preventDefault();
    } else if (
      chordMatches("Backspace", event.nativeEvent) &&
      person !== null &&
      event.currentTarget.value === ""
    ) {
      event.preventDefault();
      /* A held Backspace drops the person once: its repeats are not new wishes. */
      if (!event.repeat) model.setPerson(null);
    }
  };
  /* Only the measured wait speaks here; the device pass's own time is not a mailbox result's wait. */
  const ms = model.headMs ?? 0;
  const took = (model.text !== "" || model.narrowed) && ms > 0 ? t("scopeServerMs", { ms }) : undefined;
  const name = person === null ? null : named;
  return (
    <FindField
      ref={boxRef}
      label={t("aria")}
      placeholder={person === null ? t("placeholder") : t("inTheirMail")}
      value={model.query}
      onChange={onType}
      onComposingChange={(q) => model.type(q)}
      onKeyDown={keys}
      took={took}
      chip={
        person === null || name === null
          ? undefined
          : {
              label: name,
              person: { name: person.name ?? person.address, address: person.address },
              remove: t("removePerson", { name }),
              onRemove: () => {
                model.setPerson(null);
                boxRef.current?.focus();
              },
            }
      }
      /* The clear control leaves with the words: the caret goes back in the field, never to the page. */
      clear={{
        label: t("clear"),
        onPress: () => {
          model.type("");
          boxRef.current?.focus();
        },
      }}
    />
  );
}
