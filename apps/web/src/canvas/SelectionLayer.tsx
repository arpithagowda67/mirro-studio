import { boundsOf, overlaps, toScreen } from "./geometry.ts";
import { withPreview } from "./presence.ts";
import { useCanvas } from "./store.ts";
import type { CanvasObject, Handle, Point } from "./types.ts";

const cursors: Record<Handle, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  e: "ew-resize",
  start: "move",
  end: "move",
};

/** Where each handle sits on the object, in world coordinates. */
function handlesOf(o: CanvasObject): [Handle, Point][] {
  const [right, bottom] = [o.x + o.w, o.y + o.h];
  if (o.type === "connector") return [["start", o], ["end", { x: right, y: bottom }]];
  if (o.type === "text") return [["e", { x: right, y: o.y + o.h / 2 }]];
  return [
    ["nw", o],
    ["ne", { x: right, y: o.y }],
    ["sw", { x: o.x, y: bottom }],
    ["se", { x: right, y: bottom }],
  ];
}

/** Outlines, resize handles and the selection rectangle. Drawn in screen pixels, so zoom doesn't change their size. */
export function SelectionLayer() {
  const objects = useCanvas((s) => s.objects);
  const selected = useCanvas((s) => s.selected);
  const viewport = useCanvas((s) => s.viewport);
  const screen = useCanvas((s) => s.screen);
  const marquee = useCanvas((s) => s.marquee);
  const readOnly = useCanvas((s) => s.readOnly);
  const editingId = useCanvas((s) => s.editingId);
  const unsaved = useCanvas((s) => s.unsaved);
  const previews = useCanvas((s) => s.previews);

  const items = selected.flatMap((id) => objects[id] ?? []).map((o) => (o.id in unsaved || o.id === editingId ? o : withPreview(o, previews.get(o.id))));
  // The one object that can be resized.
  const single = items.length === 1 && !readOnly && !marquee && !editingId ? items[0] : undefined;
  const place = (box: { x: number; y: number; w: number; h: number }) => ({
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
  });

  return (
    <div className="pointer-events-none absolute inset-0">
      {items.map((o) => {
        const box = toScreen(boundsOf(o), viewport);
        if (o === single && o.type === "connector") return null;
        if (!overlaps(box, { x: 0, y: 0, ...screen })) return null;
        return <div key={o.id} data-selected={o.id} style={place(box)} className="absolute outline-2 outline-offset-2 outline-blue-600" />;
      })}
      {single &&
        handlesOf(single).map(([handle, point]) => {
          const at = toScreen({ ...point, w: 0, h: 0 }, viewport);
          return (
            // The touch area is larger than the visible dot.
            <div
              key={handle}
              data-handle={handle}
              style={{ left: at.x - 11, top: at.y - 11, cursor: cursors[handle] }}
              className="pointer-events-auto absolute grid size-[22px] place-items-center"
            >
              <span className="size-2.5 rounded-full border-2 border-blue-600 bg-white" />
            </div>
          );
        })}
      {marquee && (
        <div style={place(toScreen(marquee, viewport))} className="absolute border border-blue-600 bg-blue-600/10" />
      )}
    </div>
  );
}
