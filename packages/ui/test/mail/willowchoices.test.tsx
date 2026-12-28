/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContactCard } from "../../src/mail/Reading/ContactCard.js";
import { MenuItem } from "../../src/base/Overlays/MenuItem.js";

afterEach(cleanup);

function card() {
  const onClose = vi.fn();
  const onChange = vi.fn();
  render(
    <ContactCard
      open
      label="Contact"
      onClose={onClose}
      person={{ name: "Sam", address: "sam" }}
      scope={{
        label: "Scope",
        value: "sender",
        options: [
          { value: "sender", label: "Sender" },
          { value: "domain", label: "Domain" },
        ],
        onChange,
      }}
    >
      <MenuItem>All mail</MenuItem>
    </ContactCard>,
  );
  return { onClose, onChange };
}

it.each(["ArrowDown", "End"])("%s moves the choice and the focus to Domain, not to All mail", (key) => {
  const { onClose, onChange } = card();
  const sender = screen.getByRole("radio", { name: "Sender" });
  sender.focus();
  fireEvent.keyDown(sender, { key, cancelable: true });
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith("domain");
  expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Domain" }));
  expect(onClose).not.toHaveBeenCalled();
});

it("ArrowRight moves the choice and the focus to Domain, not to All mail", () => {
  const { onClose, onChange } = card();
  const sender = screen.getByRole("radio", { name: "Sender" });
  sender.focus();
  fireEvent.keyDown(sender, { key: "ArrowRight", cancelable: true });
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith("domain");
  expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Domain" }));
  expect(onClose).not.toHaveBeenCalled();
});
