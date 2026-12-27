import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, within, fireEvent, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Timeline } from "../src/components/Timeline.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import { followStart, repeatPatterns, withPattern } from "../src/lib/recurrence.js";

function makeEvent(overrides: Partial<DecryptedEvent> = {}): DecryptedEvent {
  const start = new Date(Date.now() + 60 * 60 * 1000);
  return {
    id: "e1",
    title: "Standup",
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + 30 * 60 * 1000).toISOString(),
    canEdit: true,
    ...overrides,
  } as DecryptedEvent;
}

describe("Timeline", () => {
  it("renders an event inside the current view", () => {
    render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} />);
    expect(screen.getByTestId("event-modal-e1")).toBeInTheDocument();
    expect(screen.getByText("Standup")).toBeInTheDocument();
  });

  it("draws an event already in progress at the start of the view", () => {
    // Regression: an event was drawn only while its *start* was in view.
    // The default day view spans now-12h to now+12h; this one began 13h
    // ago and ends 11h ago.
    const start = new Date(Date.now() - 13 * 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({
            title: "Overnight",
            startTime: start.toISOString(),
            endTime: new Date(start.getTime() + 2 * 60 * 60 * 1000).toISOString(),
          }),
        ]}
        onEditEvent={() => {}}
      />
    );
    const modal = screen.getByTestId("event-modal-e1");
    expect(screen.getByText("Overnight")).toBeInTheDocument();
    // Clipped at the view's edge, with its label there too.
    expect(parseFloat(modal.style.left)).toBe(0);
    // Both edges stay draggable, as for an event running past the end.
    expect(within(modal).getByLabelText("Adjust start of Overnight")).toBeInTheDocument();
    expect(within(modal).getByLabelText("Adjust end of Overnight")).toBeInTheDocument();
  });

  it("defaults to a one-day scale", () => {
    render(<Timeline events={[]} onEditEvent={() => {}} />);
    expect(screen.getByText("1 day")).toBeInTheDocument();
  });

  it("zooms to human-significant scales rather than arbitrary spans", async () => {
    const user = userEvent.setup();
    render(<Timeline events={[]} onEditEvent={() => {}} />);
    // Zooming out doubles the span to 2 days, whose nearest
    // human-significant scale is 3 days -- not an arbitrary "2 days".
    await user.click(screen.getByRole("button", { name: /zoom out/i }));
    expect(screen.getByText("3 days")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /zoom in/i }));
    expect(screen.getByText("1 day")).toBeInTheDocument();
  });

  it("draws gridlines behind the events, hidden from screen readers", () => {
    render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} />);
    const grid = within(screen.getByRole("group", { name: "Timeline events" })).getByTestId("timeline-grid");
    expect(grid).toHaveAttribute("aria-hidden", "true");
    expect(grid.querySelectorAll("path").length).toBeGreaterThan(1);
    expect(grid.compareDocumentPosition(screen.getByTestId("event-modal-e1"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("gives screen readers the earliest day in view, and hides the gridline labels from them", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 5, 11) });
    try {
      render(<Timeline events={[]} onEditEvent={() => {}} />);
      const strip = screen.getByTestId("timeline-labels");
      expect(strip).toHaveAttribute("aria-hidden", "true");
      // Outside the part that scrolls, so it stays put.
      expect(screen.getByRole("group", { name: "Timeline events" })).not.toContainElement(strip);
      const day = screen.getByTestId("day-in-view");
      const full = (date: Date) => date.toLocaleDateString(undefined, { dateStyle: "full" });
      expect(day).toHaveTextContent(full(new Date(2027, 0, 4)));
      // Ordinary text: moving the view doesn't announce it.
      expect(day.closest("[aria-live], [role=status]")).toBeNull();
      const later = screen.getByRole("button", { name: "Move forward in time" });
      for (let i = 0; i < 4; i++) await userEvent.setup().click(later);
      expect(day).toHaveTextContent(full(new Date(2027, 0, 5)));
    } finally {
      vi.useRealTimers();
    }
  });

  describe("zoom buttons", () => {
    const press = {
      click: (user: ReturnType<typeof userEvent.setup>) => user.click(document.activeElement!),
      Enter: (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Enter}"),
      Space: (user: ReturnType<typeof userEvent.setup>) => user.keyboard(" "),
    };

    it.each(Object.keys(press) as (keyof typeof press)[])("− zooms out and + zooms in, by %s", async (how) => {
      const user = userEvent.setup();
      render(<Timeline events={[]} onEditEvent={() => {}} />);
      // Tab order follows the screen: − on the left, + on the right.
      await user.tab();
      expect(document.activeElement).toHaveTextContent("−");
      expect(document.activeElement).toHaveAccessibleName("Zoom out");
      await press[how](user);
      expect(screen.getByText("3 days")).toBeInTheDocument();
      await press[how](user);
      expect(screen.getByText("3 days")).toBeInTheDocument();
      await user.tab();
      expect(document.activeElement).toHaveTextContent("+");
      expect(document.activeElement).toHaveAccessibleName("Zoom in");
      await press[how](user);
      await press[how](user);
      expect(screen.getByText("1 day")).toBeInTheDocument();
      await press[how](user);
      expect(screen.getByText("12 hours")).toBeInTheDocument();
    });
  });

  it("clicking the event name opens editing", async () => {
    const onEdit = vi.fn();
    const user = userEvent.setup();
    render(<Timeline events={[makeEvent()]} onEditEvent={onEdit} />);
    await user.click(screen.getByText("Standup"));
    expect(onEdit).toHaveBeenCalled();
    expect(onEdit.mock.calls[0]![0]).toBe("e1");
  });

  it("gives an untitled event a clickable square instead of an unhittable label", async () => {
    const onEdit = vi.fn();
    const user = userEvent.setup();
    render(<Timeline events={[makeEvent({ title: "" })]} onEditEvent={onEdit} />);
    // The resize handles also mention "untitled event", so target the
    // square specifically rather than by loose text match.
    const square = screen.getByLabelText("Untitled event");
    expect(square).toBeInTheDocument();
    await user.click(square);
    expect(onEdit).toHaveBeenCalled();
    expect(onEdit.mock.calls[0]![0]).toBe("e1");
  });

  it("marks an important event with more than colour alone", () => {
    render(<Timeline events={[makeEvent({ important: true })]} onEditEvent={() => {}} />);
    const modal = screen.getByTestId("event-modal-e1");
    // WCAG 1.4.1: colour cannot be the only signal. There must be text for
    // screen readers and a non-colour visual marker.
    expect(within(modal).getByText(/important:/i)).toBeInTheDocument();
    expect(modal.className).toContain("event-modal-important");
  });

  it("keeps the label out of the fading background so it stays readable", () => {
    render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} />);
    const modal = screen.getByTestId("event-modal-e1");
    // The gradient lives on a separate, aria-hidden fill element; the
    // label is a sibling at full opacity rather than inside it.
    const fill = modal.querySelector(".event-modal-fill");
    expect(fill).toBeTruthy();
    expect(fill!.getAttribute("aria-hidden")).toBe("true");
    expect(fill!.contains(screen.getByText("Standup"))).toBe(false);
  });

  it("offers all four layouts and keeps the base perpendicular to time", async () => {
    const user = userEvent.setup();
    render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} />);
    // Layout controls are behind a disclosure to keep the toolbar quiet.
    await user.click(screen.getByRole("button", { name: /layout options/i }));

    const layout = screen.getByLabelText(/^layout$/i);
    const base = screen.getByLabelText(/^base$/i);
    // Horizontal offers bottom/top only.
    expect(within(base).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "bottom",
      "top",
    ]);

    await user.selectOptions(layout, "vertical:forward");
    // Switching axis must switch the valid bases too, or events would
    // stack along the time axis itself.
    expect(within(screen.getByLabelText(/^base$/i)).getAllByRole("option").map((o) => o.textContent))
      .toEqual(["left", "right"]);
  });

  it("stacks overlapping events into separate lanes", () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    const overlapping = [
      makeEvent({ id: "a", title: "A", rank: "A", startTime: start.toISOString() }),
      makeEvent({ id: "b", title: "B", rank: "B", startTime: start.toISOString() }),
      makeEvent({ id: "c", title: "C", rank: "C", startTime: start.toISOString() }),
    ];
    render(<Timeline events={overlapping} onEditEvent={() => {}} />);
    const lanes = ["a", "b", "c"].map((id) =>
      screen.getByTestId(`event-modal-${id}`).getAttribute("data-lane")
    );
    expect(new Set(lanes).size).toBe(3);
  });

  describe("labels never overlap", () => {
    const hour = 60 * 60 * 1000;
    // Near the middle of the default one-day view (800px wide in jsdom,
    // so about 108 seconds per pixel).
    const at = (offsetHours: number) => new Date(Date.now() + offsetHours * hour);
    const lane = (id: string) => Number(screen.getByTestId(`event-modal-${id}`).getAttribute("data-lane"));

    function measureLabels(size: (key: string) => { width: number; height: number }) {
      const original = HTMLElement.prototype.getBoundingClientRect;
      return vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: HTMLElement) {
          const key = this.dataset.labelKey;
          if (!key) return original.call(this);
          const { width, height } = size(key);
          return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON() {} } as DOMRect;
        });
    }

    it("keeps an event out of the lane of a long name it would run into", () => {
      // Regression: every label was assumed to be 90px wide, so a long
      // name on a short event ran over the next event's name in its lane.
      render(
        <Timeline
          events={[
            makeEvent({
              id: "long",
              title: "Quarterly planning with the whole team",
              rank: "A",
              startTime: at(-6).toISOString(),
              endTime: new Date(at(-6).getTime() + 10 * 60_000).toISOString(),
            }),
            makeEvent({
              id: "next",
              title: "Lunch",
              rank: "B",
              startTime: at(-2).toISOString(),
              endTime: at(-1).toISOString(),
            }),
          ]}
          onEditEvent={() => {}}
        />
      );
      expect(lane("next")).not.toBe(lane("long"));
    });

    it("lets a short name share the lane once the event before it is over", () => {
      render(
        <Timeline
          events={[
            makeEvent({ id: "a", title: "A", rank: "A", startTime: at(-6).toISOString(), endTime: at(-5).toISOString() }),
            makeEvent({ id: "b", title: "B", rank: "B", startTime: at(-4).toISOString(), endTime: at(-3).toISOString() }),
          ]}
          onEditEvent={() => {}}
        />
      );
      expect(lane("b")).toBe(lane("a"));
    });

    it("lays out by the labels' measured size once they are rendered", async () => {
      // Names render wider than estimated (a wide font, say): 600px, about
      // 18 hours of this view. Four hours apart, the estimate alone would
      // let them share a lane.
      const spy = measureLabels(() => ({ width: 600, height: 20 }));
      try {
        render(
          <Timeline
            events={[
              makeEvent({ id: "a", title: "A", rank: "A", startTime: at(-8).toISOString(), endTime: at(-7).toISOString() }),
              makeEvent({ id: "b", title: "B", rank: "B", startTime: at(-3).toISOString(), endTime: at(-2).toISOString() }),
            ]}
            onEditEvent={() => {}}
          />
        );
        await waitFor(() => expect(lane("b")).not.toBe(lane("a")));
      } finally {
        spy.mockRestore();
      }
    });

    it("makes lanes at least as thick as the labels, e.g. with enlarged text", async () => {
      const spy = measureLabels(() => ({ width: 60, height: 44 }));
      try {
        render(
          <Timeline
            events={[
              makeEvent({ id: "a", title: "A", rank: "A", startTime: at(1).toISOString() }),
              makeEvent({ id: "b", title: "B", rank: "B", startTime: at(1).toISOString() }),
            ]}
            onEditEvent={() => {}}
          />
        );
        await waitFor(() =>
          expect(parseFloat(screen.getByTestId("event-modal-a").style.height)).toBe(44)
        );
        const tops = ["a", "b"].map((id) => parseFloat(screen.getByTestId(`event-modal-${id}`).style.top));
        expect(Math.abs(tops[0]! - tops[1]!)).toBe(44);
      } finally {
        spy.mockRestore();
      }
    });

    it("keeps each event in its own lane, with only the fill reaching the base", () => {
      // Regression: the whole event was drawn from its lane to the base,
      // so its resize handles and body lay over the events in the lanes
      // below -- and a name overhanging into a later event's box was
      // painted under it.
      render(
        <Timeline
          events={[
            makeEvent({ id: "a", title: "A", rank: "A", startTime: at(1).toISOString() }),
            makeEvent({ id: "b", title: "B", rank: "B", startTime: at(1).toISOString() }),
          ]}
          onEditEvent={() => {}}
        />
      );
      const upper = lane("a") > lane("b") ? "a" : "b";
      const modal = screen.getByTestId(`event-modal-${upper}`);
      expect(parseFloat(modal.style.height)).toBe(28);
      const fill = modal.querySelector<HTMLElement>(".event-modal-fill")!;
      // Base at the bottom: the fill reaches one lane further down.
      expect(parseFloat(fill.style.bottom)).toBe(-28);
    });

    it("places each label in its own lane when the base is on the left", async () => {
      // Regression: the label sat at the corner of a modal that reached
      // the base, and with the base on the left that corner *is* the base,
      // so every overlapping event's name was drawn at the same place.
      const user = userEvent.setup();
      render(
        <Timeline
          events={[
            makeEvent({ id: "a", title: "A", rank: "A", startTime: at(1).toISOString() }),
            makeEvent({ id: "b", title: "B", rank: "B", startTime: at(1).toISOString() }),
          ]}
          onEditEvent={() => {}}
        />
      );
      await user.click(screen.getByRole("button", { name: /layout options/i }));
      await user.selectOptions(screen.getByLabelText(/^layout$/i), "vertical:forward");
      await user.selectOptions(screen.getByLabelText(/^base$/i), "left");
      const lefts = ["a", "b"].map((id) => parseFloat(screen.getByTestId(`event-modal-${id}`).style.left));
      expect(lefts.sort((x, y) => x - y)).toEqual([0, 28]);
      for (const id of ["a", "b"]) {
        // The label is anchored inside its own modal, not offset from it.
        expect(within(screen.getByTestId(`event-modal-${id}`)).getByRole("button").style.left).toBe("");
      }
    });

    it("keys measured sizes by the text actually shown", async () => {
      // " Review" renders a leading space that "Review" doesn't, so the two
      // must not share a measurement.
      const spy = measureLabels((key) => ({ width: key.startsWith("! ") ? 900 : 10, height: 20 }));
      try {
        render(
          <Timeline
            events={[
              makeEvent({ id: "a", title: " Review", important: true, rank: "A", startTime: at(-8).toISOString(), endTime: at(-7).toISOString() }),
              makeEvent({ id: "b", title: "Review", important: true, rank: "B", startTime: at(-3).toISOString(), endTime: at(-2).toISOString() }),
            ]}
            onEditEvent={() => {}}
          />
        );
        await waitFor(() => expect(lane("b")).not.toBe(lane("a")));
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("puts the higher-ranked event further from the base", () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({ id: "low", title: "Low", rank: "A", startTime: start.toISOString() }),
          makeEvent({ id: "high", title: "High", rank: "Z", startTime: start.toISOString() }),
        ]}
        onEditEvent={() => {}}
      />
    );
    const lowLane = Number(screen.getByTestId("event-modal-low").getAttribute("data-lane"));
    const highLane = Number(screen.getByTestId("event-modal-high").getAttribute("data-lane"));
    expect(highLane).toBeGreaterThan(lowLane);
  });

  it("renders a continuous event with a future-fading treatment", () => {
    render(<Timeline events={[makeEvent({ endTime: undefined, continuous: true })]} onEditEvent={() => {}} />);
    const modal = screen.getByTestId("event-modal-e1");
    expect(modal.className).toContain("event-modal-open-ended");
    expect(modal.className).not.toContain("event-modal-moment");
    expect(modal.querySelector(".fade-open-ended")).toBeTruthy();
    // Runs to the edge of the view: jsdom's viewport is 800px wide, and
    // the event starts an hour past the middle of a day.
    expect(parseFloat(modal.style.width)).toBeGreaterThan(300);
    expect(screen.getByRole("button", { name: "Standup" })).toHaveAccessibleDescription(/^Continuous, no end\./);
    expect(screen.getByRole("separator", { name: "Adjust end of Standup" })).toBeInTheDocument();
  });

  describe("moments", () => {
    it("draw an item with a start and no end as a mark at its start, not to the edge", () => {
      render(<Timeline events={[makeEvent({ endTime: undefined })]} onEditEvent={() => {}} />);
      const modal = screen.getByTestId("event-modal-e1");
      expect(modal.className).toContain("event-modal-moment");
      expect(modal.className).not.toContain("event-modal-open-ended");
      expect(modal.querySelector(".fade-open-ended")).toBeNull();
      expect(parseFloat(modal.style.width)).toBeLessThanOrEqual(2);
      // Said in words, not only by shape.
      expect(screen.getByRole("button", { name: "Standup" })).toHaveAccessibleDescription(/^Moment, no end\./);
    });

    it("include items stored before moments existed, which have no continuous flag", () => {
      const legacy = makeEvent({ endTime: undefined });
      expect("continuous" in legacy).toBe(false);
      render(<Timeline events={[legacy]} onEditEvent={() => {}} />);
      expect(screen.getByTestId("event-modal-e1").className).toContain("event-modal-moment");
    });

    it("have no edges to drag, and say so when Shift+arrow asks to move the end", async () => {
      const onChange = vi.fn();
      render(
        <Timeline events={[makeEvent({ endTime: undefined })]} onEditEvent={() => {}} onChangeEvent={onChange} />
      );
      expect(screen.queryByRole("separator", { name: /Adjust (start|end) of Standup/ })).toBeNull();
      const button = screen.getByRole("button", { name: "Standup" });
      fireEvent.keyDown(button, { key: "ArrowRight", shiftKey: true });
      expect(screen.getByTestId("timeline-announcer").textContent).toBe("Standup is a moment and has no end.");
      fireEvent.blur(button);
      await new Promise((r) => setTimeout(r, 50));
      expect(onChange).not.toHaveBeenCalled();
    });

    it("move with the arrow keys and stay moments", async () => {
      const event = makeEvent({ endTime: undefined });
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = screen.getByRole("button", { name: "Standup" });
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.blur(button);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(new Date(changes.startTime).getTime()).toBeGreaterThan(new Date(event.startTime).getTime());
      expect(changes.endTime).toBeUndefined();
    });

    it("repeat: every occurrence of a daily moment is a mark", () => {
      const start = new Date();
      start.setHours(7, 0, 0, 0);
      render(
        <Timeline
          events={[
            makeEvent({
              title: "Wake up",
              startTime: start.toISOString(),
              endTime: undefined,
              recurrence: { freq: "DAILY", interval: 1 },
            }),
          ]}
          onEditEvent={() => {}}
        />
      );
      // Zoom out to a week, so several mornings are in view.
      const zoomOut = screen.getByRole("button", { name: "Zoom out" });
      fireEvent.click(zoomOut);
      fireEvent.click(zoomOut);
      const series = screen.getByTestId("event-series-e1");
      const marks = series.querySelectorAll(".event-modal");
      expect(marks.length).toBeGreaterThan(1);
      for (const mark of marks) {
        expect(mark.className).toContain("event-modal-moment");
        expect(parseFloat((mark as HTMLElement).style.width)).toBeLessThanOrEqual(2);
      }
    });

    it("leave room for other events after their name, instead of taking the lane to the edge", () => {
      const start = new Date(Date.now() + 60 * 60 * 1000);
      const later = new Date(start.getTime() + 4 * 60 * 60 * 1000).toISOString();
      render(
        <Timeline
          events={[
            makeEvent({ id: "a", title: "Bed", rank: "a", startTime: start.toISOString(), endTime: undefined }),
            makeEvent({ id: "b", title: "Read", rank: "b", startTime: later, endTime: undefined }),
          ]}
          onEditEvent={() => {}}
        />
      );
      expect(screen.getByTestId("event-series-b").getAttribute("data-lane")).toBe("0");
    });
  });

  describe("when events stack past the edge", () => {
    // jsdom has no layout: the viewport is taken to be 800x320 and every
    // lane 28px, so 40 simultaneous events need 1,120px and lanes 0-10
    // fit at the base. Scroll geometry is stubbed where a test needs it.
    function manyEvents(count = 40) {
      const start = new Date(Date.now() + 60 * 60 * 1000);
      return Array.from({ length: count }, (_, i) =>
        makeEvent({
          id: `e${i}`,
          title: `Event ${i}`,
          rank: `r${String(i).padStart(3, "0")}`,
          startTime: start.toISOString(),
        })
      );
    }

    function stubScrollBox(el: HTMLElement, box: { scrollHeight: number; clientHeight: number }) {
      let top = 0;
      Object.defineProperty(el, "scrollHeight", { configurable: true, value: box.scrollHeight });
      Object.defineProperty(el, "clientHeight", { configurable: true, value: box.clientHeight });
      Object.defineProperty(el, "scrollTop", {
        configurable: true,
        get: () => top,
        set: (v: number) => {
          top = v;
        },
      });
      const scrollTo = vi.fn((options: ScrollToOptions) => {
        if (options.top !== undefined) top = options.top;
      });
      el.scrollTo = scrollTo as unknown as typeof el.scrollTo;
      return scrollTo;
    }

    const summary = () => screen.getByTestId("stack-overflow-summary");
    const scrollButton = (name: RegExp) => screen.getByRole("button", { name });

    it("says how many are hidden and on which side", () => {
      // A bare scrollbar is easy to miss and unreliable on touch, so the
      // overflow is stated in text as well. The default base is the
      // bottom, so the overflowing lanes are above.
      render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      expect(summary()).toHaveTextContent("29 more events above.");
      expect(summary()).not.toHaveTextContent(/below/);
      expect(scrollButton(/scroll up/i)).toHaveAttribute("aria-disabled", "false");
      // Nothing below: present (so focus isn't lost) but disabled.
      expect(scrollButton(/scroll down/i)).toHaveAttribute("aria-disabled", "true");
    });

    it("announces only the total, which scrolling doesn't change", () => {
      render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      expect(screen.getByRole("status")).toHaveTextContent(
        "29 events don't fit in the timeline; scroll it to see them."
      );
      const viewport = screen.getByLabelText("Timeline events");
      stubScrollBox(viewport, { scrollHeight: 1120, clientHeight: 320 });
      viewport.scrollTop = 400;
      fireEvent.scroll(viewport);
      expect(summary()).toHaveTextContent(/above, \d+ below/);
      expect(screen.getByRole("status")).toHaveTextContent(/^29 events don't fit/);
    });

    it("cues the edge the hidden events are beyond", () => {
      const { container } = render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      expect(container.querySelector(".stack-cue-top")).toBeTruthy();
      expect(container.querySelector(".stack-cue-bottom")).toBeNull();
    });

    it("says nothing when every lane fits", () => {
      const { container } = render(<Timeline events={manyEvents(5)} onEditEvent={() => {}} />);
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
      expect(screen.queryByTestId("stack-overflow-summary")).toBeNull();
      expect(screen.queryByRole("button", { name: /scroll (up|down)/i })).toBeNull();
      expect(container.querySelector(".stack-cue-top, .stack-cue-bottom")).toBeNull();
    });

    it("opens scrolled to the base", () => {
      // Regression: with the base at the bottom, the viewport opened at
      // scrollTop 0 -- showing the lanes furthest from the base and hiding
      // the base itself.
      const setTop = vi.fn();
      const restore = [
        vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
          this: HTMLElement
        ) {
          return this.classList.contains("timeline-viewport") ? 1120 : 0;
        }),
        vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
          this: HTMLElement
        ) {
          return this.classList.contains("timeline-viewport") ? 320 : 0;
        }),
        vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(setTop),
      ];
      try {
        render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
        expect(setTop).toHaveBeenLastCalledWith(800);
      } finally {
        restore.forEach((spy) => spy.mockRestore());
      }
    });

    it("follows the scroll position", () => {
      render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      const viewport = screen.getByLabelText("Timeline events");
      stubScrollBox(viewport, { scrollHeight: 1120, clientHeight: 320 });
      // Scrolled all the way up, away from the base: now everything
      // hidden is below, and nothing above.
      viewport.scrollTop = 0;
      fireEvent.scroll(viewport);
      expect(summary()).toHaveTextContent("29 more events below.");
      expect(summary()).not.toHaveTextContent(/above/);
      expect(scrollButton(/scroll down/i)).toHaveAttribute("aria-disabled", "false");
      expect(scrollButton(/scroll up/i)).toHaveAttribute("aria-disabled", "true");
    });

    it("keeps focus on a scroll button that runs out of events", async () => {
      const user = userEvent.setup();
      render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      const viewport = screen.getByLabelText("Timeline events");
      const scrollTo = stubScrollBox(viewport, { scrollHeight: 1120, clientHeight: 320 });
      viewport.scrollTop = 800;
      fireEvent.scroll(viewport);
      scrollTo.mockImplementation((options: ScrollToOptions) => {
        viewport.scrollTop = options.top!;
        fireEvent.scroll(viewport);
      });
      const up = scrollButton(/scroll up/i);
      up.focus();
      for (let i = 0; i < 4; i++) await user.keyboard("{Enter}");
      // At the far end: the button is still there, focused and disabled.
      expect(summary()).toHaveTextContent("29 more events below.");
      expect(up).toHaveFocus();
      expect(up).toHaveAttribute("aria-disabled", "true");
      // Pressing it again does nothing.
      const calls = scrollTo.mock.calls.length;
      await user.keyboard("{Enter}");
      expect(scrollTo.mock.calls.length).toBe(calls);
    });

    it("scrolls a page toward the hidden events from the button", async () => {
      const user = userEvent.setup();
      render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      const viewport = screen.getByLabelText("Timeline events");
      const scrollTo = stubScrollBox(viewport, { scrollHeight: 1120, clientHeight: 320 });
      viewport.scrollTop = 800;
      fireEvent.scroll(viewport);
      await user.click(screen.getByRole("button", { name: /scroll up/i }));
      // One view's worth less a lane, so the last lane seen stays in view
      // for context: 800 - (320 - 28).
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 508 }));
    });

    it("goes a page further on a second press during a smooth scroll", async () => {
      const user = userEvent.setup();
      render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      const viewport = screen.getByLabelText("Timeline events");
      const scrollTo = stubScrollBox(viewport, { scrollHeight: 1120, clientHeight: 320 });
      viewport.scrollTop = 800;
      fireEvent.scroll(viewport);
      // The stub jumps straight there; put the view back part way, as a
      // smooth scroll still under way would be.
      scrollTo.mockImplementation(() => {});
      await user.click(scrollButton(/scroll up/i));
      viewport.scrollTop = 780;
      fireEvent.scroll(viewport);
      await user.click(scrollButton(/scroll up/i));
      // 800 - 292 - 292, not 780 - 292.
      expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 216 }));
    });

    it("re-ranks a dragged event by its lane in the scrolled stack", async () => {
      // Regression: the target lane was measured against the viewport, not
      // the canvas, ignoring the scroll offset. Opening at the base (the
      // bottom, scrolled 800px down) made every drag of a base-lane event
      // re-rank it 28 lanes up.
      const onChange = vi.fn();
      const original = HTMLElement.prototype.getBoundingClientRect;
      const rect = (top: number, height: number) =>
        ({ x: 0, y: top, top, left: 0, right: 800, bottom: top + height, width: 800, height, toJSON() {} }) as DOMRect;
      const spy = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: HTMLElement) {
          if (this.classList.contains("timeline-canvas")) return rect(-800, 1120);
          if (this.classList.contains("timeline-viewport")) return rect(0, 320);
          return original.call(this);
        });
      try {
        render(<Timeline events={manyEvents()} onEditEvent={() => {}} onChangeEvent={onChange} />);
        const label = within(screen.getByTestId("event-modal-e0")).getByRole("button");
        // Lane 0 is the bottom 28px of the 1,120px canvas: on screen,
        // y 292-320. Drag it along time, staying in its lane.
        fireEvent.pointerDown(label, { clientX: 400, clientY: 310 });
        fireEvent.pointerMove(screen.getByLabelText("Timeline events"), { clientX: 450, clientY: 310 });
        fireEvent.pointerUp(screen.getByLabelText("Timeline events"));
        await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
        const changes = onChange.mock.calls[0]![1] as { rank?: string };
        // Still below every other event's rank: it stayed in lane 0.
        expect(changes.rank! < "r001").toBe(true);
      } finally {
        spy.mockRestore();
      }
    });

    it("names the sides in a vertical layout", async () => {
      const user = userEvent.setup();
      render(<Timeline events={manyEvents()} onEditEvent={() => {}} />);
      await user.click(screen.getByRole("button", { name: /layout options/i }));
      await user.selectOptions(screen.getByLabelText(/^layout$/i), "vertical:forward");
      await user.selectOptions(screen.getByLabelText(/^base$/i), "left");
      expect(summary()).toHaveTextContent(/more events to the right/);
      expect(screen.getByRole("button", { name: /scroll right/i })).toBeInTheDocument();
    });
  });

  it("lets a long name extend beyond a short event rather than truncating it", () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({
            title: "A considerably longer event name than the block is wide",
            startTime: start.toISOString(),
            // Two minutes: far narrower than the label.
            endTime: new Date(start.getTime() + 2 * 60 * 1000).toISOString(),
          }),
        ]}
        onEditEvent={() => {}}
      />
    );
    // The full name is rendered rather than truncated in markup; the
    // overflow behaviour itself is CSS, which jsdom does not evaluate.
    expect(screen.getByText(/considerably longer event name than the block is wide/i)).toBeInTheDocument();
  });

  it("keeps a minimum em-square hit area on a very narrow event", () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({
            title: "X",
            startTime: start.toISOString(),
            endTime: new Date(start.getTime() + 1000).toISOString(),
          }),
        ]}
        onEditEvent={() => {}}
      />
    );
    // A one-second event is a sliver, but the label is a real button
    // rendered outside the clipped fill, so it stays hittable. The
    // em-square minimum is enforced in CSS, which jsdom does not evaluate
    // -- asserting on computed style here would test nothing.
    const label = screen.getByText("X").closest("button")!;
    expect(label).toBeInTheDocument();
    expect(label.className).toContain("event-modal-label");
    const fill = screen.getByTestId("event-modal-e1").querySelector(".event-modal-fill")!;
    expect(fill.contains(label)).toBe(false);
  });

  it("keeps layout options behind a disclosure so the toolbar stays quiet", async () => {
    const user = userEvent.setup();
    render(<Timeline events={[]} onEditEvent={() => {}} />);
    expect(screen.queryByLabelText(/^layout$/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /layout options/i }));
    expect(screen.getByLabelText(/^layout$/i)).toBeInTheDocument();
  });

  it("keeps every repeat of a series in one row rather than stacking them", () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({
            id: "daily",
            title: "Standup",
            startTime: start.toISOString(),
            endTime: new Date(start.getTime() + 15 * 60 * 1000).toISOString(),
            recurrence: { freq: "HOURLY", interval: 1 },
          }),
        ]}
        onEditEvent={() => {}}
      />
    );
    const series = screen.getByTestId("event-series-daily");
    // Many occurrences within a day view...
    expect(Number(series.getAttribute("data-occurrences"))).toBeGreaterThan(1);
    // ...all sharing a single lane, because a repeating event is one row.
    const lanes = new Set(
      Array.from(series.querySelectorAll(".event-modal")).map((el) => el.getAttribute("data-lane"))
    );
    expect(lanes.size).toBe(1);
  });

  it("shows a repeating event's name only once", () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({
            id: "daily",
            title: "Standup",
            startTime: start.toISOString(),
            endTime: new Date(start.getTime() + 15 * 60 * 1000).toISOString(),
            recurrence: { freq: "HOURLY", interval: 1 },
          }),
        ]}
        onEditEvent={() => {}}
      />
    );
    // Repeating the label on every occurrence would be noise, and would
    // also collide with itself at tight zoom levels.
    expect(screen.getAllByText("Standup")).toHaveLength(1);
  });

  it("wraps a non-repeating event in its own single-occurrence series", () => {
    render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} />);
    const series = screen.getByTestId("event-series-e1");
    expect(series.getAttribute("data-occurrences")).toBe("1");
  });

  it("does not let another event occupy the gaps between repeats", () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({
            id: "daily",
            title: "Standup",
            rank: "A",
            startTime: start.toISOString(),
            endTime: new Date(start.getTime() + 15 * 60 * 1000).toISOString(),
            recurrence: { freq: "HOURLY", interval: 1 },
          }),
          makeEvent({
            id: "other",
            title: "Other",
            rank: "B",
            // Lands in a gap between two repeats.
            startTime: new Date(start.getTime() + 30 * 60 * 1000).toISOString(),
            endTime: new Date(start.getTime() + 40 * 60 * 1000).toISOString(),
          }),
        ]}
        onEditEvent={() => {}}
      />
    );
    const seriesLane = screen.getByTestId("event-series-daily").getAttribute("data-lane");
    const otherLane = screen.getByTestId("event-series-other").getAttribute("data-lane");
    // The series holds its row across the whole span it covers.
    expect(otherLane).not.toBe(seriesLane);
  });

  it("zooms continuously on the wheel: up zooms in, down zooms out", () => {
    render(<Timeline events={[]} onEditEvent={() => {}} />);
    const viewport = screen.getByLabelText("Timeline events");
    expect(screen.getByText("1 day")).toBeInTheDocument();

    // Scrolling down (positive deltaY) zooms out.
    fireEvent.wheel(viewport, { deltaY: 400 });
    expect(screen.queryByText("1 day")).not.toBeInTheDocument();

    // Scrolling up brings it back in.
    fireEvent.wheel(viewport, { deltaY: -400 });
    expect(screen.getByText("1 day")).toBeInTheDocument();
  });

  it("zooms by small amounts for small scrolls, so a trackpad feels smooth", () => {
    render(<Timeline events={[]} onEditEvent={() => {}} />);
    const viewport = screen.getByLabelText("Timeline events");
    // A tiny scroll should not jump a whole scale step.
    fireEvent.wheel(viewport, { deltaY: 5 });
    expect(screen.getByText("1 day")).toBeInTheDocument();
  });

  it("pans through time when the background is dragged", () => {
    const start = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    render(
      <Timeline
        events={[
          makeEvent({
            title: "Ten days out",
            startTime: start.toISOString(),
            endTime: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
          }),
        ]}
        onEditEvent={() => {}}
      />
    );
    // Ten days ahead is outside the default one-day view.
    expect(screen.queryByText("Ten days out")).not.toBeInTheDocument();

    const viewport = screen.getByLabelText("Timeline events");
    const canvas = viewport.querySelector(".timeline-canvas")!;
    // Drag leftwards to travel forward in time, the way dragging a map
    // moves the surface rather than the viewpoint. The viewport is 800px
    // wide on a one-day view, so ten 800px steps travel ten days.
    fireEvent.pointerDown(canvas, { clientX: 500, clientY: 100 });
    for (let i = 0; i < 10; i++) {
      fireEvent.pointerMove(viewport, { clientX: 500 - (i + 1) * 800, clientY: 100 });
    }
    fireEvent.pointerUp(viewport);

    expect(screen.getByText("Ten days out")).toBeInTheDocument();
  });

  it("renders a live present indicator", () => {
    render(<Timeline events={[]} onEditEvent={() => {}} />);
    expect(screen.getByTestId("present-indicator")).toBeInTheDocument();
  });
  describe("keyboard alternatives to dragging", () => {
    const MINUTE = 60_000;
    // A day view steps by 15 minutes per press.
    const STEP = 15 * MINUTE;

    function label(name: string) {
      return screen.getByRole("button", { name: new RegExp(`^${name}`) });
    }

    it("moves a focused event with the arrow keys, saving the presses as one write", async () => {
      const event = makeEvent();
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = label("Standup");
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.keyDown(button, { key: "ArrowLeft" });
      fireEvent.keyDown(button, { key: "ArrowRight" });

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [id, changes] = onChange.mock.calls[0]!;
      expect(id).toBe("e1");
      expect(new Date(changes.startTime).getTime()).toBe(
        new Date(event.startTime).getTime() + 2 * STEP
      );
      expect(new Date(changes.endTime).getTime()).toBe(
        new Date(event.endTime!).getTime() + 2 * STEP
      );
    });

    it("carries a monthly pattern along when the keyboard moves a series a day", async () => {
      // "The third Tuesday" moved to a Wednesday must become "the third
      // Wednesday": otherwise the moved start isn't an occurrence of its
      // own series, vanishes, and takes keyboard focus with it.
      const base = makeEvent();
      const start = new Date(base.startTime);
      const pattern = repeatPatterns("MONTHLY", start, "UTC").find((p) => p.key !== "date")!;
      const recurrence = withPattern({ freq: "MONTHLY", interval: 1 }, pattern.fields);
      const event = { ...base, recurrence };
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = label("Standup");
      button.focus();
      const presses = (24 * 60 * MINUTE) / STEP;
      for (let i = 0; i < presses; i++) fireEvent.keyDown(button, { key: "ArrowRight" });
      expect(label("Standup")).toBe(button);
      expect(button).toHaveFocus();

      fireEvent.blur(button);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const changes = onChange.mock.calls[0]![1];
      const moved = new Date(start.getTime() + presses * STEP);
      expect(changes.startTime).toBe(moved.toISOString());
      expect(changes.recurrence).toEqual(followStart(recurrence, start, moved));
      expect(changes.recurrence).not.toEqual(recurrence);
    });

    it("pans to keep a keyboard-moved event on screen instead of dropping focus", async () => {
      // Starts an hour from now on a day view centred on now, so 60 presses
      // (15 hours) would carry it well past the view's end at +12h.
      const event = makeEvent();
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = label("Standup");
      button.focus();
      for (let i = 0; i < 60; i++) fireEvent.keyDown(button, { key: "ArrowRight" });

      expect(screen.getByTestId("event-modal-e1")).toBeInTheDocument();
      expect(label("Standup")).toHaveFocus();
      // The same element: it was never unmounted along the way.
      expect(label("Standup")).toBe(button);

      // Further presses still work, and the edits are one write.
      fireEvent.keyDown(button, { key: "ArrowRight" });
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      expect(new Date(onChange.mock.calls[0]![1].startTime).getTime()).toBe(
        new Date(event.startTime).getTime() + 61 * STEP
      );
    });

    it("follows a keyboard-moved event back into the past as well", () => {
      const event = makeEvent();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={vi.fn()} />);
      const button = label("Standup");
      button.focus();
      // 80 presses earlier is 20 hours: the event ends ~19h ago, beyond -12h.
      for (let i = 0; i < 80; i++) fireEvent.keyDown(button, { key: "ArrowLeft" });
      expect(label("Standup")).toBe(button);
      expect(button).toHaveFocus();
    });

    it("keeps an event's end in view while Shift+arrow extends it", () => {
      const event = makeEvent();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={vi.fn()} />);
      const button = label("Standup");
      button.focus();
      const modal = screen.getByTestId("event-modal-e1");
      for (let i = 0; i < 60; i++) fireEvent.keyDown(button, { key: "ArrowRight", shiftKey: true });
      // The event's right edge stays inside the 800px-wide viewport.
      const left = parseFloat(modal.style.left);
      const width = parseFloat(modal.style.width);
      expect(left + width).toBeLessThan(800);
      expect(button).toHaveFocus();
    });

    it("keeps following the end of an event stretched longer than the view", () => {
      // 120 presses stretch the event to 30 hours, longer than the day
      // view: following the end carries the start off the earlier edge,
      // where the event is still drawn with its label pinned to the edge.
      const event = makeEvent();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={vi.fn()} />);
      const button = label("Standup");
      button.focus();
      for (let i = 0; i < 120; i++) fireEvent.keyDown(button, { key: "ArrowRight", shiftKey: true });
      expect(button.isConnected).toBe(true);
      expect(button).toHaveFocus();
      const modal = screen.getByTestId("event-modal-e1");
      expect(parseFloat(modal.style.left)).toBe(0);
      expect(parseFloat(modal.style.left) + parseFloat(modal.style.width)).toBeLessThan(800);
    });

    it("follows the end of an in-progress event moved into the past", () => {
      // Started 13h ago and lasting 12h: already in progress at the day
      // view's start (-12h). 60 presses (15h) earlier would carry its end
      // past that edge, so the view must follow the end, not the
      // off-screen start.
      const start = new Date(Date.now() - 13 * 60 * 60 * 1000);
      const event = makeEvent({
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + 12 * 60 * 60 * 1000).toISOString(),
      });
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={vi.fn()} />);
      const button = label("Standup");
      button.focus();
      const modal = screen.getByTestId("event-modal-e1");
      // One press leaves the view alone: following the off-screen start
      // would yank it back over an hour.
      fireEvent.keyDown(button, { key: "ArrowLeft" });
      expect(parseFloat(modal.style.left)).toBe(0);

      for (let i = 0; i < 59; i++) fireEvent.keyDown(button, { key: "ArrowLeft" });
      expect(button.isConnected).toBe(true);
      expect(button).toHaveFocus();
      // Still drawn from the view's edge, its end still on screen.
      expect(parseFloat(modal.style.left)).toBe(0);
      expect(parseFloat(modal.style.width)).toBeGreaterThan(0);
    });

    it("does not pan for an in-progress event moved later, which can't leave the view", () => {
      // From 13h ago to just inside the day view's later margin: following
      // its end on a move later would pan the view for no reason.
      const start = new Date(Date.now() - 13 * 60 * 60 * 1000);
      const event = makeEvent({
        startTime: start.toISOString(),
        endTime: new Date(Date.now() + 11 * 60 * 60 * 1000).toISOString(),
      });
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={vi.fn()} />);
      const button = label("Standup");
      button.focus();
      const modal = screen.getByTestId("event-modal-e1");
      const widthBefore = parseFloat(modal.style.width);
      fireEvent.keyDown(button, { key: "ArrowRight" });
      // Still clipped at the earlier edge, and visibly unmoved there.
      expect(parseFloat(modal.style.left)).toBe(0);
      expect(parseFloat(modal.style.width)).toBeGreaterThan(widthBefore);
      expect(button).toHaveFocus();
    });

    it("does not yank the view to an off-screen start changed with Alt+Shift", () => {
      const start = new Date(Date.now() - 13 * 60 * 60 * 1000);
      const event = makeEvent({
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + 2 * 60 * 60 * 1000).toISOString(),
      });
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={vi.fn()} />);
      const button = label("Standup");
      button.focus();
      const modal = screen.getByTestId("event-modal-e1");
      const widthBefore = parseFloat(modal.style.width);
      fireEvent.keyDown(button, { key: "ArrowLeft", shiftKey: true, altKey: true });
      expect(parseFloat(modal.style.left)).toBe(0);
      expect(parseFloat(modal.style.width)).toBe(widthBefore);
    });

    it("moves the end with Shift and the start with Alt+Shift", async () => {
      const event = makeEvent();
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = label("Standup");
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight", shiftKey: true });
      fireEvent.keyDown(button, { key: "ArrowLeft", shiftKey: true, altKey: true });

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const changes = onChange.mock.calls[0]![1];
      expect(new Date(changes.startTime).getTime()).toBe(new Date(event.startTime).getTime() - STEP);
      expect(new Date(changes.endTime).getTime()).toBe(new Date(event.endTime!).getTime() + STEP);
    });

    it("saves straight away when focus leaves the event", async () => {
      const onChange = vi.fn();
      render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = label("Standup");
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.blur(button);
      // Long before the 500ms quiet period would have elapsed.
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    /** A save the test resolves by hand, to hold it "in flight". */
    function deferredSaves() {
      const resolvers: Array<(ok: boolean) => void> = [];
      const onChange = vi.fn(
        () => new Promise<boolean>((resolve) => resolvers.push(resolve))
      );
      return { onChange, resolvers };
    }

    function overlapping() {
      const start = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      return [
        makeEvent({ id: "low", title: "Low", rank: "A", startTime: start }),
        makeEvent({ id: "high", title: "High", rank: "Z", startTime: start }),
      ];
    }

    it("starts a different event from its own times while another's save is in flight", async () => {
      // Regression: the in-flight change to one event was reused as the
      // starting point for the next event pressed, and sent again.
      const [low, high] = overlapping();
      const { onChange } = deferredSaves();
      render(<Timeline events={[low!, high!]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      fireEvent.keyDown(label("Low"), { key: "ArrowRight" });
      fireEvent.blur(label("Low"));
      fireEvent.keyDown(label("High"), { key: "ArrowRight" });
      fireEvent.blur(label("High"));
      await act(async () => {});

      // Low's save is still pending, so High's is queued behind it.
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0]![0]).toBe("low");
    });

    it("saves one change at a time, carrying an in-flight rank into the next save", async () => {
      const [low, high] = overlapping();
      const { onChange, resolvers } = deferredSaves();
      render(<Timeline events={[low!, high!]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      fireEvent.keyDown(label("Low"), { key: "ArrowUp" });
      fireEvent.blur(label("Low"));
      fireEvent.keyDown(label("Low"), { key: "ArrowRight" });
      fireEvent.blur(label("Low"));
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
      const rank = (onChange.mock.calls[0] as unknown[])[1] as { rank: string };

      await act(async () => resolvers[0]!(true));
      expect(onChange).toHaveBeenCalledTimes(2);
      const second = (onChange.mock.calls[1] as unknown[])[1] as { rank: string; startTime: string };
      expect(second.rank).toBe(rank.rank);
      expect(new Date(second.startTime).getTime()).toBe(new Date(low!.startTime).getTime() + STEP);
    });

    it("keeps keyboard focus on an event after raising it", () => {
      // Regression: the series were rendered in rank order, so raising one
      // moved its DOM node and the browser dropped focus.
      render(<Timeline events={overlapping()} onEditEvent={() => {}} onChangeEvent={() => {}} />);
      const button = label("Low");
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowUp" });
      expect(document.activeElement).toBe(label("Low"));
      const series = screen.getByTestId("event-series-low");
      expect(series.compareDocumentPosition(screen.getByTestId("event-series-high"))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      );
    });

    it("announces when a keyboard change couldn't be saved", async () => {
      const onChange = vi.fn(async () => false);
      render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      fireEvent.keyDown(label("Standup"), { key: "ArrowRight" });
      fireEvent.blur(label("Standup"));
      await waitFor(() =>
        expect(screen.getByTestId("timeline-announcer").textContent).toMatch(/Couldn't save/)
      );
    });

    it("opens the editor only once a pending keyboard change has been saved", async () => {
      const { onChange, resolvers } = deferredSaves();
      const onEdit = vi.fn();
      render(<Timeline events={[makeEvent()]} onEditEvent={onEdit} onChangeEvent={onChange} />);
      fireEvent.keyDown(label("Standup"), { key: "ArrowRight" });
      fireEvent.click(label("Standup"));
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onEdit).not.toHaveBeenCalled();

      await act(async () => resolvers[0]!(true));
      expect(onEdit).toHaveBeenCalledTimes(1);
    });

    it("raises priority past an overlapping event, away from the base", async () => {
      const start = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const onChange = vi.fn();
      render(
        <Timeline
          events={[
            makeEvent({ id: "low", title: "Low", rank: "A", startTime: start }),
            makeEvent({ id: "high", title: "High", rank: "Z", startTime: start }),
          ]}
          onEditEvent={() => {}}
          onChangeEvent={onChange}
        />
      );
      const button = label("Low");
      button.focus();
      // Base is at the bottom by default, so Up is away from it.
      fireEvent.keyDown(button, { key: "ArrowUp" });

      // Shown immediately, before the save.
      const lowLane = Number(screen.getByTestId("event-modal-low").getAttribute("data-lane"));
      const highLane = Number(screen.getByTestId("event-modal-high").getAttribute("data-lane"));
      expect(lowLane).toBeGreaterThan(highLane);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      expect(onChange.mock.calls[0]![0]).toBe("low");
      expect(onChange.mock.calls[0]![1].rank > "Z").toBe(true);
    });

    it("announces each change in a live region", () => {
      const start = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      render(
        <Timeline
          events={[
            makeEvent({ id: "low", title: "Low", rank: "A", startTime: start }),
            makeEvent({ id: "high", title: "High", rank: "Z", startTime: start }),
          ]}
          onEditEvent={() => {}}
          onChangeEvent={() => {}}
        />
      );
      const announcer = screen.getByTestId("timeline-announcer");
      expect(announcer.getAttribute("aria-live")).toBe("polite");

      const button = label("Low");
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight" });
      expect(announcer.textContent).toMatch(/Low moved/);
      fireEvent.keyDown(button, { key: "ArrowRight", shiftKey: true });
      expect(announcer.textContent).toMatch(/Low ends/);
      fireEvent.keyDown(button, { key: "ArrowUp" });
      expect(announcer.textContent).toMatch(/Low raised above High/);
      fireEvent.keyDown(button, { key: "ArrowUp" });
      // Nothing left to pass: say so rather than staying silent.
      expect(announcer.textContent).toMatch(/already/i);
    });

    it("describes the keys on every editable event", () => {
      render(<Timeline events={[makeEvent()]} onEditEvent={() => {}} onChangeEvent={() => {}} />);
      expect(label("Standup")).toHaveAccessibleDescription(/arrow/i);
    });

    it("leaves arrow keys alone on a view-only event", () => {
      const onChange = vi.fn();
      render(
        <Timeline
          events={[makeEvent({ canEdit: false })]}
          onEditEvent={() => {}}
          onChangeEvent={onChange}
        />
      );
      const button = label("Standup");
      expect(button).not.toHaveAccessibleDescription(/arrow/i);
      button.focus();
      // fireEvent returns false when the default was prevented.
      expect(fireEvent.keyDown(button, { key: "ArrowRight" })).toBe(true);
      fireEvent.blur(button);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("carries a daily series' skips and moves along when it moves", async () => {
      // Otherwise they stay keyed to times the series no longer has, and
      // quietly stop applying.
      const base = makeEvent();
      const at = (ms: number) => new Date(new Date(base.startTime).getTime() + ms).toISOString();
      const DAY = 24 * 60 * MINUTE;
      const event = {
        ...base,
        recurrence: { freq: "DAILY" as const, interval: 1 },
        skippedOccurrences: [at(2 * DAY)],
        occurrenceOverrides: [{ occurrence: at(DAY), startTime: at(DAY + 60 * MINUTE) }],
      };
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = label("Standup");
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.blur(button);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(changes.skippedOccurrences).toEqual([at(2 * DAY + STEP)]);
      // Still moved to where it was moved to.
      expect(changes.occurrenceOverrides).toEqual([{ occurrence: at(DAY + STEP), startTime: at(DAY + 60 * MINUTE) }]);
    });
    it("carries a weekday series' skips and moves along to the same occurrences", async () => {
      // Moving the start doesn't move every occurrence of a weekday series
      // alike, so each exception goes to the occurrence in the same place.
      const base = makeEvent();
      const start = new Date(base.startTime);
      const DAY = 24 * 60 * MINUTE;
      const weekday = (["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const)[start.getUTCDay()]!;
      const next = (["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const)[(start.getUTCDay() + 2) % 7]!;
      const at = (ms: number) => new Date(start.getTime() + ms).toISOString();
      const event = {
        ...base,
        recurrence: { freq: "WEEKLY" as const, interval: 1, byDay: [weekday, next] },
        skippedOccurrences: [at(2 * DAY)],
        occurrenceOverrides: [{ occurrence: at(7 * DAY), startTime: at(7 * DAY + 60 * MINUTE) }],
      };
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = label("Standup");
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.blur(button);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(changes.skippedOccurrences).toEqual([at(2 * DAY + STEP)]);
      expect(changes.occurrenceOverrides).toEqual([
        { occurrence: at(7 * DAY + STEP), startTime: at(7 * DAY + 60 * MINUTE) },
      ]);
    });
  });

  describe("moved occurrences", () => {
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    // A day view steps by 15 minutes per press, and is 800px wide in jsdom.
    const STEP = 15 * MINUTE;

    /** A daily series whose occurrence in view was moved two hours later. */
    function movedSeries() {
      const base = makeEvent();
      const start = new Date(base.startTime).getTime();
      const at = (ms: number) => new Date(start + ms).toISOString();
      return {
        at,
        event: {
          ...base,
          recurrence: { freq: "DAILY" as const, interval: 1 },
          occurrenceOverrides: [{ occurrence: base.startTime, startTime: at(2 * HOUR), endTime: at(2.5 * HOUR) }],
        },
      };
    }

    function drag(element: Element, dx: number) {
      fireEvent.pointerDown(element, { clientX: 400, clientY: 100 });
      fireEvent.pointerMove(screen.getByLabelText("Timeline events"), { clientX: 400 + dx, clientY: 100 });
      fireEvent.pointerUp(screen.getByLabelText("Timeline events"));
    }

    it("are drawn where they were moved to, with handles for that occurrence alone", () => {
      const { event } = movedSeries();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={() => {}} />);
      const series = screen.getByTestId("event-series-e1");
      expect(series.getAttribute("data-occurrences")).toBe("1");
      expect(screen.getByRole("separator", { name: "Adjust start of this occurrence of Standup" })).toBeInTheDocument();
      expect(screen.getByRole("separator", { name: "Adjust end of this occurrence of Standup" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Standup/ })).toHaveAccessibleDescription(/only this occurrence/i);
    });

    it("moves only that occurrence when dragged", async () => {
      const { event, at } = movedSeries();
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      // 100px of an 800px day is three hours.
      drag(screen.getByRole("button", { name: /Standup/ }), 100);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(changes).not.toHaveProperty("startTime");
      expect(changes).not.toHaveProperty("endTime");
      expect(changes).not.toHaveProperty("recurrence");
      expect(changes.occurrenceOverrides).toEqual([
        { occurrence: event.startTime, startTime: at(5 * HOUR), endTime: at(5.5 * HOUR) },
      ]);
    });

    it("resizes only that occurrence", async () => {
      const { event, at } = movedSeries();
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      drag(screen.getByRole("separator", { name: "Adjust end of this occurrence of Standup" }), 100);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(changes).not.toHaveProperty("endTime");
      expect(changes.occurrenceOverrides).toEqual([
        { occurrence: event.startTime, startTime: at(2 * HOUR), endTime: at(5.5 * HOUR) },
      ]);
    });

    it("shows the drag on that occurrence alone before it is saved", () => {
      const { event } = movedSeries();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={() => new Promise(() => {})} />);
      const label = screen.getByRole("button", { name: /Standup/ });
      const before = parseFloat(screen.getByTestId("event-modal-e1").style.left);
      fireEvent.pointerDown(label, { clientX: 400, clientY: 100 });
      fireEvent.pointerMove(screen.getByLabelText("Timeline events"), { clientX: 500, clientY: 100 });
      expect(parseFloat(screen.getByTestId("event-modal-e1").style.left)).toBeCloseTo(before + 100);
      expect(screen.getByTestId("event-series-e1").getAttribute("data-occurrences")).toBe("1");
    });

    it("moves only that occurrence with the arrow keys", async () => {
      const { event, at } = movedSeries();
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = screen.getByRole("button", { name: /Standup/ });
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight" });
      expect(screen.getByTestId("timeline-announcer").textContent).toMatch(
        /^This occurrence of Standup moved to/
      );
      fireEvent.blur(button);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(changes).not.toHaveProperty("startTime");
      expect(changes.occurrenceOverrides).toEqual([
        { occurrence: event.startTime, startTime: at(2 * HOUR + STEP), endTime: at(2.5 * HOUR + STEP) },
      ]);
    });

    it("forgets the move once dragged back exactly where the series has it", async () => {
      const { event } = movedSeries();
      const onChange = vi.fn();
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      // Two hours back: 800px is a day, so 2h is 66.67px.
      drag(screen.getByRole("button", { name: /Standup/ }), -(800 * 2) / 24);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      expect(onChange.mock.calls[0]![1].occurrenceOverrides).toEqual([]);
    });

    it("keeps moving the same occurrence after it passes another one that takes the label", async () => {
      // The label sits on the first visible occurrence. A moved one nudged
      // past its sibling hands the label over; further presses must still
      // move the occurrence they started on, not the series.
      const base = makeEvent();
      const start = new Date(base.startTime).getTime();
      const at = (ms: number) => new Date(start + ms).toISOString();
      const event = {
        ...base,
        recurrence: { freq: "HOURLY" as const, interval: 4, count: 2 },
        occurrenceOverrides: [{ occurrence: base.startTime, startTime: at(STEP), endTime: at(STEP + 30 * MINUTE) }],
      };
      const onChange = vi.fn();
      const { rerender } = render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      const button = screen.getByRole("button", { name: /Standup/ });
      button.focus();
      // 20 presses: from 1:15 past the series' start to 6:15, past the
      // second occurrence at 4:00.
      for (let i = 0; i < 20; i++) fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
      const label = screen.getByRole("button", { name: /Standup/ });
      expect(document.activeElement).toBe(label);
      // The help describes what the keys still do, not the occurrence the
      // label now sits on.
      expect(label).toHaveAccessibleDescription(/only this occurrence/i);
      fireEvent.blur(label);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(changes).not.toHaveProperty("startTime");
      expect(changes.occurrenceOverrides).toEqual([
        { occurrence: base.startTime, startTime: at(21 * STEP), endTime: at(21 * STEP + 30 * MINUTE) },
      ]);

      // Focused again (once saved), the keys start from the occurrence the
      // label is on: the series' own, so they move the series.
      rerender(<Timeline events={[{ ...event, ...changes }]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      expect(label).not.toHaveAccessibleDescription(/only this occurrence/i);
      label.focus();
      fireEvent.keyDown(label, { key: "ArrowRight" });
      fireEvent.blur(label);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
      expect(onChange.mock.calls[1]![1].startTime).toBe(at(STEP));
    });

    it("still moves the whole series from an occurrence that wasn't moved", async () => {
      const { event, at } = movedSeries();
      // Yesterday's occurrence was moved instead; today's is the series'.
      const moved = {
        ...event,
        occurrenceOverrides: [
          { occurrence: at(-24 * HOUR), startTime: at(-24 * HOUR + HOUR), endTime: at(-24 * HOUR + 1.5 * HOUR) },
        ],
      };
      const onChange = vi.fn();
      render(<Timeline events={[moved]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      drag(screen.getByRole("button", { name: /Standup/ }), 100);

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, changes] = onChange.mock.calls[0]!;
      expect(changes.startTime).toBe(at(3 * HOUR));
    });
  });

  describe("undo", () => {
    const MINUTE = 60 * 1000;
    const HOUR = 60 * MINUTE;

    /** Stores changes the way the app does (merged into the event, read
     * back), so the timeline sees its own saves land. */
    function Stored({
      initial,
      onChange,
    }: {
      initial: DecryptedEvent[];
      onChange: (id: string, changes: Partial<DecryptedEvent>) => unknown;
    }) {
      const [events, setEvents] = useState(initial);
      return (
        <Timeline
          events={events}
          onEditEvent={() => {}}
          onChangeEvent={async (id, changes) => {
            const result = await onChange(id, changes as Partial<DecryptedEvent>);
            if (result === false) return false;
            setEvents((list) => list.map((e) => (e.id === id ? { ...e, ...changes } : e)));
            return true;
          }}
        />
      );
    }

    function drag(element: Element, dx: number) {
      fireEvent.pointerDown(element, { clientX: 400, clientY: 100 });
      fireEvent.pointerMove(screen.getByLabelText("Timeline events"), { clientX: 400 + dx, clientY: 100 });
      fireEvent.pointerUp(screen.getByLabelText("Timeline events"));
    }

    const announcer = () => screen.getByTestId("timeline-announcer").textContent;

    it("puts a dragged event back where it was", async () => {
      const event = makeEvent();
      const onChange = vi.fn();
      render(<Stored initial={[event]} onChange={onChange} />);
      expect(screen.queryByRole("button", { name: /^Undo/ })).not.toBeInTheDocument();
      // 100px of an 800px day is three hours.
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));

      fireEvent.click(await screen.findByRole("button", { name: "Undo change to Standup" }));
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
      const [id, changes] = onChange.mock.calls[1]!;
      expect(id).toBe("e1");
      expect(changes).toEqual({ startTime: event.startTime, endTime: event.endTime });
      await waitFor(() => expect(announcer()).toBe("Undid the change to Standup."));
    });

    it("announces an undo only once it has been saved, and can retry one that wasn't", async () => {
      const event = makeEvent();
      const onChange = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      render(<Stored initial={[event]} onChange={onChange} />);
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));

      const undo = screen.getByRole("button", { name: /^Undo/ });
      fireEvent.click(undo);
      await waitFor(() => expect(announcer()).toBe("Couldn't undo the change to Standup."));
      expect(undo).toHaveAttribute("aria-disabled", "false");

      fireEvent.click(undo);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
      expect(onChange.mock.calls[2]![1]).toEqual({ startTime: event.startTime, endTime: event.endTime });
      await waitFor(() => expect(announcer()).toBe("Undid the change to Standup."));
    });

    it("works with Ctrl+Z on a non-Latin keyboard layout", async () => {
      const onChange = vi.fn();
      render(<Stored initial={[makeEvent()]} onChange={onChange} />);
      const button = screen.getByRole("button", { name: /Standup/ });
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.blur(button);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      fireEvent.keyDown(button, { key: "я", code: "KeyZ", ctrlKey: true });
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    });

    it("names the event as it is now, after a rename", async () => {
      const event = makeEvent();
      const onChange = vi.fn();
      const { rerender } = render(
        <Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />
      );
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, moved] = onChange.mock.calls[0]!;
      rerender(
        <Timeline
          events={[{ ...event, ...moved, title: "Daily sync" }]}
          onEditEvent={() => {}}
          onChangeEvent={onChange}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Undo change to Daily sync" }));
      await waitFor(() => expect(announcer()).toBe("Undid the change to Daily sync."));
    });

    it("refuses once a skip has been added to the moved series, rather than strand it", async () => {
      const event = { ...makeEvent(), recurrence: { freq: "DAILY" as const, interval: 1 } };
      const onChange = vi.fn();
      const { rerender } = render(
        <Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />
      );
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const [, moved] = onChange.mock.calls[0]!;
      // Tomorrow's occurrence at the moved time skipped in the editor.
      const tomorrow = new Date(new Date(moved.startTime).getTime() + 24 * HOUR).toISOString();
      rerender(
        <Timeline
          events={[{ ...event, ...moved, skippedOccurrences: [tomorrow] }]}
          onEditEvent={() => {}}
          onChangeEvent={onChange}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(announcer()).toBe("Can't undo: Standup has changed since.");
    });

    it("says so when the event is gone", async () => {
      const onChange = vi.fn();
      const { rerender } = render(
        <Timeline events={[makeEvent()]} onEditEvent={() => {}} onChangeEvent={onChange} />
      );
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      rerender(<Timeline events={[]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(announcer()).toBe("Can't undo: that event is no longer on your schedule.");
    });

    it("is one level: a second undo does nothing, and the button keeps focus", async () => {
      const onChange = vi.fn();
      render(<Stored initial={[makeEvent()]} onChange={onChange} />);
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      const button = await screen.findByRole("button", { name: /^Undo/ });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));

      // Disabled rather than removed, so focus stays put.
      expect(button).toBeInTheDocument();
      expect(button).toHaveFocus();
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleName("Undo");
      fireEvent.click(button);
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(announcer()).toBe("Nothing to undo.");
    });

    it("undoes a keyboard change with Ctrl+Z, saving any pending presses first", async () => {
      const event = makeEvent();
      const onChange = vi.fn();
      render(<Stored initial={[event]} onChange={onChange} />);
      const button = screen.getByRole("button", { name: /Standup/ });
      button.focus();
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.keyDown(button, { key: "ArrowRight" });
      // Before the quiet period ends: the presses are saved, then undone.
      fireEvent.keyDown(button, { key: "z", ctrlKey: true });

      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
      expect(new Date(onChange.mock.calls[0]![1].startTime).getTime()).toBe(
        new Date(event.startTime).getTime() + 30 * MINUTE
      );
      expect(onChange.mock.calls[1]![1]).toEqual({ startTime: event.startTime, endTime: event.endTime });
      expect(button).toHaveFocus();
    });

    it("also answers Cmd+Z, but not Shift+Ctrl+Z", async () => {
      const onChange = vi.fn();
      render(<Stored initial={[makeEvent()]} onChange={onChange} />);
      const button = screen.getByRole("button", { name: /Standup/ });
      fireEvent.keyDown(button, { key: "ArrowRight" });
      fireEvent.blur(button);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      fireEvent.keyDown(button, { key: "Z", ctrlKey: true, shiftKey: true });
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(button, { key: "z", metaKey: true });
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    });

    it("leaves Ctrl+Z in a form control to the control", async () => {
      const onChange = vi.fn();
      const user = userEvent.setup();
      render(<Stored initial={[makeEvent()]} onChange={onChange} />);
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      await user.click(screen.getByRole("button", { name: /layout options/i }));
      fireEvent.keyDown(screen.getByLabelText("Layout"), { key: "z", ctrlKey: true });
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it("restores an open end that Shift+arrow gave an end", async () => {
      const event = makeEvent({ endTime: undefined, continuous: true });
      const onChange = vi.fn();
      render(<Stored initial={[event]} onChange={onChange} />);
      const button = screen.getByRole("button", { name: /Standup/ });
      fireEvent.keyDown(button, { key: "ArrowRight", shiftKey: true });
      fireEvent.blur(button);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      expect(onChange.mock.calls[0]![1].endTime).toBeDefined();

      fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
      const changes = onChange.mock.calls[1]![1];
      expect(changes).toHaveProperty("endTime");
      expect(changes.endTime).toBeUndefined();
    });

    it("undoes the move of one occurrence by restoring its override alone", async () => {
      const base = makeEvent();
      const start = new Date(base.startTime).getTime();
      const at = (ms: number) => new Date(start + ms).toISOString();
      const overrides = [{ occurrence: base.startTime, startTime: at(2 * HOUR), endTime: at(2.5 * HOUR) }];
      const event = { ...base, recurrence: { freq: "DAILY" as const, interval: 1 }, occurrenceOverrides: overrides };
      const onChange = vi.fn();
      render(<Stored initial={[event]} onChange={onChange} />);
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole("button", { name: "Undo change to this occurrence of Standup" }));
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
      expect(onChange.mock.calls[1]![1]).toEqual({ occurrenceOverrides: overrides });
    });

    it("doesn't overwrite a change made elsewhere since", async () => {
      const event = makeEvent();
      const onChange = vi.fn();
      const { rerender } = render(
        <Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />
      );
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      // Another device (or the editor) moved it somewhere else meanwhile.
      const elsewhere = new Date(new Date(event.startTime).getTime() + 5 * HOUR).toISOString();
      rerender(
        <Timeline
          events={[{ ...event, startTime: elsewhere, endTime: undefined }]}
          onEditEvent={() => {}}
          onChangeEvent={onChange}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(announcer()).toBe("Can't undo: Standup has changed since.");
    });

    it("can undo a change still being saved, queued behind it", async () => {
      const event = makeEvent();
      const resolvers: Array<(ok: boolean) => void> = [];
      const onChange = vi.fn(() => new Promise<boolean>((resolve) => resolvers.push(resolve)));
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={onChange} />);
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
      await act(async () => {});
      expect(onChange).toHaveBeenCalledTimes(1);

      await act(async () => resolvers[0]!(true));
      expect(onChange).toHaveBeenCalledTimes(2);
      expect((onChange.mock.calls[1] as unknown[])[1]).toEqual({
        startTime: event.startTime,
        endTime: event.endTime,
      });
    });

    it("has nothing to undo after a change that couldn't be saved", async () => {
      const onChange = vi.fn(async () => false);
      render(<Stored initial={[makeEvent()]} onChange={onChange} />);
      drag(screen.getByRole("button", { name: /Standup/ }), 100);
      await waitFor(() => expect(announcer()).toMatch(/Couldn't save/));
      expect(screen.getByRole("button", { name: /^Undo/ })).toHaveAttribute("aria-disabled", "true");
    });

    it("undoes only the latest change, keeping an earlier one to another event", async () => {
      const start = new Date(Date.now() + HOUR).toISOString();
      const low = makeEvent({ id: "low", title: "Low", rank: "A", startTime: start });
      const high = makeEvent({ id: "high", title: "High", rank: "Z", startTime: start });
      const onChange = vi.fn();
      render(<Stored initial={[low, high]} onChange={onChange} />);
      fireEvent.keyDown(screen.getByRole("button", { name: /Low/ }), { key: "ArrowRight" });
      fireEvent.blur(screen.getByRole("button", { name: /Low/ }));
      fireEvent.keyDown(screen.getByRole("button", { name: /High/ }), { key: "ArrowRight" });
      fireEvent.blur(screen.getByRole("button", { name: /High/ }));
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));

      fireEvent.click(screen.getByRole("button", { name: "Undo change to High" }));
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
      expect(onChange.mock.calls[2]![0]).toBe("high");
      expect(onChange.mock.calls[2]![1]).toEqual({ startTime: high.startTime, endTime: high.endTime });
    });
  });
});
