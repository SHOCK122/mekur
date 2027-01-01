import { DEFAULT_ORIENTATION, isValidOrientation, type Orientation } from "./timeline.js";

/** On this device only, and kept when signing out: it says nothing about
 * anyone's events. */
export const LAYOUT_KEY = "schedule-app:timeline-layout";

/** The layout that was chosen on this device, or else the default. */
export function loadLayout(): Orientation {
  try {
    const { axis, direction, base } = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Orientation;
    const known = ["horizontal", "vertical"].includes(axis) && ["forward", "reverse"].includes(direction);
    if (known && isValidOrientation({ axis, direction, base })) return { axis, direction, base };
  } catch {
    // Unreadable, or no storage.
  }
  return DEFAULT_ORIENTATION;
}

export function saveLayout(layout: Orientation): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Without storage it lasts until the page is closed.
  }
}
