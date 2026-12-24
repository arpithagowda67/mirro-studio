import { useEffect, useState, type PointerEvent, type RefObject } from "react";
import { createGestures } from "./gestures.ts";
import { heightForText } from "./measure.ts";
import { useCanvasStore } from "./store.ts";
import type { Handle, Point } from "./types.ts";

/** Passes the canvas's mouse, touch, pen, wheel and Escape events to the gesture code. */
export function useGestures(surface: RefObject<HTMLDivElement | null>) {
  const store = useCanvasStore();
  const [gestures] = useState(() => createGestures(store, (object) => heightForText(object, surface.current!)));

  // Read the position every time, so scrolling the page can't make it wrong.
  const localPoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = surface.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  useEffect(() => {
    const element = surface.current!;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      const [dx, dy] = [event.deltaX * unit, event.deltaY * unit];
      gestures.changeView((s) => {
        // Browsers report a trackpad pinch as a wheel event with ctrlKey set.
        if (event.ctrlKey || event.metaKey) {
          s.zoom(Math.exp(-Math.max(-60, Math.min(60, dy)) * 0.008), localPoint(event));
        } else if (event.shiftKey && dx === 0) s.pan(-dy, 0);
        else s.pan(-dx, -dy);
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Handled before the other shortcuts, where Escape clears the selection.
      if (event.key === "Escape" && gestures.escape()) event.stopImmediatePropagation();
    };
    // React's wheel listeners are passive, so this one is added by hand to stop the page from zooming.
    element.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown, { capture: true });
    // Switching to another tab doesn't count as leaving the canvas for the browser.
    const onHide = () => {
      if (document.hidden) store.setState({ pointer: null });
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      element.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      document.removeEventListener("visibilitychange", onHide);
      store.setState({ pointer: null });
    };
  }, [gestures, store, surface]);

  return {
    onPointerDown(event: PointerEvent) {
      const target = event.target as Element;
      // Let the browser place the cursor and select text inside the element being edited.
      if (target.closest("textarea") || event.button > 1) return;
      // Leaving a text field finishes that edit before the new gesture starts.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      surface.current!.setPointerCapture(event.pointerId);
      gestures.press({
        pointerId: event.pointerId,
        point: localPoint(event),
        handle: target.closest<HTMLElement>("[data-handle]")?.dataset.handle as Handle | undefined,
        objectId: target.closest<HTMLElement>("[data-object-id]")?.dataset.objectId,
        shift: event.shiftKey,
        middleButton: event.button === 1,
      });
    },
    onPointerMove(event: PointerEvent) {
      const point = localPoint(event);
      store.setState({ pointer: point });
      gestures.move(event.pointerId, point);
    },
    /** Also happens when a finger is lifted. */
    onPointerLeave: () => store.setState({ pointer: null }),
    onPointerUp: (event: PointerEvent) => gestures.release(event.pointerId, localPoint(event), event.timeStamp),
    onPointerCancel: (event: PointerEvent) => gestures.lose(event.pointerId),
  };
}
