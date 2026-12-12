/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { MessageBody } from "@ohmail/letter-body";
import { interceptLinkClicks } from "@ohmail/app-logic/session/open-external";

it.each(["prose", "designed"])("opens Write from a %s letter without handing mail to the system", async (kind) => {
  const write = vi.fn();
  const stop = interceptLinkClicks(document, { trustSameOrigin: true, write });
  const link = '<a href="mailto:?subject=Read%26reply">Reply</a>';
  const html = kind === "prose" ? `<p>Read and ${link}</p>` : `<table width="600"><tr><td>${link}</td></tr></table>`;
  const view = render(<MessageBody owner={null} messageId="letter" text="Read and Reply" html={html} />);
  try {
    if (kind === "designed") {
      const frame = view.container.querySelector("iframe")!;
      const doc = frame.contentDocument!;
      doc.body.innerHTML = link;
      fireEvent.load(frame);
      const summary = doc.querySelector("summary")!;
      expect(summary.textContent).toBe("Reply");
      summary.click();
      await Promise.resolve();
    } else {
      fireEvent.click(view.getByText("Reply"));
    }
    expect(write.mock.calls).toEqual([[expect.objectContaining({ subject: "Read&reply" })]]);
  } finally {
    view.unmount();
    stop();
  }
});

it("opens Write from a literal mail link in a text-only letter", () => {
  const write = vi.fn();
  const stop = interceptLinkClicks(document, { trustSameOrigin: true, write });
  const view = render(<MessageBody owner={null} messageId="letter" text="Reply mailto:?subject=Read%26reply." html={null} />);
  try {
    fireEvent.click(view.getByRole("button", { name: /mailto/ }));
    expect(write.mock.calls).toEqual([[expect.objectContaining({ subject: "Read&reply" })]]);
  } finally {
    view.unmount();
    stop();
  }
});
