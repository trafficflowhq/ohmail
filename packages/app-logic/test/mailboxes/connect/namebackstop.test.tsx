/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

/* The form's machine is beside the point: only the hook's holding of the outcome is measured. */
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

function open(edit: (id: string, patch: unknown) => Promise<Answer>) {
  const onDone = vi.fn();
  const input = { door: { edit }, onDone } as unknown as Input;
  const view = renderHook(() => useNamedMachine(input, {} as Facts));
  act(() => {
    captured.onDone?.({ ...ENDED, nameLeft: KEPT });
  });
  return { ...view, onDone };
}

function deferring() {
  let settle: (value: Answer) => void = () => {};
  const edit = vi.fn(() => new Promise<Answer>((resolve) => (settle = resolve)));
  return { edit, settle: (value: Answer) => settle(value) };
}

it("a keep while the name is being taken off is refused, and the retry ends the form once", async () => {
  const { edit, settle } = deferring();
  const { result, onDone } = open(edit);
  expect(result.current.nameLeft?.busy).toBe(false);
  act(() => result.current.nameLeft?.retry());
  expect(result.current.nameLeft?.busy).toBe(true);
  /* The page's back reaches keep while the edit is still on its way. */
  act(() => result.current.nameLeft?.keep());
  expect(onDone).not.toHaveBeenCalled();
  await act(async () => settle({ ok: true, value: null }));
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onDone).toHaveBeenCalledWith(ENDED);
  expect(result.current.nameLeft).toBeNull();
  expect(edit).toHaveBeenCalledTimes(1);
  expect(edit).toHaveBeenCalledWith("one", { displayName: null });
});

it("after a refused edit the keep still ends the form once", async () => {
  const { edit, settle } = deferring();
  const { result, onDone } = open(edit);
  act(() => result.current.nameLeft?.retry());
  await act(async () => settle({ ok: false, refusal: { code: null } }));
  expect(onDone).not.toHaveBeenCalled();
  expect(result.current.nameLeft?.busy).toBe(false);
  act(() => result.current.nameLeft?.keep());
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onDone).toHaveBeenCalledWith(ENDED);
  expect(result.current.nameLeft).toBeNull();
});
