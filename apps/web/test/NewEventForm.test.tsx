import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewEventForm } from "../src/components/NewEventForm.js";

function setup() {
  const onCreate = vi.fn().mockResolvedValue(true);
  render(<NewEventForm onCreate={onCreate} nextRank={() => "m"} />);
  return { onCreate, user: userEvent.setup() };
}

describe("NewEventForm", () => {
  it("creates an item with a start and no end as a moment", async () => {
    const { onCreate, user } = setup();
    await user.type(screen.getByLabelText("Event title"), "Bedtime");
    await user.click(screen.getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    const content = onCreate.mock.calls[0]![0];
    expect(content.endTime).toBeUndefined();
    expect(content).not.toHaveProperty("continuous");
  });

  it("creates a continuous item when asked", async () => {
    const { onCreate, user } = setup();
    await user.type(screen.getByLabelText("Event title"), "Reading");
    await user.click(screen.getByRole("checkbox", { name: /continuous/i }));
    await user.click(screen.getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ continuous: true });
    // The form resets to a moment for the next item.
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /continuous/i })).not.toBeChecked());
  });

  it("only offers Continuous while there is no end", async () => {
    const { user } = setup();
    expect(screen.getByRole("checkbox", { name: /continuous/i })).toBeInTheDocument();
    await user.type(screen.getByLabelText("End time (optional)"), "2030-01-01T10:00");
    expect(screen.queryByRole("checkbox", { name: /continuous/i })).toBeNull();
  });

  it("adds once while adding, and the button keeps focus", async () => {
    // Regression (#88): the button was natively disabled meanwhile, which
    // drops focus.
    const { onCreate, user } = setup();
    let finish!: (saved: boolean) => void;
    onCreate.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
    await user.type(screen.getByLabelText("Event title"), "Lunch");
    await user.click(screen.getByRole("button", { name: "Add event" }));
    await user.click(screen.getByRole("button", { name: "Adding…" }));
    expect(onCreate).toHaveBeenCalledTimes(1);

    finish(true);
    expect(await screen.findByRole("button", { name: "Add event" })).toHaveFocus();
  });

  it("refuses a repeat that ends before the event starts", async () => {
    const { onCreate, user } = setup();
    await user.type(screen.getByLabelText("Event title"), "Water plants");
    fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "2027-03-10T09:00" } });
    await user.click(screen.getByRole("button", { name: /repeat/i }));
    fireEvent.change(screen.getByLabelText("Repeat until"), { target: { value: "2027-03-09" } });
    await user.click(screen.getByRole("button", { name: "Add event" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/can't end before the event starts/i);
    expect(onCreate).not.toHaveBeenCalled();

    // Its first day can be its last.
    fireEvent.change(screen.getByLabelText("Repeat until"), { target: { value: "2027-03-10" } });
    await user.click(screen.getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  describe("what is typed while an item is being saved", () => {
    /** Saving takes until `finish` is called. */
    async function saving() {
      const { onCreate, user } = setup();
      let finish!: (saved: boolean) => void;
      onCreate.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
      const title = screen.getByLabelText<HTMLInputElement>("Event title");
      await user.type(title, "Breakfast");
      await user.type(screen.getByLabelText("End time (optional)"), "2099-01-01T10:00");
      await user.type(title, "{Enter}");
      const done = async (saved: boolean) => {
        finish(saved);
        await screen.findByRole("button", { name: /^Add (event|goal)$/ });
      };
      return { user, title, done, onCreate };
    }
    const end = () => screen.queryByLabelText<HTMLInputElement>("End time (optional)")?.value;

    it("stays, and the rest goes", async () => {
      const { user, title, done } = await saving();
      await user.clear(title);
      await user.type(title, "Lunch with Sam");
      fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "2099-02-01T12:00" } });
      await done(true);
      expect(title).toHaveValue("Lunch with Sam");
      expect(title).toHaveFocus();
      expect(screen.getByLabelText<HTMLInputElement>("Start time").value).toMatch(/^2099-02-01T12:00/);
      expect(end()).toBe("");
    });

    it("stays when it is the same as before", async () => {
      const { user, title, done } = await saving();
      await user.clear(title);
      await user.type(title, "Breakfast");
      await done(true);
      expect(title).toHaveValue("Breakfast");
    });

    it("stays when it is a goal, and the next item is on its own again", async () => {
      const { user, title, done, onCreate } = await saving();
      await user.click(screen.getByRole("checkbox", { name: /^No time/ }));
      await done(true);
      expect(title).toHaveValue("");
      expect(screen.getByRole("checkbox", { name: /^No time/ })).toBeChecked();
      onCreate.mockResolvedValue(true);
      await user.type(title, "Learn to sew{Enter}");
      await waitFor(() => expect(title).toHaveValue(""));
      expect(screen.getByRole("checkbox", { name: /^No time/ })).not.toBeChecked();
    });

    it("isn't the repeat, when that only moved along with the start", async () => {
      const { onCreate, user } = setup();
      let finish!: (saved: boolean) => void;
      onCreate.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
      const start = screen.getByLabelText<HTMLInputElement>("Start time");
      fireEvent.change(start, { target: { value: "2099-01-05T09:00" } });
      await user.click(screen.getByRole("button", { name: /repeat/i }));
      await user.selectOptions(screen.getByRole("combobox", { name: "Repeat unit" }), "MONTHLY");
      // Such as "the first Monday".
      const on = screen.getByRole<HTMLSelectElement>("combobox", { name: "Repeat on" });
      await user.selectOptions(on, on.options[1]!);
      await user.type(screen.getByLabelText("Event title"), "Rent{Enter}");
      const sent = onCreate.mock.calls[0]![0].recurrence;
      expect(sent).toMatchObject({ freq: "MONTHLY", byDay: [expect.any(String)] });
      fireEvent.change(start, { target: { value: "2099-01-20T09:00" } });
      finish(true);
      await screen.findByRole("button", { name: "Add event" });
      expect(start.value).toMatch(/^2099-01-20T09:00/);
      expect(screen.queryByRole("combobox", { name: "Repeat unit" })).toBeNull();
    });

    it("stays with everything else when saving fails", async () => {
      const { user, title, done } = await saving();
      await user.type(title, " at home");
      await done(false);
      expect(title).toHaveValue("Breakfast at home");
      expect(end()).toMatch(/^2099-01-01T10:00/);
    });
  });
});
