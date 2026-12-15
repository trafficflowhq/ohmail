/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { consentVia, useConsentState } from "@ohmail/app-logic/consent";
import { tagsEnabledKey, threadOrderKey, UI_KEYS } from "@ohmail/app-logic/storage/persisted-ui";

it("seeds only scoped records and resumes an offline edit with its original identity", async () => {
  const scope = "preference-session";
  localStorage.clear();
  localStorage.setItem(tagsEnabledKey(scope), "off");
  localStorage.setItem(threadOrderKey(scope), "top");
  localStorage.setItem(UI_KEYS.tagsOpen, "1");
  const entries: Record<string, { value: unknown; stamp: number }> = {
    threadOrder: { value: "bottom", stamp: 2 },
  };
  let offline = false;
  const writes = vi.fn();
  const transport = {
    foldersStorable: true,
    ...consentVia(async (_, init) => {
      if (init?.method === "PATCH") {
        const { preference } = JSON.parse(String(init.body));
        writes(preference, new Headers(init.headers).get("idempotency-key"));
        if (offline) throw new Error("offline");
        const entry = { value: preference.value, stamp: 3 + writes.mock.calls.length };
        entries[preference.member] = entry;
        return Response.json(entry);
      }
      if (offline) throw new Error("offline");
      return Response.json({ dormancyDays: 60, uiPreferences: { version: 1, entries } });
    }),
  };
  const mount = () =>
    renderHook(({ stamp }) => useConsentState(true, scope, transport, stamp), {
      initialProps: { stamp: "first" },
    });
  const one = mount();
  await waitFor(() => expect(entries.tagsEnabled?.value).toBe(false));
  expect(writes).toHaveBeenCalledTimes(1);
  offline = true;
  act(() =>
    one.result.current.preferences?.change({
      member: "threadOrder",
      mode: "edit",
      action: "set",
      value: "top",
    }),
  );
  await waitFor(() => expect(writes).toHaveBeenCalledTimes(2));
  one.unmount();
  const two = mount();
  await waitFor(() => expect(two.result.current.preferences?.values.threadOrder).toBe("top"));
  offline = false;
  act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(entries.threadOrder?.value).toBe("top"));
  expect(writes.mock.calls[2]).toEqual(writes.mock.calls[1]);
  entries.threadOrder = { value: "bottom", stamp: 50 };
  two.rerender({ stamp: "second" });
  await waitFor(() => expect(two.result.current.preferences?.values.threadOrder).toBe("bottom"));
  expect(writes).toHaveBeenCalledTimes(3);
  two.unmount();
});

it("uses an account cache without seeding it, and does not echo an older reply or a reset", async () => {
  localStorage.clear();
  let answer: unknown = {
    version: 1,
    entries: { tagsEnabled: { stamp: 4, value: false }, tagsOpen: { stamp: 4, value: true } },
  };
  const writes = vi.fn();
  const transport = {
    foldersStorable: true,
    ...consentVia(async (_, init) => {
      if (init?.method === "PATCH") writes();
      return Response.json({ dormancyDays: 60, uiPreferences: answer });
    }),
  };
  const mount = (scope: string) =>
    renderHook(({ stamp }) => useConsentState(true, scope, transport, stamp), {
      initialProps: { stamp: "initial" },
    });
  const original = mount("original");
  await waitFor(() => expect(original.result.current.preferences?.values.tagsEnabled).toBe(false));
  original.unmount();
  answer = { version: 1, entries: { tagsEnabled: { stamp: 2, value: true } } };
  const next = mount("original");
  await waitFor(() => expect(next.result.current.known).toBe(true));
  expect(next.result.current.preferences?.values.tagsEnabled).toBe(false);
  answer = { version: 1, entries: { tagsEnabled: { stamp: 5, value: null } } };
  next.rerender({ stamp: "updated" });
  await waitFor(() => expect(next.result.current.preferences?.values.tagsEnabled).toBe(true));
  next.unmount();
  answer = { version: 1, entries: {} };
  const another = mount("other");
  await waitFor(() => expect(another.result.current.known).toBe(true));
  expect(another.result.current.preferences?.values).toEqual({});
  another.unmount();
  answer = undefined;
  const legacy = mount("legacy");
  await waitFor(() => expect(legacy.result.current.known).toBe(true));
  expect(legacy.result.current.preferences).toBeNull();
  legacy.unmount();
  expect(writes).not.toHaveBeenCalled();
});
