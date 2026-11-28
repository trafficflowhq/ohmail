/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { DOORS, plantShell, type Pipe } from "./_doors-harness.js";

let pipe: Pipe | undefined;

afterEach(() => {
  cleanup();
  pipe?.unplant();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
});

it.each(["mail", "cal", "reader", "compose"])("returns to the main sign-in from an expired %s window in German", async (kind) => {
  const mailbox = { id: "workshop", address: "reader@example.invalid" };
  localStorage.setItem("ohmail.locale", "de");
  const query = new URLSearchParams({ window: kind, windowOwner: mailbox.id });
  if (kind === "reader" || kind === "compose") query.set("windowId", "workshop");
  window.history.replaceState(null, "", `/?${query}#/ohbox`);
  pipe = plantShell({ ...DOORS["D-m"](mailbox), windowSessionEnded: true }, async () =>
    Response.json({ signedIn: false, sessionExpired: true }), "");

  const { DesktopLocale } = await import("../src/DesktopLocale.js");
  const { DesktopGate } = await import("../src/DesktopGate.js");
  const windowView = render(
    <DesktopLocale>
      <ThemeProvider storageKey="ohmail.theme"><ToastHost><DesktopGate /></ToastHost></ThemeProvider>
    </DesktopLocale>,
  );
  expect(await windowView.findByText("Die Sitzung dieses Fensters ist beendet. Melde dich im Hauptfenster wieder an.")).toBeTruthy();
  fireEvent.click(windowView.getByRole("button", { name: "Anmelden" }));
  expect(pipe.commands).toContain("close_secondary_window");
});
