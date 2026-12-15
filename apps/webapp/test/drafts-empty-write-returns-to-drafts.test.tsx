/** @vitest-environment jsdom */
import { fireEvent, screen, within } from "@testing-library/react";
import {
  resetStorageOwnerForTest,
  setStorageOwner,
  storageOwner,
} from "@ohmail/app-logic/storage/storage-owner";
import { readReplyDraft, writeReplyDraft, writeReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { replyContentMarker } from "@ohmail/app-logic/writing/reply-autosave";
import type { EngineDraft } from "@ohmail/wire";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  letterVerb,
  message,
  messageRow,
  mountShell,
  press,
  replyDraft,
  replySurface,
  stubDom,
  unmountAll,
  waitFor,
  type DraftShell,
} from "./_draft-shell.js";
import { navigate } from "./_handoff-steps.js";
import { typeInto } from "./fixtures/rich-editor-driver.js";

/**
 * ═══ A BLANK LETTER STARTED FROM DRAFTS ENDS WHERE IT STARTED ════════════════════════════
 *
 * The empty Drafts panel offers Write. Pressing it opens the composer; pressing Escape — or
 * the letter's Close — leaves it again with nothing written. The exit named Ohbox whoever
 * opened the letter: a person at empty Drafts who changed their mind was moved to another list,
 * and the Drafts screen they were on was gone from the address bar.
 *
 * The guard measures the exit's place, not the letter: with the composer's close back to `go`
 * as it came (the place the frame stood on before write), the walk stays on Drafts.
 *
 * Mutation: restore `closeCompose`'s unconditional `go("ohbox")`. Real failure text:
 *   AssertionError: the blank letter left the place it started on: expected '#/ohbox' to be
 *   '#/drafts'
 */

beforeAll(async () => {
  await Promise.all([import("./_mail-shell.js"), import("@ohmail/ui")]);
});

beforeEach(() => {
  localStorage.clear();
  stubDom();
});
afterEach(async () => {
  await unmountAll();
  resetStorageOwnerForTest();
});

/** Write, the only action the empty Drafts panel offers. */
const writeAct = (el: HTMLElement): HTMLButtonElement | null =>
  [...el.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Write",
  ) ?? null;

const escape = async (): Promise<void> => {
  await act(async () => {
    (document.activeElement ?? document).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  for (let i = 0; i < 8; i += 1)
    await act(async () => {
      await Promise.resolve();
    });
};

describe("closing the blank letter opened from empty Drafts", () => {
  it("lands back on the empty Drafts screen Escape was pressed from", async () => {
    const shell = await mountShell("#/drafts", [], []);
    await waitFor(() => writeAct(shell.el) !== null, "the empty Drafts panel");
    expect(shell.el.textContent, "the panel that offers Write says there are no drafts").toContain(
      "No drafts",
    );

    await act(async () => {
      writeAct(shell.el)!.click();
    });
    await waitFor(
      () => shell.el.querySelector('[role="region"][aria-label="New message"]') !== null,
      "the blank editor",
    );

    await escape();

    expect(window.location.hash, "the blank letter left the place it started on").toBe("#/drafts");
    await waitFor(() => writeAct(shell.el) !== null, "the Drafts screen the person started on");
    expect(shell.el.querySelector('.oh-row[data-listing]'), "the untouched editor wrote a draft row").toBeNull();
  }, 30000);
});

const id = "delivery";
const subject = "Kiln delivery";
const words = "Thursday works for the delivery.";

async function openMessage(s: DraftShell, place: "search" | "ohbox") {
  if (place === "search") {
    const field = await screen.findByRole("textbox", { name: "Search" });
    await act(async () => {
      fireEvent.change(field, { target: { value: "kiln" } });
    });
    await press(await screen.findByRole("button", { name: new RegExp(subject) }), "the search result");
  } else {
    await waitFor(() => messageRow(s.el, id) !== null, "the Ohbox row");
    await press(messageRow(s.el, id), "the Ohbox row");
  }
  await waitFor(() => window.location.hash.startsWith(`#/${place}/m/${id}`), "the message address");
  const reading = await screen.findByRole("region", { name: "Reading" });
  await within(reading).findByRole("heading", { name: subject });
}

it.each(["search", "ohbox"] as const)(
  "restores a reply when its message is reopened from %s",
  async (place) => {
    const s = await mountShell(`#/${place}`, [message(id, { subject })]);
    await openMessage(s, place);
    await press(letterVerb(s.el, "Reply"), "Reply");
    await waitFor(() => replySurface(s.el) !== null, "the reply editor");
    await act(async () => {
      typeInto(replySurface(s.el)!, words);
    });
    await waitFor(
      () =>
        s.store
          .list<EngineDraft>("draft")
          .some(
            (draft) => draft.status === "draft" && draft.inReplyToMessageId === id && draft.body === words,
          ),
      "the saved reply",
    );

    await navigate("#/drafts");
    await waitFor(() => replySurface(s.el) === null, "the reader closed");
    await navigate(`#/${place}`);
    await openMessage(s, place);

    const reading = screen.getByRole("region", { name: "Reading" });
    expect((await within(reading).findByRole("textbox", { name: "Reply body" })).textContent).toContain(
      words,
    );
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "c" });
    });
    expect(await screen.findByRole("region", { name: "New message" })).toBeTruthy();
  },
  60_000,
);

it("restores a forward on its card when opened in News", async () => {
  const letter = message(id, { subject, folder: "ohmail/News" });
  const forward = {
    ...replyDraft("forward", id, words),
    subject: `Fwd: ${subject}`,
    inReplyToMessageId: null,
    forwardOfMessageId: id,
  };
  const s = await mountShell("#/reads", [letter], [forward]);
  const card = () => s.el.querySelector<HTMLElement>(`[data-stream-item="${id}"]`);
  await waitFor(() => card() !== null, "the News card");
  expect(screen.queryByRole("textbox", { name: "Forward body" })).toBeNull();
  await press(within(card()!).getByRole("button", { name: "Expand" }), "Expand the News card");
  await waitFor(() => window.location.hash === `#/reads/m/${id}`, "the News message address");

  const editor = await within(card()!.closest<HTMLElement>("[data-stream-window-item]")!).findByRole(
    "textbox",
    {
      name: "Forward body",
    },
  );
  expect(editor.textContent).toContain(words);
}, 60_000);

it("restores a draft on an older message when the conversation is opened", async () => {
  const older = message("estimate", {
    subject: "Kiln estimate",
    threadId: "kiln",
    date: new Date(Date.UTC(2026, 8, 26)).toISOString(),
  });
  const lead = message(id, { subject, threadId: "kiln" });
  const draft = { ...replyDraft("reply", older.id, words), subject: "Re: Kiln estimate" };
  await mountShell(`#/ohbox/t/${id}`, [older, lead], [draft]);

  const reading = await screen.findByRole("region", { name: "Reading" });
  await within(reading).findByRole("heading", { name: subject });
  expect((await within(reading).findByRole("textbox", { name: "Reply body" })).textContent).toContain(words);
  expect(window.location.hash).toBe(`#/ohbox/t/${id}`);
}, 60_000);

it("restores a saved reply when Search reads the original outside the local mirror", async () => {
  const original = message(id, { subject });
  const draft = { ...replyDraft("reply", id, words), subject: `Re: ${subject}` };
  const s = await mountShell(`#/search/m/${id}?q=kiln`, [message("other")], [draft], {
    prepareEngine: (engine) => {
      vi.spyOn(engine, "fetchMessage").mockImplementation(async (requested) =>
        requested === id ? { state: "ready", message: original } : { state: "missing" },
      );
    },
  });

  const reading = await screen.findByRole("region", { name: "Reading" });
  await within(reading).findByRole("heading", { name: subject });
  expect(s.store.get("message", id)).toBeUndefined();
  expect((await within(reading).findByRole("textbox", { name: "Reply body" })).textContent).toContain(words);
}, 60_000);

it.each([
  "a separately saved draft",
  "a newer version of the same draft",
  "the same text with different formatting",
])(
  "keeps this browser's unsynced reply beside %s when the message opens",
  async (scenario) => {
    setStorageOwner("draft-reader");
    const rich = scenario === "the same text with different formatting";
    const local = rich
      ? { text: words, html: `<p><strong>${words}</strong></p>` }
      : { text: "I can collect the kiln this afternoon.", html: "" };
    const saved = {
      ...replyDraft("saved-reply", id, words),
      subject: `Re: ${subject}`,
      contentRevision: "newer",
    };
    const s = await mountShell("#/search", [message(id, { subject })], [saved]);
    if (scenario === "a newer version of the same draft") {
      writeReplyMeta(
        id,
        {
          row: {
            id: saved.id,
            at: saved.updatedAt,
            rev: "older",
            holds: replyContentMarker({ text: "The earlier reply.", html: "" }),
          },
        },
        storageOwner(),
      );
    }
    writeReplyDraft(id, local, storageOwner());

    await openMessage(s, "search");
    const reading = screen.getByRole("region", { name: "Reading" });
    const editor = await within(reading).findByRole("textbox", { name: "Reply body" });
    expect(editor.textContent).toContain(local.text);
    if (rich) expect(editor.querySelector("strong")?.textContent).toBe(words);
    expect(readReplyDraft(id, storageOwner())).toEqual(local);

    await act(async () => {
      typeInto(editor, " I will bring the cart.");
    });
    await waitFor(
      () =>
        s.store
          .list<EngineDraft>("draft")
          .some((draft) => draft.id !== saved.id && draft.body?.includes("cart")),
      "the browser's reply saved separately",
    );
    expect(s.store.get<EngineDraft>("draft", saved.id)?.body).toBe(words);
  },
  60_000,
);

it("restores a draft when its body arrives after the first read failed", async () => {
  const draft = { ...replyDraft("saved-reply", id, words), subject: `Re: ${subject}` };
  const readBody = vi.fn(async () => null);
  const s = await mountShell("#/ohbox", [message(id, { subject })], [{ ...draft, body: null }], {
    prepareEngine: (engine) => {
      engine.readDraftBody = readBody;
    },
  });
  await openMessage(s, "ohbox");
  await waitFor(() => readBody.mock.calls.length === 1, "the first draft read");
  expect(replySurface(s.el)).toBeNull();

  await s.editElsewhere(draft.id, { body: words });
  await act(async () => {
    await s.engine.syncOnce();
  });
  await waitFor(() => s.store.get<EngineDraft>("draft", draft.id)?.body === words, "the synced draft");
  const reading = screen.getByRole("region", { name: "Reading" });
  expect((await within(reading).findByRole("textbox", { name: "Reply body" })).textContent).toContain(words);
  expect(readBody).toHaveBeenCalledTimes(1);
}, 60_000);
