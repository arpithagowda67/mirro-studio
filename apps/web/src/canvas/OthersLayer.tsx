import { memo } from "react";
import type { Person } from "@mirro/board";
import { boundsOf, overlaps, toScreen } from "./geometry.ts";
import { withPreview } from "./presence.ts";
import { useCanvas } from "./store.ts";

/** What others have selected, and their cursors. */
export function OthersLayer() {
  const people = useCanvas((s) => s.people);
  if (people.length === 0) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-clip">
      {people.map((p) => p.selected.length > 0 && <Selection key={p.id} selected={p.selected} name={p.name} color={p.color} />)}
      <Cursors people={people} />
    </div>
  );
}

/** Drawn in screen pixels, like the user's own selection but a little further out, so both stay visible. */
const Selection = memo(function Selection({ selected, name, color }: Pick<Person, "selected" | "name" | "color">) {
  const objects = useCanvas((s) => s.objects);
  const previews = useCanvas((s) => s.previews);
  const viewport = useCanvas((s) => s.viewport);
  const screen = useCanvas((s) => s.screen);
  const boxes = selected.flatMap((id) => {
    const object = objects[id];
    if (!object) return [];
    const box = toScreen(boundsOf(withPreview(object, previews.get(id))), viewport);
    return overlaps(box, { x: 0, y: 0, ...screen }) ? { id, ...box } : [];
  });
  return boxes.map(({ id, x, y, w, h }, i) => (
    <div
      key={id}
      data-selected-by={name}
      style={{ left: x, top: y, width: w, height: h, outlineColor: color }}
      className="absolute outline-2 outline-offset-4"
    >
      {i === 0 && (
        <span style={{ backgroundColor: color }} className="absolute -top-6 -left-1.5 max-w-40 truncate rounded px-1.5 text-xs text-white">
          {name}
        </span>
      )}
    </div>
  ));
});

/** Placed in world coordinates, so that only the cursor's own movement is smoothed, not panning. */
function Cursors({ people }: { people: readonly Person[] }) {
  const { x, y, zoom } = useCanvas((s) => s.viewport);
  return (
    <div style={{ transform: `translate(${x}px, ${y}px) scale(${zoom})` }} className="absolute top-0 left-0 origin-top-left">
      {people.map(
        ({ id, name, color, cursor }) =>
          cursor && (
            <div
              key={id}
              data-cursor-of={name}
              style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}
              className="absolute top-0 left-0 transition-transform duration-75 ease-linear motion-reduce:transition-none"
            >
              <div style={{ transform: `scale(${1 / zoom})` }} className="origin-top-left">
                <svg width="18" height="20" viewBox="0 0 18 20" className="block drop-shadow">
                  <path d="M1 1 L16 11 L9 12 L5.5 18.5 Z" fill={color} stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
                </svg>
                <span style={{ backgroundColor: color }} className="ml-3 block w-max max-w-40 truncate rounded px-1.5 py-0.5 text-xs text-white">
                  {name}
                </span>
              </div>
            </div>
          ),
      )}
    </div>
  );
}
