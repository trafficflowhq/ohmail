/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { enableExternalLinks, interceptLinkClicks } from "@ohmail/app-logic/session/open-external";
import { Button, Empty } from "@ohmail/ui/base";
import { EventCard, InvitationCard } from "@ohmail/ui/calendar";
import { BodyText } from "@ohmail/letter-body";
import * as links from "@ohmail/letter-body/links";
import { FrameContext } from "../../../packages/app/src/frame/commands.js";
import { useMaps } from "../../../packages/app/src/calendar/use-place-suggestions.js";
import { browserLinkOut } from "../../../packages/app/src/host/browser/link-out.js";
import { TextProvider } from "../../../packages/app/src/text/index.js";
import messages from "../../../packages/app/messages/calendar.en.json" with { type: "json" };

afterEach(() => {
  cleanup();
  links.setRenderedLinksSink(null);
  vi.restoreAllMocks();
});

const href = "https://example.test/track?first=one&next=two#read";

it.each([
  ["letter", <BodyText text={href} />],
  ["event", <EventCard title="Meeting" tone={null} close={{ label: "Close" }}
    rows={[{ label: "Call", call: { join: { label: "Join", href }, address: href } }]} />],
  ["invitation", <InvitationCard title="Meeting" kind="Invitation" when="Today"
    lines={[<a href={href}>Meeting room</a>]} />],
  ["unsubscribe", <a href={href} target="_blank" rel="noreferrer">Unsubscribe</a>],
  ["settings", <Button kind="quiet" href={href}>Privacy</Button>],
  ["notice", <Empty label="Help" act={{ label: "Details", href }} />],
  ["attachment", <pre><a href={href}>{href}</a></pre>],
  ["draft", <div contentEditable suppressContentEditableWarning><a href={href}><span>Draft</span></a></div>],
] as const)(
  "reports the %s destination before the very first press reaches the opener",
  (surface, element) => {
    const steps: string[] = [];
    enableExternalLinks();
    const stop = interceptLinkClicks(document, { trustSameOrigin: true });
    links.setRenderedLinksBatchSink((batch) => {
      for (const row of batch) if (row.hrefs.includes(href)) steps.push("reported");
    });
    const release = links.watchDocumentLinks(document);
    vi.spyOn(window, "open").mockImplementation((url) => {
      steps.push(String(url));
      return null;
    });
    try {
      const draft = surface === "draft";
      const view = render(element);
      const anchor = view.getByRole("link");
      if (draft) fireEvent.click(anchor);
      expect(steps).not.toContain(href);
      fireEvent.click(anchor, { ctrlKey: draft });
      expect(steps.at(-1)).toBe(href);
      expect(steps.slice(0, -1)).toContain("reported");
    } finally {
      release();
      stop();
    }
  },
);

it("reports the exact Maps search before the first press opens it", () => {
  const place = "Central Station, Zürich";
  const target = new URL("https://www.openstreetmap.org/search");
  target.searchParams.set("query", place);
  const steps: string[] = [];
  const value = { api: { host: { device: { openLink: browserLinkOut(window) } } } };
  function Meeting() {
    const maps = useMaps(place);
    return <EventCard title="Meeting" tone={null} close={{ label: "Close" }} where={[{ text: place, maps }]} />;
  }
  links.setRenderedLinksBatchSink((batch) => {
    for (const row of batch) if (row.hrefs.includes(target.href)) steps.push("reported");
  });
  const release = links.watchDocumentLinks(document);
  vi.spyOn(window, "open").mockImplementation((url) => {
    steps.push(String(url));
    return null;
  });
  try {
    const view = render(<FrameContext.Provider value={value as never}>
      <TextProvider locale="en" messages={messages} timeZone="Europe/Zurich"><Meeting /></TextProvider>
    </FrameContext.Provider>);
    expect(steps).toEqual([]);
    fireEvent.click(view.getByRole("button", { name: /maps/i }));
    expect(steps).toEqual(["reported", target.href]);
  } finally {
    release();
  }
});
