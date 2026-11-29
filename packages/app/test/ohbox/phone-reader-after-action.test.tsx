/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeAfterVerb } from "@ohmail/app-logic/press/after-verb";
import { letter } from "../reader/support/mail.js";
import { mountStreamFrame } from "../streams/registered-world.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const first = letter("first", { subject: "Kiln schedule", placeDecided: true });
const next = letter("next", {
  subject: "Workshop notes",
  date: "2026-11-09T09:00:00.000Z",
  arrivedAt: "2026-11-09T09:00:00.000Z",
  placeDecided: true,
});
const flush = () => act(async () => {});

it.each(["advance", "close", "stay"] as const)(
  "follows the %s choice after moving an open Ohbox letter on a phone",
  async (choice) => {
    const scope = "phone-reader";
    writeAfterVerb(choice, scope);
    const { address, mail } = mountStreamFrame({
      at: "#/ohbox",
      phone: true,
      letters: [first, next],
      scope,
    });
    const mutate = mail.engine.mutate.bind(mail.engine);
    vi.spyOn(mail.engine, "mutate").mockImplementation(async (action) => {
      const answer = await mutate(action);
      if (action.kind === "move") {
        mail.patch(action.messageId, { folder: action.folder, placeDecided: true });
      }
      return answer;
    });
    await flush();

    fireEvent.click(screen.getByRole("option", { name: /Kiln schedule/ }));
    const bar = within(screen.getByRole("toolbar", { name: "Actions" }));
    fireEvent.click(bar.getByRole("button", { name: "More" }));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "More" })).getByRole("menuitem", { name: "Move" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "News" }));
    await flush();

    expect(mail.mutations.filter((action) => action.kind === "move")).toEqual([
      expect.objectContaining({ messageId: first.id, folder: "ohmail/News" }),
    ]);
    if (choice === "close") {
      expect(address.read()).toBe("#/ohbox");
      expect(screen.queryByRole("region", { name: "Open message" })).toBeNull();
    } else {
      const expected = choice === "advance" ? next : first;
      expect(address.read()).toBe(`#/ohbox/m/${expected.id}`);
      expect(screen.getByRole("heading", { name: expected.subject })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    await flush();
    expect(address.read()).toBe(`#/ohbox/m/${first.id}`);
    expect(screen.getByRole("heading", { name: first.subject })).toBeTruthy();
    expect(mail.mutations.filter((action) => action.kind === "move").at(-1)).toMatchObject({
      messageId: first.id,
      folder: "INBOX",
    });
  },
);
