/** @vitest-environment jsdom */
/**
 * The same settings pane watched while another device adds tags and renames them: the summary must follow every
 * arrival in the order a person reads it — oldest first, ties by id — with the localized count beside it.
 */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { EngineContext, type EngineBinding } from "@ohmail/app-logic/engine/context";
import { PresentedMirrorContext } from "@ohmail/app-logic/reading";
import { TextProvider } from "../../src/text/index.js";
import { useTagSummary } from "../../src/settings/tags/summary.js";
import { fakeMail } from "../reader/support/fake-mail.js";
import en from "../../messages/settings.en.json" with { type: "json" };
import de from "../../messages/settings.de.json" with { type: "json" };

const POOL = ["ash", "pine", "reed", "elm", "oak"] as const;
const SEEDS = [15, 41] as const;
const STEPS = 32;
/** One noon, and the two days around it: the birth days a new tag is first seen with. */
const NOON = "2026-03-01T12:00:00.000Z";
const BIRTHS = [
  NOON,
  new Date(Date.parse(NOON) - 86400000).toISOString(),
  new Date(Date.parse(NOON) + 86400000).toISOString(),
];

const tagOf = (id: string, name: string, createdAt: string) => ({
  id,
  accountId: "acct-1",
  name,
  hue: "moss",
  createdAt,
});

/** The order a person reads the names in: oldest first, a same day by id ascending. */
const orderedNames = (world: Map<string, { readonly name: string; readonly createdAt: string }>): string =>
  [...world.entries()]
    .sort((a, b) => Date.parse(a[1].createdAt) - Date.parse(b[1].createdAt) || a[0].localeCompare(b[0]))
    .map(([, tag]) => tag.name)
    .join(" · ");

const wrapFor =
  (engine: ReturnType<typeof fakeMail>["engine"], locale: string, messages: typeof en | typeof de) =>
  ({ children }: { children: ReactNode }) => (
    <TextProvider locale={locale} messages={messages} timeZone="UTC">
      <EngineContext.Provider value={{ engine } as EngineBinding}>
        <PresentedMirrorContext.Provider value={engine.read()}>{children}</PresentedMirrorContext.Provider>
      </EngineContext.Provider>
    </TextProvider>
  );

it.each([
  ["en", en, "None"],
  ["de", de, "Keine"],
] as const)("the summary follows tags arriving from another device, in %s", (locale, messages, empty) => {
  for (const seed of SEEDS) {
    const mail = fakeMail([]);
    const { result, unmount } = renderHook(() => useTagSummary(), {
      wrapper: wrapFor(mail.engine, locale, messages),
    });
    expect(result.current?.detail).toBe(empty);
    const world = new Map<string, { readonly name: string; readonly createdAt: string }>();
    let s = seed;
    const draw = (n: number): number => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return Math.floor((s / 4294967296) * n);
    };
    // The first pair arrives pine then ash, both born the same noon.
    act(() => mail.syncTag("pine", tagOf("pine", "pine pair", NOON)));
    act(() => mail.syncTag("ash", tagOf("ash", "ash pair", NOON)));
    world.set("pine", { name: "pine pair", createdAt: NOON });
    world.set("ash", { name: "ash pair", createdAt: NOON });
    // One day, so the smaller id reads first even though pine arrived first.
    expect({ seed, detail: result.current?.detail }).toEqual({
      seed,
      detail: "ash pair · pine pair",
    });
    for (let step = 1; step <= STEPS; step += 1) {
      const id = POOL[draw(POOL.length)];
      const seen = world.get(id);
      const createdAt = seen?.createdAt ?? BIRTHS[draw(BIRTHS.length)];
      const name = `${id} step ${step}`;
      world.set(id, { name, createdAt });
      act(() => mail.syncTag(id, tagOf(id, name, createdAt)));
      const where = { seed, step };
      expect({ ...where, detail: result.current?.detail }).toEqual({
        ...where,
        detail: orderedNames(world),
      });
      expect({ ...where, count: result.current?.count }).toEqual({
        ...where,
        count: new Intl.NumberFormat(locale).format(world.size),
      });
    }
    unmount();
  }
});

it.each([
  ["en", en],
  ["de", de],
] as const)("keeps place and count when pine is renamed elsewhere, in %s", (locale, messages) => {
  const mail = fakeMail([]);
  const { result, unmount } = renderHook(() => useTagSummary(), {
    wrapper: wrapFor(mail.engine, locale, messages),
  });
  act(() => mail.syncTag("pine", tagOf("pine", "pine pair", NOON)));
  act(() => mail.syncTag("ash", tagOf("ash", "ash pair", NOON)));
  expect(result.current?.detail).toBe("ash pair · pine pair");
  expect(result.current?.count).toBe(new Intl.NumberFormat(locale).format(2));
  act(() => mail.syncTag("pine", tagOf("pine", "pine renamed", NOON)));
  expect(result.current?.detail).toBe("ash pair · pine renamed");
  expect(result.current?.count).toBe(new Intl.NumberFormat(locale).format(2));
  unmount();
});
