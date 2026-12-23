import { Maximize, Minus, Plus } from "lucide-react";
import { useCanvas, useCanvasStore } from "./store.ts";

const button = "grid size-8 place-items-center rounded-lg hover:bg-paper";

export function ZoomControls() {
  const actions = useCanvasStore().getState();
  const zoom = useCanvas((s) => s.viewport.zoom);
  return (
    <div
      role="group"
      aria-label="Zoom"
      className="absolute top-3 right-3 flex items-center rounded-xl border border-line bg-white p-1 shadow-md sm:top-auto sm:right-4 sm:bottom-4"
    >
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => actions.zoom(1 / 1.25)} className={button}>
        <Minus size={16} aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Reset zoom to 100%"
        title="Reset to 100%"
        onClick={() => actions.zoom(1 / zoom)}
        className="w-12 rounded-lg py-1.5 text-xs font-medium tabular-nums hover:bg-paper"
      >
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => actions.zoom(1.25)} className={button}>
        <Plus size={16} aria-hidden />
      </button>
      <button type="button" aria-label="Fit board to screen" title="Fit to screen" onClick={actions.fit} className={button}>
        <Maximize size={16} aria-hidden />
      </button>
    </div>
  );
}
