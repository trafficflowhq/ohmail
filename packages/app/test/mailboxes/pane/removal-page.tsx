import { useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { Removal } from "../../../src/mailboxes/pane/Removal.js";
import { TextProvider } from "../../../src/text/index.js";
import messages from "../../../messages/mailboxes.en.json" with { type: "json" };

function RemovalPage() {
  const [erase, choose] = useState(false);
  const [open, setOpen] = useState(true);
  const model = {
    removal: {
      removing: { id: "second", address: "Work", erase, typed: "" },
      choose,
      close: () => setOpen(false),
    },
    gated: { state: { at: "idle" } },
    refused: null,
  };
  const props = { model, verbs: { erase: true } } as ComponentProps<typeof Removal>;
  return open ? <Removal {...props} /> : null;
}

const root = document.documentElement;
root.dataset.device = window.innerWidth < 600 ? "phone" : "desktop";
root.dataset.face = "paper";
root.dataset.scheme = "light";
root.dataset.rm = "1";
createRoot(document.getElementById("root")!).render(
  <TextProvider locale="en" messages={messages as never} timeZone="UTC">
    <div className="oh-root">
      <RemovalPage />
    </div>
  </TextProvider>,
);
