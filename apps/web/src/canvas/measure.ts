import type { CanvasObject } from "./types.ts";

/** Space above and below the text, matching the padding in ObjectView. */
export const TEXT_PADDING: Record<CanvasObject["type"], number> = {
  sticky: 32,
  text: 8,
  rect: 24,
  ellipse: 0,
  connector: 0,
  frame: 16,
};

/** The largest box inside an ellipse is about 71% as wide and as high. */
export const ELLIPSE_INSET = (1 - Math.SQRT1_2) / 2;

/** Text elements are exactly as tall as their text; other objects only grow to fit it. */
export function fitHeight(object: CanvasObject, contentHeight: number): number {
  if (object.type === "ellipse") return Math.max(object.h, Math.ceil(contentHeight * Math.SQRT2) + 4);
  const needed = contentHeight + TEXT_PADDING[object.type];
  return object.type === "text" ? needed : Math.max(object.h, needed);
}

/** Measures an object's rendered text. Undefined when it has no text on screen. */
export function heightForText(object: CanvasObject, surface: Element): number | undefined {
  const content = surface.querySelector<HTMLElement>(`[data-object-id="${CSS.escape(object.id)}"] [data-text]`);
  return content && object.text ? fitHeight(object, content.offsetHeight) : undefined;
}
