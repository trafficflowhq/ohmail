/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useKeysFollowStop } from "../src/mail/Lists/row-stop.js";

afterEach(cleanup);

function ProbeRow({ at, mark }: { at: boolean; mark: string }) {
  const ref = useKeysFollowStop(at);
  return <div ref={ref} className="oh-row" tabIndex={at ? 0 : -1} data-mark={mark} />;
}

describe("keys follow the stop across regions", () => {
  it("leaves the keys on a row of another region when the stop becomes one in a second region", () => {
    const tree = (a: boolean, b: boolean) => (
      <div>
        <section role="region" aria-label="left column">
          <ProbeRow at={a} mark="left row" />
        </section>
        <section role="region" aria-label="right column">
          <ProbeRow at={b} mark="right row" />
        </section>
      </div>
    );
    const { container, rerender } = render(tree(false, false));
    const left = container.querySelector<HTMLElement>('[data-mark="left row"]')!;
    left.focus();
    rerender(tree(false, true));
    expect(document.activeElement, "the keys stay on the row of the other region").toBe(left);
  });

  it("leaves the keys inside the dialog when the stop becomes one outside it", () => {
    const tree = (a: boolean, b: boolean) => (
      <div>
        <div role="dialog" aria-label="a question">
          <ProbeRow at={a} mark="dialog row" />
        </div>
        <section role="region" aria-label="the page">
          <ProbeRow at={b} mark="page row" />
        </section>
      </div>
    );
    const { container, rerender } = render(tree(false, false));
    const inside = container.querySelector<HTMLElement>('[data-mark="dialog row"]')!;
    inside.focus();
    rerender(tree(false, true));
    expect(document.activeElement, "the keys stay in the dialog").toBe(inside);
  });

  it("hands the keys over within one region and lets a focused field keep them", () => {
    const tree = (a: boolean, b: boolean) => (
      <section role="region" aria-label="one list">
        <input aria-label="a search box" />
        <ProbeRow at={a} mark="first row" />
        <ProbeRow at={b} mark="second row" />
      </section>
    );
    const { container, rerender } = render(tree(true, false));
    const first = container.querySelector<HTMLElement>('[data-mark="first row"]')!;
    const second = container.querySelector<HTMLElement>('[data-mark="second row"]')!;
    const field = container.querySelector<HTMLElement>("input")!;
    first.focus();
    rerender(tree(false, true));
    expect(document.activeElement, "the new stop of the same region takes the keys").toBe(second);
    field.focus();
    rerender(tree(true, false));
    expect(document.activeElement, "a field beside the rows keeps the keys").toBe(field);
  });

  it("hands the keys over between rows with no region around them", () => {
    const tree = (a: boolean, b: boolean) => (
      <div>
        <ProbeRow at={a} mark="unbound first" />
        <ProbeRow at={b} mark="unbound second" />
      </div>
    );
    const { container, rerender } = render(tree(true, false));
    const first = container.querySelector<HTMLElement>('[data-mark="unbound first"]')!;
    const second = container.querySelector<HTMLElement>('[data-mark="unbound second"]')!;
    first.focus();
    rerender(tree(false, true));
    expect(document.activeElement, "no region on either side still counts as the same boundary").toBe(second);
  });
});
