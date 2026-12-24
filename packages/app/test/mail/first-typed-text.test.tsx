/** @vitest-environment jsdom */
/**
 * THE FIRST THING DONE ON A PAGE STAYS WHERE IT WAS PUT. The launch watches for a person's first action, to leave them
 * alone with setup from then on. Text that arrives without a key (a password manager, dictation, a paste from a menu)
 * is such an action, and a browser may draw between two listeners of one event: a draw there puts a field's old text
 * back, and the field never hears what was typed.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { FrameSurface } from "../../src/frame/FrameRoot.js";
import { useLaunchInterrupted } from "../../src/mail/ground/first-run-owed.js";

afterEach(cleanup);

const ATTRIBUTES = {} as Parameters<typeof FrameSurface>[0]["attributes"];

function Letter() {
  const interrupted = useLaunchInterrupted("compose");
  const [to, setTo] = useState("");
  return (
    <>
      <input aria-label="To" value={to} onChange={(event) => setTo(event.target.value)} />
      <output>{interrupted ? "left alone" : "waiting"}</output>
    </>
  );
}

function Page() {
  const drawn = useRef<HTMLDivElement | null>(null);
  return (
    <FrameSurface drawn={drawn} attributes={ATTRIBUTES}>
      <Letter />
    </FrameSurface>
  );
}

it("keeps an address that is the first thing put in, and still leaves the person alone", async () => {
  render(<Page />);
  /* The browser's own draw, between the app's listener and the field's. */
  const draw = (): void => flushSync(() => {});
  document.addEventListener("input", draw, true);
  onTestFinished(() => document.removeEventListener("input", draw, true));

  fireEvent.input(screen.getByRole("textbox", { name: "To" }), { target: { value: "ben@example.invalid" } });

  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "To" }).value).toBe("ben@example.invalid");
  await vi.waitFor(() => expect(screen.getByText("left alone")).toBeTruthy());
});
