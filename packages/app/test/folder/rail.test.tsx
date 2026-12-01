/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FolderRail, type FolderRailProps } from "../../src/folder/index.js";
import { draw, inWords, msg, WORDS } from "../places/lists-world.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };

/** THE RAIL'S FOLDERS: the shelf, All folders in place, a folder's menu, and the drop while a row is dragged. */

const folder = (name: string, mailboxId = "mb"): FolderEntity => ({
  id: `${mailboxId}:${name}`,
  name,
  mailboxId,
  mailbox: `${mailboxId}@ex.example`,
});
const FOLDERS = [
  "Archive",
  "Clients",
  "Clients/Gartenlokal Rosa",
  "Clients/Hostwerk",
  "Receipts 2026",
  "Steuern 2009",
  "Steuern 2010",
  "Workshops",
  "Zines",
].map((name) => folder(name));
const MAIL: EngineMessage[] = [
  msg({ id: "u1", folder: "Clients/Hostwerk", unread: true }),
  msg({ id: "u2", folder: "Clients/Hostwerk", unread: true }),
  msg({ id: "u3", folder: "Zines", unread: true }),
  msg({ id: "r1", folder: "Zines", unread: false }),
];

interface Said {
  went: string[];
  pins: string[];
}

function Rail(props: {
  said: Said;
  pinned?: string[];
  recent?: string[];
  open?: string | null;
  drag?: FolderRailProps["drag"];
  folders?: FolderEntity[];
  narrow?: boolean;
  scope?: string;
  writable?: FolderRailProps["writable"];
}) {
  const [pinned, setPinned] = useState(props.pinned ?? []);
  return (
    <FolderRail
      folders={props.folders ?? FOLDERS}
      narrow={props.narrow}
      scope={props.scope}
      writable={props.writable}
      messages={MAIL}
      shelf={{
        pinned,
        recent: props.recent ?? [],
        pin: (key) => {
          props.said.pins.push(`pin ${key}`);
          setPinned((was) => [...was, key]);
        },
        unpin: (key) => {
          props.said.pins.push(`unpin ${key}`);
          setPinned((was) => was.filter((k) => k !== key));
        },
      }}
      open={props.open ?? null}
      go={(f) => props.said.went.push(f.name)}
      drag={props.drag ?? null}
    />
  );
}

const fresh = (): Said => ({ went: [], pins: [] });
/** The shelf's folders, as the rail lists them: the entries between Folders and All folders. */
function shelfNames(): string[] {
  const entries = [...document.querySelectorAll<HTMLElement>(".oh-railentry")];
  const names = entries.map((e) => e.querySelector(".oh-railentry-name")?.textContent ?? "");
  return names.slice(1, names.indexOf("All folders"));
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("the rail's folders", () => {
  it("stand the shelf: the pinned ones first, then the open one, the ones used last and the tree's first level in the tree's order; a press opens one", () => {
    const said = fresh();
    draw(<Rail said={said} pinned={["mb|Zines"]} open="mb|Workshops" recent={["mb|Steuern 2010"]} />);
    expect(shelfNames()).toEqual([
      "Zines",
      "Archive",
      "Clients",
      "Receipts 2026",
      "Steuern 2009",
      "Steuern 2010",
      "Workshops",
    ]);
    expect(screen.getByRole("button", { name: "Workshops" }).getAttribute("aria-current")).toBe("page");
    // A folder with unread mail says how much, in its name for a screen reader too.
    expect(screen.getByRole("button", { name: "Zines, 1 unread" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Steuern 2010" }));
    expect(said.went).toEqual(["Steuern 2010"]);
  });

  it("opens All folders in place, never a place: a branch opens its folders, a shut one counts its unread", () => {
    const said = fresh();
    draw(<Rail said={said} pinned={["mb|Zines"]} />);
    const all = screen.getByRole("button", { name: /All folders/ });
    expect(all.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(all);
    const tree = screen.getByRole("tree", { name: "All folders" });
    // Clients is shut: it counts the unread mail of what lies in it, and its folders do not stand.
    expect(within(tree).getByRole("button", { name: "Clients, 2 unread" })).toBeTruthy();
    expect(within(tree).queryByRole("button", { name: /Hostwerk/ })).toBeNull();
    fireEvent.click(within(tree).getByRole("button", { name: "Expand Clients" }));
    expect(within(tree).getByRole("button", { name: "Hostwerk, 2 unread" })).toBeTruthy();
    expect(within(tree).getByRole("button", { name: "Clients" })).toBeTruthy();
    fireEvent.click(within(tree).getByRole("button", { name: "Hostwerk, 2 unread" }));
    expect(said.went).toEqual(["Clients/Hostwerk"]);
  });

  it.each([
    ["full", false],
    ["narrow", true],
  ])("the %s rail caps indentation at five levels and still opens a deeper folder", (_layout, narrow) => {
    const said = fresh();
    const names = ["Archive", "Travel", "Europe", "France", "Lyon", "Visits", "Receipts"];
    const folders = names.map((_, i) => folder(names.slice(0, i + 1).join("/")));
    draw(<Rail said={said} folders={folders} narrow={narrow} />);
    fireEvent.click(screen.getByRole("button", { name: "All folders" }));
    const tree = screen.getByRole("tree", { name: "All folders" });
    for (const name of names.slice(0, -1)) {
      fireEvent.click(within(tree).getByRole("button", { name: `Expand ${name}` }));
    }
    const row = (name: string) => within(tree).getByRole("button", { name });
    const depth = (name: string) => row(name).parentElement?.style.getPropertyValue("--oh-folderfold-depth");
    expect(depth("Lyon")).toBe("4");
    expect(depth("Visits")).toBe("5");
    expect(depth("Receipts")).toBe("5");
    fireEvent.click(row("Receipts"));
    expect(said.went).toEqual([names.join("/")]);
  });

  it("a folder's menu pins it to the shelf, and on a pinned one takes the pin off", () => {
    const said = fresh();
    draw(<Rail said={said} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Receipts 2026" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    expect(said.pins).toEqual(["pin mb|Receipts 2026"]);
    expect(shelfNames()[0]).toBe("Receipts 2026");
    fireEvent.contextMenu(screen.getByRole("button", { name: "Receipts 2026" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    expect(said.pins).toEqual(["pin mb|Receipts 2026", "unpin mb|Receipts 2026"]);
  });

  it("while a row is dragged, each folder that takes it says so, the one under the pointer most", () => {
    draw(<Rail said={fresh()} drag={{ over: "mb|Clients", takes: (f) => f.name !== "Archive" }} />);
    const drop = (name: string) => screen.getByRole("button", { name }).getAttribute("data-drop");
    expect(drop("Clients")).toBe("over");
    expect(drop("Receipts 2026")).toBe("ready");
    expect(drop("Archive")).toBeNull();
    cleanup();
    draw(<Rail said={fresh()} />);
    expect(document.querySelectorAll("[data-drop]")).toHaveLength(0);
  });

  it("speaks German", () => {
    draw(<Rail said={fresh()} />, "de");
    expect(screen.getByRole("button", { name: /Alle Ordner/ })).toBeTruthy();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Archive" }));
    expect(screen.getByRole("menuitem", { name: "Anheften" })).toBeTruthy();
  });

  it("keeps a folder in its place on the shelf when it is opened: it never jumps to the top", () => {
    const said = fresh();
    const { rerender } = draw(<Rail said={said} />);
    const before = shelfNames();
    fireEvent.click(screen.getByRole("button", { name: "Steuern 2009" }));
    rerender(inWords(<Rail said={said} open="mb|Steuern 2009" recent={["mb|Steuern 2009"]} />));
    expect(shelfNames()).toEqual(before);
    expect(screen.getByRole("button", { name: "Steuern 2009" }).getAttribute("aria-current")).toBe("page");
  });

  it("lists every folder once while All folders is open: the shelf steps aside for the tree", () => {
    draw(<Rail said={fresh()} />);
    fireEvent.click(screen.getByRole("button", { name: /All folders/ }));
    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Zines/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /All folders/ }));
    expect(shelfNames()).toHaveLength(7);
  });

  it("remembers what the person shut and opened across a reload: the group, All folders, and a branch", async () => {
    draw(<Rail said={fresh()} scope="acct" />);
    fireEvent.click(screen.getByRole("button", { name: /All folders/ }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Clients" }));
    cleanup();
    draw(<Rail said={fresh()} scope="acct" />);
    expect(await screen.findByRole("tree", { name: "All folders" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Collapse Clients" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Folders" }));
    cleanup();
    draw(<Rail said={fresh()} scope="acct" />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Folders" }).getAttribute("aria-expanded")).toBe("false"),
    );
    expect(screen.queryByRole("tree")).toBeNull();
  });

  it("leaves a branch the person shut shut when the page opens again on a folder inside it", async () => {
    draw(<Rail said={fresh()} scope="acct" open="mb|Clients/Hostwerk" />);
    fireEvent.click(screen.getByRole("button", { name: /All folders/ }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Clients" }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Clients" }));
    cleanup();
    draw(<Rail said={fresh()} scope="acct" open="mb|Clients/Hostwerk" />);
    expect(await screen.findByRole("button", { name: "Expand Clients" })).toBeTruthy();
  });

  it("names a new folder in a line of the rail with the folder's sign, and Enter makes it", () => {
    const ran: unknown[] = [];
    const writable: FolderRailProps["writable"] = {
      mailboxes: [{ id: "mb", label: "mb@ex.example" }],
      summary: async () => null,
      run: (act) => ran.push(act),
    };
    render(
      <TextProvider locale="en" messages={{ ...WORDS.en, ...frameEn } as Messages} timeZone="UTC">
        <Rail said={fresh()} writable={writable} />
      </TextProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /All folders/ }));
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const field = screen.getByRole("textbox", { name: "Folder name" });
    expect(field.getAttribute("placeholder")).toBe("Folder name");
    expect(field.closest(".oh-railfield")?.querySelector(".oh-railentry-sign")).toBeTruthy();
    fireEvent.change(field, { target: { value: "Clients" } });
    expect(screen.getByRole("status").textContent).not.toBe("");
    fireEvent.change(field, { target: { value: "Quarterly" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(ran).toEqual([expect.objectContaining({ kind: "folder_create", name: "Quarterly" })]);
  });

  it("carries each folder's box for a dragged letter: its id, mailbox and path", () => {
    draw(<Rail said={fresh()} />);
    const box = screen.getByRole("button", { name: "Archive" }).closest<HTMLElement>("[data-rail-folder]");
    expect(box?.dataset).toMatchObject({
      railFolder: "mb:Archive",
      railFolderMailbox: "mb",
      railFolderName: "Archive",
    });
  });
});
