/** Resetting an untouched quick filter must not retain the old held set. */
import { describe, expect, test, vi } from "vitest";
import { createQuickStore } from "../../src/lists/quick-find.js";

describe("forgetQuick releases the held set", () => {
  test("an untouched list loses its shown ids, silently", () => {
    const store = createQuickStore();
    const onList = vi.fn();
    const onField = vi.fn();
    store.subscribe(onList);
    store.subscribeField(onField);
    store.shown.set("ohbox", new Set(["first"]));
    store.shown.set("news", new Set(["second"]));

    store.forgetQuick();

    expect(store.quickHeld("ohbox").size).toBe(0);
    expect(store.quickHeld("news").size).toBe(0);
    expect(store.shown.size).toBe(0);
    expect(onList).not.toHaveBeenCalled();
    expect(onField).not.toHaveBeenCalled();
  });

  test("a list with words forgets them and tells its listeners once", () => {
    const store = createQuickStore();
    const onList = vi.fn();
    const onField = vi.fn();
    store.subscribe(onList);
    store.subscribeField(onField);

    store.setQuickWords("ohbox", "work");
    store.widenQuick("ohbox");
    store.shown.set("ohbox", new Set(["first"]));
    onList.mockClear();
    onField.mockClear();

    store.forgetQuick();

    expect(store.quickTypedOf("ohbox")).toBe("");
    expect(store.quickStateOf("ohbox")).toEqual({ words: "", widened: false });
    expect(store.quickHeld("ohbox").size).toBe(0);
    expect(onList).toHaveBeenCalledTimes(1);
    expect(onField).toHaveBeenCalledTimes(1);

    store.forgetQuick();
    expect(onList).toHaveBeenCalledTimes(1);
    expect(onField).toHaveBeenCalledTimes(1);
  });

  test("lists that hold nothing answer with one and the same set", () => {
    const store = createQuickStore();
    const none = store.quickHeld("ohbox");
    expect(none.size).toBe(0);
    expect(store.quickHeld("ohbox")).toBe(none);
    expect(store.quickHeld("news")).toBe(none);
  });
});
