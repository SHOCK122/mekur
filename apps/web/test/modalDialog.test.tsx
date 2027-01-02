import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ModalDialog } from "../src/components/ModalDialog.js";

// The browser says that it closed a dialog a few ms after it did. Another one
// opened in between would then be closed by that.
it("on Escape its owner closes it, and not the browser", () => {
  const onClose = vi.fn();
  render(
    <ModalDialog label="Arrange" onClose={onClose} returnFocus={() => {}}>
      <button>Close</button>
    </ModalDialog>
  );
  // False when the browser is told not to close it.
  expect(fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }))).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
});
