/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { SubjectContact } from "../../src/reader/contact/SubjectContact.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/screener.en.json" with { type: "json" };
import de from "../../messages/screener.de.json" with { type: "json" };
const world = vi.hoisted(() => ({
  ctx: { address: "desk@xn--bcher-kva.example", token: null, subject: "Rain", messages: [] },
  plan: { term: "Rain", matched: 3, already: true, mutations: [], ruleMutations: [] },
}));
const mocks = vi.hoisted(() => ({ report: vi.fn(), fileAndRefresh: vi.fn() }));
type Lines = { options: readonly { value: string }[]; onChange: (value: string) => void };
vi.mock("../../src/frame/index.js", () => ({ useReport: () => mocks.report }));
vi.mock("@ohmail/app-logic/press", () => ({ contactScreening: () => true }));
vi.mock("@ohmail/app-logic/press/subject-rule", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/press/subject-rule")>()),
  subjectRuleContext: () => world.ctx,
  planSubjectRule: () => world.plan,
}));
vi.mock("@ohmail/ui/base", () => ({
  Dialog: ({ children, confirm }: { children?: ReactNode; confirm: { onPress: () => void } }) => (
    <div>
      <button type="button" onClick={confirm.onPress}>
        go
      </button>
      {children}
    </div>
  ),
  Field: () => null,
  RadioLines: ({ options, onChange }: Lines) => (
    <div>
      {options.map((option) => (
        <button key={option.value} type="button" onClick={() => onChange(option.value)}>
          pick {option.value}
        </button>
      ))}
    </div>
  ),
  Switch: () => null,
}));
const mount = (locale: "en" | "de") => {
  render(
    <TextProvider locale={locale} messages={(locale === "de" ? de : en) as never} timeZone="UTC">
      <SubjectContact
        input={
          {
            address: world.ctx.address,
            seedId: "letter one",
            engine: { verbRead: () => ({}), mutate: async () => ({}) },
            press: { fileAndRefresh: mocks.fileAndRefresh },
          } as never
        }
        context={world.ctx as never}
        places={[{ value: "reads", label: "News" }]}
        onClose={() => {}}
        nobody={false}
      />
    </TextProvider>,
  );
};
const confirmRule = async () => {
  mocks.report.mockClear();
  fireEvent.click(screen.getByText("pick reads"));
  await act(async () => {
    fireEvent.click(screen.getByText("go"));
  });
};
afterEach(cleanup);
it("counts a confirmed move on an existing rule instead of claiming nothing changed", async () => {
  world.plan.mutations = [{}];
  mocks.fileAndRefresh.mockResolvedValueOnce({ status: "confirmed" });
  mount("en");
  await confirmRule();
  expect(mocks.report).toHaveBeenCalledWith("You already had that rule. 1 message moved to News.");
});
it("counts a confirmed move in German too", async () => {
  world.plan.mutations = [{}];
  mocks.fileAndRefresh.mockResolvedValueOnce({ status: "confirmed" });
  mount("de");
  await confirmRule();
  expect(mocks.report).toHaveBeenCalledWith("Diese Regel gab es bereits. News — 1 Nachricht verschoben.");
});
it("splits a batch of moves into moved and pending counts", async () => {
  world.plan.mutations = [{}, {}];
  mocks.fileAndRefresh
    .mockResolvedValueOnce({ status: "queued" })
    .mockResolvedValueOnce({ status: "confirmed" });
  mount("en");
  await confirmRule();
  expect(mocks.report).toHaveBeenCalledWith("1 moved to News, 1 pending.");
});
it("keeps the no-op wording when a matching rule moved nothing", async () => {
  world.plan.mutations = [];
  mount("en");
  await confirmRule();
  expect(mocks.report).toHaveBeenCalledWith("You already had that rule. Nothing changed.");
});
