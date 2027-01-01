import { beforeEach } from "vitest";
import { LAYOUT_KEY } from "../src/lib/timelineLayout.js";

/** For tests of the timeline with time across and events stacking upward:
 * as if that had been chosen on this device before. */
export function withHorizontalLayout(): void {
  beforeEach(() => {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ axis: "horizontal", direction: "forward", base: "bottom" }));
  });
}
