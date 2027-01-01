import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Timeline } from "../src/components/Timeline.js";
import { LAYOUT_KEY, loadLayout, saveLayout } from "../src/lib/timelineLayout.js";
import { DEFAULT_ORIENTATION, type Orientation } from "../src/lib/timeline.js";

afterEach(() => vi.restoreAllMocks());

const viewport = () => screen.getByLabelText("Timeline events");
const open = () => render(<Timeline events={[]} onEditEvent={() => {}} />);

describe("the timeline's layout", () => {
  it("is vertical unless chosen otherwise: later further down, stacking from the left", () => {
    open();
    expect(viewport()).toHaveClass("timeline-vertical", "direction-forward", "base-left");
    // Nothing is stored that nobody chose.
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });

  it("is remembered with its base", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("button", { name: /layout options/i }));
    await user.selectOptions(screen.getByLabelText(/^layout$/i), "horizontal:reverse");
    await user.selectOptions(screen.getByLabelText(/^base$/i), "top");
    cleanup();
    open();
    expect(viewport()).toHaveClass("timeline-horizontal", "direction-reverse", "base-top");
  });

  it.each([
    "",
    "not JSON",
    "null",
    "[]",
    '"vertical"',
    "{}",
    '{"axis":"vertical","direction":"forward"}',
    '{"axis":"vertical","direction":"forward","base":"top"}',
    '{"axis":"vertical","direction":"sideways","base":"left"}',
    '{"axis":"diagonal","direction":"forward","base":"left"}',
  ])("is the default when what was saved is %s", (saved) => {
    localStorage.setItem(LAYOUT_KEY, saved);
    expect(loadLayout()).toEqual(DEFAULT_ORIENTATION);
  });

  it("can be chosen without storage", () => {
    const layout: Orientation = { axis: "horizontal", direction: "forward", base: "top" };
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(() => saveLayout(layout)).not.toThrow();
    expect(loadLayout()).toEqual(DEFAULT_ORIENTATION);
  });
});
