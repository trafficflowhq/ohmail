/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GeneralPane, generalState, type GeneralModel } from "../../src/settings/general/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { MONO_PALETTES } from "@ohmail/tokens/mono-palettes";
import generalDe from "../../messages/settings-general.de.json" with { type: "json" };
import generalEn from "../../messages/settings-general.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };

const WORDS: Record<"en" | "de", Messages> = {
  en: { settings: settingsEn.settings, ...generalEn } as Messages,
  de: { settings: settingsDe.settings, ...generalDe } as Messages,
};

function mount(model: GeneralModel, locale: "en" | "de" = "en") {
  const view = (m: GeneralModel) => (
    <TextProvider locale={locale} messages={WORDS[locale]} timeZone="Europe/Zurich">
      <GeneralPane model={m} />
    </TextProvider>
  );
  const made = render(view(model));
  return { again: (m: GeneralModel) => made.rerender(view(m)) };
}
/** The line of that name (a segmented control inside it is a group of the same name). */
const group = (name: string) => screen.getAllByRole("group", { name })[0]!;
const sw = (name: string) => within(group(name)).getByRole("switch");
/** A promise the test settles by hand. */
function held() {
  let settle!: (ok: boolean) => void;
  const promise = new Promise<unknown>((yes, no) => {
    settle = (ok) => (ok ? yes(true) : no(new Error("refused")));
  });
  return { promise, settle };
}

afterEach(cleanup);

describe("General", () => {
  it("draws no image switch before the server's consent row has answered", () => {
    mount({ ...generalState(), images: null, pixels: null });
    expect(screen.queryByRole("group", { name: "Load images in messages" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Block tracking pixels" })).toBeNull();
    expect(group("Picture quality")).toBeTruthy();
  });

  it("offers the tracking choice when the server supplied only that setting", () => {
    mount({ ...generalState(), images: null });
    expect(screen.queryByRole("switch", { name: "Load images in messages" })).toBeNull();
    expect(sw("Block tracking pixels").getAttribute("aria-checked")).toBe("true");
  });

  it("offers the mailbox on list rows as a switch that rests off, in both languages", () => {
    const set = vi.fn();
    const name = "Show which mailbox a message came in through";
    const { again } = mount({ ...generalState(), mailboxChip: { value: false, set } });
    expect(sw(name).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw(name));
    expect(set).toHaveBeenLastCalledWith(true);
    again({ ...generalState(), mailboxChip: { value: true, set } });
    expect(sw(name).getAttribute("aria-checked")).toBe("true");
    cleanup();
    mount(generalState(), "de");
    expect(sw("Zeigen, über welches Postfach eine Nachricht kam").getAttribute("aria-checked")).toBe("false");
  });

  it("draws the server's answer: images on, pixels blocked", () => {
    mount(generalState());
    expect(sw("Load images in messages").getAttribute("aria-checked")).toBe("true");
    expect(sw("Block tracking pixels").getAttribute("aria-checked")).toBe("true");
    expect(group("Load images in messages").textContent).toBe("Load images in messages");
  });

  it("writes one image switch at a time and says a refusal on the sheet", async () => {
    const write = held();
    const set = vi.fn(() => write.promise);
    const model = generalState();
    mount({ ...model, images: { blocked: true, fromComputer: false, set } });
    fireEvent.click(sw("Load images in messages"));
    fireEvent.click(sw("Load images in messages"));
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(false);
    await act(async () => write.settle(false));
    expect(screen.getByText(settingsEn.settings.images.failed, { exact: false })).toBeTruthy();
    expect(sw("Load images in messages").getAttribute("aria-checked")).toBe("false");
  });

  it("asks the pixel switch for a block when it is turned on", () => {
    const set = vi.fn(() => Promise.resolve());
    mount({ ...generalState(), pixels: { blocked: false, fromComputer: true, set } });
    expect(group("Block tracking pixels").textContent).toBe("Block tracking pixels");
    fireEvent.click(sw("Block tracking pixels"));
    expect(set).toHaveBeenCalledWith(true);
  });

  it("chooses a language once while its write is out, and says a failed one", async () => {
    const write = held();
    const set = vi.fn(() => write.promise);
    mount({
      ...generalState(),
      language: { value: "en", choices: ["en", "de"], local: true, busy: false, set },
    });
    expect(screen.getByText(settingsEn.settings.languageHintLocal)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Deutsch" }));
    fireEvent.click(screen.getByRole("radio", { name: "Deutsch" }));
    expect(set).toHaveBeenCalledTimes(1);
    await act(async () => write.settle(false));
    expect(screen.getByText(settingsEn.settings.languageFailed, { exact: false })).toBeTruthy();
  });

  it("withholds the language where the shell keeps none", () => {
    mount({ ...generalState(), language: null });
    expect(screen.queryByRole("group", { name: "Language" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Deutsch" })).toBeNull();
  });

  it("says where the look applies, and offers it to every device only where it does not yet", () => {
    const applyAll = vi.fn();
    const model = generalState();
    const { again } = mount(model);
    const all = () => screen.getByRole("radio", { name: generalEn.settingsGeneral.allDevices });
    expect(all().getAttribute("aria-checked")).toBe("true");
    again({ ...model, look: { ...model.look, scope: { governs: "device", busy: false, applyAll } } });
    expect(all().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(all());
    expect(applyAll).toHaveBeenCalledTimes(1);
    again({ ...model, look: { ...model.look, scope: null } });
    expect(screen.queryByRole("radiogroup", { name: generalEn.settingsGeneral.lookScope })).toBeNull();
  });

  it("switches to this device from the Look scope control", () => {
    const pin = vi.fn();
    const model = generalState();
    mount({ ...model, look: { ...model.look, scope: { governs: "all", pin } } });
    fireEvent.click(screen.getByRole("radio", { name: "This device" }));
    expect(pin).toHaveBeenCalledOnce();
  });

  it("chooses a look by its tile, and a press on the chosen one writes nothing", () => {
    const set = vi.fn();
    const model = generalState();
    const { again } = mount({ ...model, look: { ...model.look, set } });
    const tiles = group(generalEn.settingsGeneral.lookChoice);
    fireEvent.click(within(tiles).getByRole("button", { name: /^oh(?:\.|$)/ }));
    expect(set).not.toHaveBeenCalled();
    fireEvent.click(within(tiles).getByRole("button", { name: /^mono/ }));
    expect(set).toHaveBeenCalledWith("mono");
    again({ ...model, look: { ...model.look, face: "mono", set } });
    fireEvent.click(within(group(generalEn.settingsGeneral.lookChoice)).getByRole("button", { name: "oh" }));
    expect(set).toHaveBeenLastCalledWith("paper");
  });

  it("chooses where the subject appears in a conversation", () => {
    const set = vi.fn();
    const model = generalState();
    const { again } = mount({ ...model, subject: { value: "head", set } });
    expect(screen.getByRole("button", { name: "One heading" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "On each message" }));
    expect(set).toHaveBeenCalledWith("each");
    again({ ...model, subject: { value: "each", set } });
    expect(screen.getByRole("button", { name: "On each message" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("sets the text size, the picture quality and what follows a verb by their segments", () => {
    const sizes = vi.fn();
    const quality = vi.fn();
    const after = vi.fn();
    const model = generalState();
    mount({
      ...model,
      textSize: { ...model.textSize, set: sizes },
      imageQuality: { ...model.imageQuality, set: quality },
      afterVerb: { ...model.afterVerb, set: after },
    });
    fireEvent.click(within(group("Text size")).getByRole("button", { name: "125%" }));
    fireEvent.click(within(group("Text size")).getByRole("button", { name: "100%" }));
    fireEvent.click(within(group("Picture quality")).getByRole("button", { name: "Original" }));
    fireEvent.click(
      within(group("After acting on a message")).getByRole("button", { name: "Back to the list" }),
    );
    expect(sizes.mock.calls).toEqual([[125]]);
    expect(quality).toHaveBeenCalledWith("original");
    expect(after).toHaveBeenCalledWith("close");
  });

  it("draws the host's own line at the foot, and nothing where it has none", () => {
    const { again } = mount(generalState());
    expect(screen.queryByText("Default mail app")).toBeNull();
    again({ ...generalState(), defaultMail: () => <p>Default mail app</p> });
    expect(screen.getByText("Default mail app")).toBeTruthy();
  });

  it("reads in German", () => {
    mount(generalState(), "de");
    expect(group(settingsDe.settings.language)).toBeTruthy();
    expect(screen.getByRole("heading", { name: generalDe.settingsGeneral.appearance })).toBeTruthy();
    expect(group(generalDe.settingsGeneral.lookChoice)).toBeTruthy();
  });
});

describe("Mono's palettes", () => {
  const mono = (at: { palette?: string | null; follows?: boolean } = {}, set = vi.fn()) => {
    const model = generalState({ face: "mono", palette: at.palette ?? null, follows: at.follows });
    return { ...model, look: { ...model.look, palette: { value: at.palette ?? null, set } } };
  };

  it("are offered under the looks while Mono is worn, the chosen one named and checked", () => {
    mount(mono({ palette: "everforest" }));
    const row = screen.getByRole("radiogroup", { name: "mono palette" });
    const swatches = within(row).getAllByRole("radio");
    expect(swatches[0]!.getAttribute("aria-label")).toBe("Standard");
    expect(swatches.length).toBeGreaterThan(20);
    const chosen = within(row).getByRole("radio", { name: "Everforest" });
    expect(chosen.getAttribute("aria-checked")).toBe("true");
    expect(chosen.tabIndex).toBe(0);
    expect(swatches.filter((s) => s.tabIndex === 0)).toHaveLength(1);
    expect(group("Palette").textContent).toContain("Everforest");
    // The tile does not claim to follow a desktop theme it does not follow.
    expect(screen.queryByText("follows Omarchy")).toBeNull();
  });

  it("are not offered on paper", () => {
    mount({ ...generalState(), look: { ...generalState().look, palette: { value: null, set: vi.fn() } } });
    expect(screen.queryByRole("radiogroup", { name: "mono palette" })).toBeNull();
  });

  it("give way to the desktop theme where Mono follows it, which the tile says", () => {
    mount(mono({ follows: true }));
    expect(screen.queryByRole("radiogroup", { name: "mono palette" })).toBeNull();
    expect(screen.getByText("follows Omarchy")).toBeTruthy();
  });

  it("are chosen by a press, and by the arrows, Home and End, which move along the row", () => {
    const set = vi.fn();
    mount(mono({}, set));
    const row = screen.getByRole("radiogroup", { name: "mono palette" });
    fireEvent.click(within(row).getByRole("radio", { name: "Nord" }));
    expect(set).toHaveBeenLastCalledWith("nord");
    fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(set).toHaveBeenLastCalledWith(expect.any(String));
    fireEvent.keyDown(row, { key: "End" });
    const swatches = within(row).getAllByRole("radio");
    expect(set).toHaveBeenLastCalledWith(MONO_PALETTES.at(-1)!.slug);
    expect(document.activeElement).toBe(swatches.at(-1));
    fireEvent.keyDown(row, { key: "ArrowLeft" });
    expect(set).toHaveBeenLastCalledWith(expect.any(String));
  });

  it("say Standard in German too", () => {
    mount(mono(), "de");
    const row = screen.getByRole("radiogroup", { name: "mono-Palette" });
    expect(within(row).getAllByRole("radio")[0]!.getAttribute("aria-label")).toBe("Standard");
  });
});

it.each([
  ["images", "Load images in messages"],
  ["pixels", "Block tracking pixels"],
  ["reports", "Send fault reports"],
] as const)("announces a failed %s write on Privacy when it holds the switches", async (choice, label) => {
  const set = async () => {
    throw new Error("refused");
  };
  mount({
    ...generalState(),
    images: { blocked: true, fromComputer: false, set },
    pixels: { blocked: true, fromComputer: false, set },
    reports: { enabled: false, self: false, set },
  });
  await act(async () => {
    fireEvent.click(sw(label));
  });
  const failure = screen.getByText(settingsEn.settings[choice].failed, { exact: false });
  const privacy = screen.getByRole("heading", { name: settingsEn.settings.reports.privacy });
  expect(failure.closest(".oh-settingssheet")).toBe(privacy.closest(".oh-settingssheet"));
});
