import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { byStackingOrder } from "./changes.ts";
import { boundsOf, overlaps } from "./geometry.ts";
import { ObjectView } from "./ObjectView.tsx";
import { RecoveryScreen } from "./RecoveryScreen.tsx";
import { SelectionBar } from "./SelectionBar.tsx";
import { SelectionLayer } from "./SelectionLayer.tsx";
import { boardKey, drawable, readBoard, repairBoard, type SaveStatus } from "./storage.ts";
import type { Objects } from "./types.ts";
import { CanvasContext, createCanvasStore, useCanvas, useCanvasStore } from "./store.ts";
import { connectStorage } from "./sync.ts";
import { Toolbar } from "./Toolbar.tsx";
import { useGestures } from "./useGestures.ts";
import { useShortcuts } from "./useShortcuts.ts";
import { ZoomControls } from "./ZoomControls.tsx";

const GRID = 24;
const TILE = 200;

interface BoardCanvasProps {
  boardId: string;
  userId: string;
  readOnly: boolean;
}

/** The whiteboard for one board. Give it a new `key` when any of its props change. */
export function BoardCanvas({ boardId, userId, readOnly }: BoardCanvasProps) {
  const storageKey = boardKey(userId, boardId);
  const [stored, setStored] = useState(() => readBoard(storageKey));
  if (stored.status === "damaged") {
    return <RecoveryScreen storageKey={storageKey} damaged={stored} onRepaired={() => setStored(readBoard(storageKey))} />;
  }
  return <Canvas entries={stored.entries} storageKey={storageKey} readOnly={readOnly} />;
}

function Canvas({ entries, storageKey, readOnly }: { entries: Objects; storageKey: string; readOnly: boolean }) {
  const [store] = useState(() => createCanvasStore(drawable(entries), readOnly));
  const [status, setStatus] = useState<SaveStatus>("saved");
  const connection = useRef<ReturnType<typeof connectStorage>>(null);
  useEffect(() => {
    const current = connectStorage(store, storageKey, setStatus);
    connection.current = current;
    return () => current.disconnect();
  }, [store, storageKey]);

  /** The stored copy was damaged while this board was open: keep it aside and save this one. */
  const replaceDamaged = useCallback(() => {
    if (!repairBoard(storageKey, store.getState().objects)) return setStatus("full");
    setStatus("saved");
    connection.current?.save();
  }, [store, storageKey]);

  return (
    <CanvasContext value={store}>
      <div
        // After a mouse click on a button, give the keyboard back to the canvas. Otherwise Space
        // would press the button again. Keyboard clicks have no detail and keep their focus.
        onClick={(event) => {
          if (event.detail > 0 && document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
        }}
        className="relative size-full overflow-clip"
      >
        <Surface />
        <EmptyHint />
        {!readOnly && <SelectionBar />}
        {!readOnly && <Toolbar />}
        <ZoomControls />
        <div
          role="status"
          className={`pointer-events-none absolute top-3 left-3 max-w-[45%] rounded-lg bg-white/80 px-2 py-1 text-xs sm:left-4 ${status === "saved" ? "text-muted" : "text-red-700"}`}
        >
          {status === "full" && "Not saved: this browser's storage is full or blocked"}
          {status === "damaged" && (
            <>
              Not saved: the stored copy was damaged.{" "}
              <button type="button" onClick={replaceDamaged} className="pointer-events-auto underline underline-offset-2">
                Save this version
              </button>
            </>
          )}
          {status === "saved" && (readOnly ? "View only · Showing this browser's copy" : "Saved in this browser only")}
        </div>
      </div>
    </CanvasContext>
  );
}

/** The area that receives pointer input and holds the board's objects. */
function Surface() {
  const ref = useRef<HTMLDivElement>(null);
  const store = useCanvasStore();
  const handlers = useGestures(ref);
  useShortcuts();

  // Track the canvas size, and show the whole board the first time it is known.
  useLayoutEffect(() => {
    const element = ref.current!;
    const measure = () => store.setState({ screen: { w: element.clientWidth, h: element.clientHeight } });
    measure();
    store.getState().fit();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [store]);

  const viewport = useCanvas((s) => s.viewport);
  const cursor = useCanvas((s) => (s.spaceHeld || s.tool === "hand" ? "grab" : s.tool === "select" ? "default" : "crosshair"));
  // Keep the dots readable by spacing them out as the board gets smaller.
  let step = GRID * viewport.zoom;
  while (step < 14) step *= 2;

  return (
    <div
      ref={ref}
      {...handlers}
      // Stops the browser from moving focus or dragging text; the gesture code handles both.
      onMouseDown={(event) => {
        if (!(event.target as Element).closest("textarea")) event.preventDefault();
      }}
      role="application"
      aria-label="Whiteboard"
      style={{
        cursor,
        backgroundImage: "radial-gradient(circle, #d3cec4 1px, transparent 1px)",
        backgroundSize: `${step}px ${step}px`,
        backgroundPosition: `${viewport.x}px ${viewport.y}px`,
      }}
      className="absolute inset-0 touch-none overflow-clip overscroll-none select-none"
    >
      <div
        style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})` }}
        className="absolute top-0 left-0 origin-top-left"
      >
        <VisibleObjects />
      </div>
      <SelectionLayer />
    </div>
  );
}

/** Renders only the objects on or near the screen, so large boards stay fast. */
const VisibleObjects = memo(function VisibleObjects() {
  const objects = useCanvas((s) => s.objects);
  const editingId = useCanvas((s) => s.editingId);
  // The list is worked out again only after panning a whole tile, not on every frame.
  const column = useCanvas((s) => Math.floor(-s.viewport.x / TILE));
  const row = useCanvas((s) => Math.floor(-s.viewport.y / TILE));
  const zoom = useCanvas((s) => s.viewport.zoom);
  const screen = useCanvas((s) => s.screen);
  const sorted = useMemo(() => Object.values(objects).sort(byStackingOrder), [objects]);
  const area = {
    x: ((column - 1) * TILE) / zoom,
    y: ((row - 1) * TILE) / zoom,
    w: (screen.w + TILE * 3) / zoom,
    h: (screen.h + TILE * 3) / zoom,
  };
  return sorted
    .filter((o) => o.id === editingId || overlaps(boundsOf(o), area))
    .map((o) => <ObjectView key={o.id} object={o} editing={o.id === editingId} />);
});

function EmptyHint() {
  const empty = useCanvas((s) => Object.keys(s.objects).length === 0 && s.pending === null);
  const readOnly = useCanvas((s) => s.readOnly);
  if (!empty) return null;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center px-8 text-center">
      <div>
        <p className="font-medium">This board is empty</p>
        <p className="mt-1 text-sm text-muted">
          {readOnly
            ? "Boards aren't shared between browsers yet, so other people's work doesn't show here."
            : "Pick a tool to start, or press N and click to add a sticky note."}
        </p>
      </div>
    </div>
  );
}
