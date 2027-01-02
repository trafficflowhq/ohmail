import { expect } from "vitest";
import type { Bench } from "./seam.js";
import type { PlaywrightPerson } from "./dom-playwright.js";
import { PEOPLE } from "../vocabulary/world.js";

export async function sharedPreferences(bench: Bench) {
  const account = await bench.account();
  const subject = "Kiln repair";
  const planted = await account.planter.plant({
    conversations: [
      { from: PEOPLE.ben, subject, pile: "ohbox", letters: 3 },
      { from: PEOPLE.giulia, subject: "Project notes", pile: "ohbox", folder: "Projects" },
    ],
  });
  const second = await bench.account(account);
  expect(second.accountId === account.accountId).toBe(true);
  expect(second.familyId === account.familyId).toBe(false);
  const first = (await bench.person({ account, lang: "en" })) as PlaywrightPerson;
  const other = (await bench.person({ account: second, lang: "en" })) as PlaywrightPerson;
  const people = [first, other];
  const arrive = async (place: "settings-general" | "settings-tags" | "ohbox") =>
    Promise.all(people.map((p) => p.arrive(place)));
  await first.arrive("ohbox");
  await first.page.getByText(subject, { exact: false }).first().waitFor();
  const measurement = await first.page.evaluate(() => {
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    return {
      requests: resources.length,
      bytes: resources.reduce((sum, r) => sum + r.transferSize, 0),
      consent: resources.filter((r) => new URL(r.name).pathname.endsWith("/consent")).length,
      paint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
      useful: performance.now(),
    };
  });
  console.log("Cold start", JSON.stringify(measurement));
  bench.faults.push((method, pattern) => (method === "GET" && pattern === "/consent" ? "hold" : null));
  try {
    await other.arrive("ohbox");
    await other.page.getByText(subject, { exact: false }).first().waitFor();
    await expect.poll(() => bench.held().includes("GET /consent")).toBe(true);
  } finally {
    bench.release();
  }
  const tagsRail = other.page
    .getByRole("navigation", { name: "Places" })
    .getByRole("button", { name: "Tags", exact: true });
  await tagsRail.waitFor();
  await first.arrive("settings-tags");
  await first.page.getByRole("switch", { name: /Use tags/ }).click();
  await tagsRail.waitFor({ state: "hidden" });
  await first.page.getByRole("switch", { name: /Use tags/ }).click();
  await tagsRail.waitFor();
  await arrive("settings-tags");
  const tags = (p: PlaywrightPerson) => p.page.getByRole("switch", { name: /Use tags/ });
  const folders = (p: PlaywrightPerson) =>
    p.page
      .getByRole("navigation", { name: "Places", exact: true })
      .getByRole("button", { name: "Folders", exact: true });
  const order = (p: PlaywrightPerson, top: boolean) =>
    p.page.getByRole("radio", { name: top ? "Latest at the top" : "Latest at the bottom", exact: true });
  const exercise = async (
    name: string,
    action: (p: PlaywrightPerson, on: boolean) => Promise<void>,
    state: (p: PlaywrightPerson) => Promise<boolean>,
    initial: boolean,
  ) => {
    const check = async (p: PlaywrightPerson, on: boolean) =>
      expect.poll(() => state(p), { timeout: 30000, interval: 250, message: name }).toBe(on);
    await check(first, initial);
    await check(other, initial);
    await action(first, !initial);
    await check(other, !initial);
    await action(other, initial);
    await check(first, initial);
    await first.context.setOffline(true);
    await action(first, !initial);
    await check(first, !initial);
    await first.context.setOffline(false);
    await check(other, !initial);
    console.log("Both directions and reconnect", name);
  };
  await exercise(
    "tags",
    (p) => tags(p).click(),
    async (p) => (await tags(p).getAttribute("aria-checked")) === "true",
    true,
  );
  await arrive("settings-general");
  await exercise(
    "thread order",
    (p, on) => order(p, on).click(),
    async (p) => (await order(p, true).getAttribute("aria-checked")) === "true",
    false,
  );
  const subjectTile = (p: PlaywrightPerson, each: boolean) =>
    p.page.getByRole("button", { name: each ? "On each message" : "One heading", exact: true });
  await exercise(
    "subject",
    (p, on) => subjectTile(p, on).click(),
    async (p) => (await subjectTile(p, true).getAttribute("aria-pressed")) === "true",
    false,
  );
  await arrive("ohbox");
  await folders(first).waitFor();
  await exercise(
    "folders",
    (p) => folders(p).click(),
    async (p) => (await folders(p).getAttribute("aria-expanded")) === "true",
    true,
  );
  const mailbox = await account.planter.mailboxId();
  const folder = planted[1]!.folderId!;
  expect(folder).toBeTruthy();
  const { build } = await import("esbuild");
  const script = await build({
    entryPoints: ["test/journeys/bench/display-session.ts"],
    write: false,
    platform: "browser",
    bundle: true,
    format: "iife",
    globalName: "displaySession",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  for (const person of people) {
    await person.page.evaluate(script.outputFiles[0]!.text + ";globalThis.displaySession=displaySession");
    await person.page.evaluate(() => displaySession.prepare());
  }
  const change = (person: PlaywrightPerson, reset: boolean) =>
    person.page.evaluate((args) => displaySession.change(args), { folder, mailbox, reset });
  const follows = async (person: PlaywrightPerson, expected: Record<string, unknown>) => {
    await expect
      .poll(
        () =>
          person.page.evaluate((wanted) => {
            const key = Object.keys(localStorage).find(
              (k) => k.startsWith("ohmail.boot.preferences.") && k !== "ohmail.boot.preferences.second-window",
            );
            const entries = JSON.parse((key && localStorage.getItem(key)) || "{}").entries ?? {};
            return Object.keys(wanted).filter(
              (name) => JSON.stringify(entries[name]?.value) !== JSON.stringify(wanted[name]),
            );
          }, expected),
        { timeout: 60000, interval: 350 },
      )
      .toEqual([]);
  };
  await follows(other, await change(first, false));
  await follows(first, await change(other, true));
  await first.context.setOffline(true);
  const expected = await change(first, false);
  await first.context.setOffline(false);
  await first.page.evaluate(() => displaySession.restart());
  await follows(other, expected);
  await other.reload();
  await follows(other, expected);
  const visible = await other.page.evaluate(async () => {
    const answer = await fetch("/api/calendar/settings", { headers: { "X-Ohmail-Calendar-Only": "1" } });
    return Object.keys((await answer.json()).uiPreferences.entries);
  });
  expect(visible).toContain("opensIn");
  expect(visible).not.toContain("subjectHeading");
  for (const name of ["mailOffers", "calendarMailboxesOff", "mailEvidenceOff", "master"])
    expect(visible).not.toContain(name);
  const separate = await bench.account();
  // An account without a mailbox is led to add one; this browser is to stand in its Ohbox.
  await separate.planter.mailboxId();
  const third = (await bench.person({ account: separate, lang: "en" })) as PlaywrightPerson;
  await third.arrive("ohbox");
  expect(
    await third.page.evaluate(async () =>
      Object.keys((await (await fetch("/api/consent")).json()).uiPreferences.entries),
    ),
  ).not.toContain("subjectHeading");
}
declare const displaySession: typeof import("./display-session.js");
