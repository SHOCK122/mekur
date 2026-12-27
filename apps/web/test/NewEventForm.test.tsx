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
});
