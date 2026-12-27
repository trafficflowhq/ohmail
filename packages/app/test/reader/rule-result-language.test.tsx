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
  plan: { term: "Rain", matched: 1, already: false, mutations: [{}], ruleMutations: [{}] },
  settle: null as null | ((result: { status: string }) => void),
}));
const mocks = vi.hoisted(() => ({ report: vi.fn() }));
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

const input = {
  address: world.ctx.address,
  seedId: "letter one",
  engine: { verbRead: () => ({}), mutate: async () => ({}) },
  press: {
    fileAndRefresh: () =>
      new Promise<{ status: string }>((resolve) => {
        world.settle = resolve;
      }),
  },
} as never;

// One provider through press and settle: the dialog leaves, the provider and its language stay.
const view = (locale: "en" | "de", withDialog: boolean) => (
  <TextProvider locale={locale} messages={(locale === "de" ? de : en) as never} timeZone="UTC">
    {withDialog ? (
      <SubjectContact
        input={input}
        context={world.ctx as never}
        places={[{ value: "receipts", label: "Receipts" }]}
        onClose={() => {}}
        nobody={false}
      />
    ) : (
      <span />
    )}
  </TextProvider>
);

const confirmThenSettle = async (after: "en" | "de", status: string) => {
  mocks.report.mockClear();
  const mounted = render(view("en", true));
  fireEvent.click(screen.getByText("pick receipts"));
  await act(async () => fireEvent.click(screen.getByText("go")));
  mounted.rerender(view(after, false));
  await act(async () => world.settle?.({ status }));
};
afterEach(cleanup);

it("reports a confirmed subject rule in the language on screen when it lands, not the one of the press", async () => {
  await confirmThenSettle("de", "confirmed");
  expect(mocks.report).toHaveBeenCalledTimes(1);
  expect(mocks.report).toHaveBeenCalledWith(
    "Mails von desk@bücher.example mit „Rain“ im Betreff kommen jetzt in Belege.",
  );
});

it("keeps the language kept through the close when the answer is rolled back", async () => {
  await confirmThenSettle("en", "rolled_back");
  expect(mocks.report).toHaveBeenCalledTimes(1);
  expect(mocks.report).toHaveBeenCalledWith("Nothing moved. Try creating the rule again.");
});
