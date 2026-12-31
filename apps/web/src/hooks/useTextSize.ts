import { useLayoutEffect, useState, type RefObject } from "react";

export interface TextSize {
  /** A text's width in px. */
  width: (text: string) => number;
  lineHeight: number;
}

/** Text sizes in an element's font. Drawing text on a canvas is not needed
 * to measure it, so this never lays the page out. */
function textSize(element: HTMLElement | null): TextSize {
  const style = element ? getComputedStyle(element) : null;
  const fontPx = parseFloat(style?.fontSize ?? "") || 12;
  const lineHeight = Math.ceil(parseFloat(style?.lineHeight ?? "") || fontPx * 1.3);
  const context =
    typeof CanvasRenderingContext2D === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!style || !context) return { width: (text) => Math.ceil(text.length * fontPx * 0.62), lineHeight };
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const known = new Map<string, number>();
  return {
    width: (text) => {
      let width = known.get(text);
      if (width === undefined) {
        if (known.size >= 1000) known.clear();
        width = Math.ceil(context.measureText(text).width);
        known.set(text, width);
      }
      return width;
    },
    lineHeight,
  };
}

/** Text sizes in the font of `element`. They are measured again when the text
 * size changes, which resizes `sample`, a text inside it. */
export function useTextSize(element: RefObject<HTMLElement | null>, sample: RefObject<HTMLElement | null>): TextSize {
  const [size, setSize] = useState<TextSize>(() => textSize(null));
  useLayoutEffect(() => {
    const measure = () => setSize(textSize(element.current));
    measure();
    if (typeof ResizeObserver === "undefined" || !sample.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(sample.current);
    return () => observer.disconnect();
  }, [element, sample]);
  return size;
}
