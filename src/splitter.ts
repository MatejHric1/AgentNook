// A thin bar between two panels that resizes one of them when dragged. The size is remembered.

import { remember } from "./store";

type Options = {
  /** Where the bar sits relative to the panel it resizes. */
  edge: "right" | "left" | "top";
  min: number;
  max: number;
  /** The size before the user has ever dragged. */
  initial: number;
};

/** Makes `bar` resize `panel` (its width, or its height when the bar is on its top edge). */
export function splitter(bar: HTMLElement, panel: HTMLElement, key: string, options: Options) {
  const vertical = options.edge === "top";
  const apply = (size: number) => {
    const fitted = Math.round(Math.min(options.max, Math.max(options.min, size)));
    panel.style[vertical ? "height" : "width"] = `${fitted}px`;
    return fitted;
  };
  let size = apply(Number(localStorage.getItem(key)) || options.initial);

  bar.classList.add("splitter", vertical ? "splitter-h" : "splitter-v");
  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const from = vertical ? event.clientY : event.clientX;
    const start = size;
    // Dragging away from the panel makes it bigger: to the right for a bar on its right edge.
    const sign = options.edge === "right" ? 1 : -1;
    const onMove = (e: PointerEvent) => {
      size = apply(start + sign * ((vertical ? e.clientY : e.clientX) - from));
    };
    const onUp = () => {
      bar.removeEventListener("pointermove", onMove);
      bar.removeEventListener("pointerup", onUp);
      bar.removeEventListener("pointercancel", onUp);
      bar.removeEventListener("lostpointercapture", onUp);
      document.body.classList.remove("resizing");
      remember(key, String(size));
    };
    document.body.classList.add("resizing"); // keeps the cursor and stops text from being selected
    // The bar "captures" the pointer: every move comes to it, also over the editor, the page
    // preview (a frame swallows the mouse otherwise) or outside the window – so a drag can
    // neither get stuck half-way nor go on after the button is let go elsewhere.
    bar.setPointerCapture(event.pointerId);
    bar.addEventListener("pointermove", onMove);
    bar.addEventListener("pointerup", onUp);
    bar.addEventListener("pointercancel", onUp);
    bar.addEventListener("lostpointercapture", onUp);
  });
}
