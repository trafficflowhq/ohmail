/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { forgetActionSwitches } from "@ohmail/app-logic/action";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { message, mountMailFrame, unmountAll } from "./_registered-mail-frame.js";

afterEach(() => {
  unmountAll();
  forgetActionSwitches();
  forgetQuick();
});

it("identifies a lifted letter as Action when widening a search from the Ohbox", async () => {
  const lifted = message("payment-letter", {
    subject: "Payment declined",
    folder: "ohmail/News",
    unread: true,
    needsAction: { place: "ohmail/News", reason: "Update the card", deadline: null },
  });
  const regular = message("payment-summary", {
    subject: "Payment summary",
    folder: "ohmail/News",
    unread: true,
  });
  const { store, engine } = await mountMailFrame("#/ohbox", [message("ordinary-letter", { unread: true }), lifted, regular]);
  const query = screen.getByRole("textbox", { name: "Search the Ohbox" });
  fireEvent.change(query, { target: { value: "Payment" } });
  fireEvent.keyDown(query, { key: "Enter" });

  const elsewhere = within(await screen.findByRole("list", { name: "Elsewhere" }));
  const rowWith = (subject: string) =>
    elsewhere.getAllByRole("listitem").find((row) => row.textContent?.includes(subject));

  const regularRow = rowWith(regular.subject);
  const liftedRow = rowWith(lifted.subject);
  expect(Boolean(regularRow && within(regularRow).queryByText("News"))).toBe(true);
  const place = liftedRow && ["Action", "News"].find((word) => within(liftedRow).queryByText(word));
  expect(place).toBe("Action");
  const { needsAction, ...returned } = lifted;
  for (const [seq, entity, label] of [[100, returned, "News"], [101, lifted, "Action"]] as const) {
    await act(async () => {
      await store.applyChanges([{ type: "message", op: "update", id: lifted.id, updatedAt: lifted.updatedAt, seq, entity }]);
      await engine.syncOnce();
    });
    expect(within(rowWith(lifted.subject)!).getByText(label)).toBeTruthy();
    expect(engine.read().get<typeof lifted>("message", lifted.id)?.folder).toBe("ohmail/News");
  }
});
