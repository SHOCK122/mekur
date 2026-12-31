import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { ensureTemporal } from "../src/lib/temporal.js";
import { LAYOUT_KEY } from "../src/lib/timelineLayout.js";

// Node 22 has no Temporal.
await ensureTemporal();

// A layout chosen in one test is not for the next.
afterEach(() => localStorage.removeItem(LAYOUT_KEY));

// jsdom has no PointerEvent, so `fireEvent.pointerMove(el, { clientX })`
// dispatched a plain Event and the coordinates were silently dropped:
// handlers read `undefined`, and drag/pan tests computed with NaN. A
// MouseEvent carries the coordinates; that is all the handlers read.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "mouse";
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}

// jsdom has <dialog> but not showModal. This opens it and moves focus to
// the first control, as browsers do. Positioning, the inert page behind it
// and closing on Escape are real-browser behaviour, covered in e2e/.
if (typeof HTMLDialogElement.prototype.showModal === "undefined") {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
    this.querySelector<HTMLElement>("input:enabled, button:enabled")?.focus();
  };
}
