/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

/* The form's machine is beside the point: only which completion the retry ends the form through is measured. */
const captured = vi.hoisted(() => ({ onDone: null as null | ((outcome: unknown) => void) }));
vi.mock("../../../src/mailboxes/connect/use-machine.js", () => ({
  useMachine: (input: { onDone: (outcome: unknown) => void }) => {
    captured.onDone = input.onDone;
    return {};
  },
}));

import { useNamedMachine } from "../../../src/mailboxes/connect/name-left.js";

afterEach(cleanup);

type Input = Parameters<typeof useNamedMachine>[0];
type Facts = Parameters<typeof useNamedMachine>[1];
type Answer = { ok: true; value: null } | { ok: false; refusal: { code: string | null } };
const KEPT = "the name the server kept";
const ENDED = { kind: "connected", mailboxId: "one", address: null, created: true };

function deferring() {
  let settle: (value: Answer) => void = () => {};
  const edit = vi.fn(() => new Promise<Answer>((resolve) => (settle = resolve)));
  return { edit, settle: (value: Answer) => settle(value) };
}

function open(edit: (id: string, patch: unknown) => Promise<Answer>) {
  const onDone = vi.fn();
  const input = { door: { edit }, onDone } as unknown as Input;
  const view = renderHook(() => useNamedMachine(input, {} as Facts));
  act(() => {
    captured.onDone?.({ ...ENDED, nameLeft: KEPT });
  });
  return { ...view, onDone };
}

it("leaving the form during the retry means no completion arrives after", async () => {
  const { edit, settle } = deferring();
  const { result, unmount, onDone } = open(edit);
  act(() => result.current.nameLeft?.retry());
  unmount();
  await act(async () => settle({ ok: true, value: null }));
  expect(onDone).not.toHaveBeenCalled();
});

it("a replacement completion wins: only the newest one ends the form", async () => {
  const { edit, settle } = deferring();
  const first = vi.fn();
  const replacement = vi.fn();
  const view = renderHook(
    ({ done }: { done: Input["onDone"] }) =>
      useNamedMachine({ door: { edit }, onDone: done } as unknown as Input, {} as Facts),
    { initialProps: { done: first } },
  );
  act(() => {
    captured.onDone?.({ ...ENDED, nameLeft: KEPT });
  });
  act(() => view.result.current.nameLeft?.retry());
  view.rerender({ done: replacement });
  await act(async () => settle({ ok: true, value: null }));
  expect(first).not.toHaveBeenCalled();
  expect(replacement).toHaveBeenCalledTimes(1);
  expect(replacement).toHaveBeenCalledWith(ENDED);
  expect(view.result.current.nameLeft).toBeNull();
});

it("success while the original completion is still mounted ends the form once", async () => {
  const { edit, settle } = deferring();
  const { result, onDone } = open(edit);
  act(() => result.current.nameLeft?.retry());
  await act(async () => settle({ ok: true, value: null }));
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onDone).toHaveBeenCalledWith(ENDED);
  expect(result.current.nameLeft).toBeNull();
});
