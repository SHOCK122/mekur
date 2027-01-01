import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { ensureTemporal } from "../src/lib/temporal.js";

// Node 22 has no Temporal.
await ensureTemporal();

// A pointer event made by a test is from the mouse unless it says otherwise.
// The defaults of the standard are no type and not primary, which no real
// press has.
globalThis.PointerEvent = class extends globalThis.PointerEvent {
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, ...init });
  }
};

// jsdom throws for a pointer that isn't pressed, and doesn't count one that
// only exists in a test's events. Real capture is covered in e2e/.
Element.prototype.setPointerCapture = () => {};

// Reduced motion, so that zooms and scrolls arrive at once. Tests of the
// motion itself stub this.
globalThis.matchMedia = (query) =>
  Object.assign(new EventTarget(), {
    matches: query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
  });

// Testing Library drops a space at the edge of an inline element from an
// accessible name ("Due:Card"), which browsers keep. Tests of such a name
// make that space optional.

// jsdom has <dialog> but not showModal. This opens it and moves focus to
// the first control, as browsers do. Positioning, the inert page behind it
// and closing on Escape are real-browser behaviour, covered in e2e/.
if (typeof HTMLDialogElement.prototype.showModal === "undefined") {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
    this.querySelector<HTMLElement>("input:enabled, button:enabled")?.focus();
  };
}

// What one test stores is not for the next.
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
