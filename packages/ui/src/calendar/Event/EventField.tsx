import type { ChangeEvent, ReactNode, Ref } from "react";
import type { EventFormItem } from "./EventForm.js";
import { TimeField } from "./TimeField.js";

export function eventField(
  it: Extract<EventFormItem, { kind: "time" | "text" | "notes" }>,
  key: number,
): ReactNode {
  switch (it.kind) {
    case "time": {
      const { kind: _kind, ...field } = it;
      return <TimeField key={key} {...field} />;
    }
    case "text":
      return (
        <input
          key={key}
          ref={it.ref}
          className="oh-control oh-evform-field"
          type="text"
          spellCheck={false}
          placeholder={it.placeholder}
          aria-label={it.label}
          {...(it.suggests ?? {
            autoComplete: "off",
            value: it.value,
            onChange: (e: ChangeEvent<HTMLInputElement>) => it.onChange?.(e.target.value),
          })}
        />
      );
    case "notes":
      return (
        <textarea
          key={key}
          ref={it.ref}
          className="oh-control oh-evform-field"
          data-kind="notes"
          rows={2}
          spellCheck={false}
          value={it.value}
          placeholder={it.placeholder}
          aria-label={it.label}
          onChange={(e) => it.onChange?.(e.target.value)}
        />
      );
  }
}
