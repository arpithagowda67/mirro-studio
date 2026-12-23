import { Check, Copy, Trash2 } from "lucide-react";
import { boundsOfAll, toScreen } from "./geometry.ts";
import { PALETTE } from "./palette.ts";
import { useCanvas, useCanvasStore } from "./store.ts";
import { COLORS } from "./types.ts";

const HALF_WIDTH = 150;
const HEIGHT = 44;
const GAP = 16;

const iconButton = "rounded-lg p-1.5 hover:bg-paper";

/** Colour, duplicate and delete for the selected objects, floating just above them. */
export function SelectionBar() {
  const actions = useCanvasStore().getState();
  const objects = useCanvas((s) => s.objects);
  const selected = useCanvas((s) => s.selected);
  const viewport = useCanvas((s) => s.viewport);
  const screen = useCanvas((s) => s.screen);
  const busy = useCanvas((s) => s.readOnly || s.pending !== null || s.marquee !== null);

  const items = selected.flatMap((id) => objects[id] ?? []);
  const bounds = boundsOfAll(items);
  if (busy || !bounds) return null;

  const box = toScreen(bounds, viewport);
  const above = box.y - HEIGHT - GAP;
  const top = above >= 8 ? above : box.y + box.h + GAP;
  const left = Math.min(screen.w - HALF_WIDTH - 8, Math.max(HALF_WIDTH + 8, box.x + box.w / 2));

  return (
    <div
      role="toolbar"
      aria-label="Selection"
      style={{ left, top: Math.max(8, Math.min(screen.h - HEIGHT - 8, top)) }}
      className="absolute flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-line bg-white px-2 py-1.5 shadow-lg"
    >
      {COLORS.map((color) => {
        const active = items.every((o) => o.color === color);
        return (
          <button
            key={color}
            type="button"
            aria-label={`${color} colour`}
            title={color}
            aria-pressed={active}
            onClick={() => actions.setColor(color)}
            style={{ backgroundColor: PALETTE[color].fill, borderColor: PALETTE[color].ink }}
            className="grid size-6 place-items-center rounded-full border transition-transform hover:scale-110"
          >
            {active && <Check size={14} aria-hidden />}
          </button>
        );
      })}
      <span className="mx-0.5 h-6 w-px bg-line" />
      <button type="button" aria-label="Duplicate" title="Duplicate (Ctrl+D)" onClick={actions.duplicateSelected} className={iconButton}>
        <Copy size={18} aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Delete selection"
        title="Delete (Del)"
        onClick={actions.deleteSelected}
        className={`${iconButton} text-red-700`}
      >
        <Trash2 size={18} aria-hidden />
      </button>
    </div>
  );
}
