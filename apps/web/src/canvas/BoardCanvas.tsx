import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { ErrorNote, Loading } from "../components/ui.tsx";
import { canSeeHistory, type Role } from "../lib/roles.ts";
import { AiButton, AiPanel } from "./AiPanel.tsx";
import { BoardEnded, BoardNotices, LiveStatus } from "./BoardNotices.tsx";
import { byStackingOrder } from "./changes.ts";
import { commentNews } from "./comments.ts";
import { CommentsPanel } from "./CommentsPanel.tsx";
import { connectCanvas, createLiveCanvas } from "./connectCanvas.ts";
import { boundsOf, overlaps } from "./geometry.ts";
import { HistoryPanel, useVersion, VersionBar } from "./HistoryPanel.tsx";
import type { LiveBoard } from "./live.ts";
import { ObjectView } from "./ObjectView.tsx";
import { OthersLayer } from "./OthersLayer.tsx";
import { drawnByOthers, withPreview } from "./presence.ts";
import { getLiveBoard, holdLiveBoard } from "./openBoards.ts";
import { SelectionBar } from "./SelectionBar.tsx";
import { SelectionLayer } from "./SelectionLayer.tsx";
import { boardKey } from "./storage.ts";
import { CanvasContext, createCanvasStore, useCanvas, useCanvasStore, type CanvasStore } from "./store.ts";
import { Toolbar } from "./Toolbar.tsx";
import { TEMPLATES, templateObjects, type TemplateId } from "./templates.ts";
import { useGestures } from "./useGestures.ts";
import { useShortcuts } from "./useShortcuts.ts";
import { createVoice } from "./voice.ts";
import { VoicePanel } from "./VoicePanel.tsx";
import { ZoomControls } from "./ZoomControls.tsx";

const GRID = 24;
const TILE = 200;

interface BoardCanvasProps {
  boardId: string;
  userId: string;
  /** Called when the role on the live board is known, and whenever it changes. */
  onRole(role: Role): void;
  panels: Panels;
  /** What to put on the board once it has arrived, if it is still empty. */
  template: TemplateId | null;
  /** Called when that has been done. */
  onFilled(): void;
}

/** What is open beside the canvas. The buttons for it are outside of it. */
export interface Panels {
  open: "history" | "comments" | null;
  setOpen(open: Panels["open"]): void;
  /** The comment to go to once the comments are there. */
  goTo: string | null;
  onArrived(): void;
}

/** The whiteboard for one board. Give it a new `key` when the board or the user changes. */
export function BoardCanvas({ boardId, userId, onRole, panels, template, onFilled }: BoardCanvasProps) {
  const [live] = useState(() => getLiveBoard(userId, boardId));
  useEffect(() => holdLiveBoard(live), [live]);
  const { loaded, ended, role } = useStore(live.state);
  useEffect(() => {
    if (role) onRole(role);
  }, [role, onRole]);

  if (ended) return <BoardEnded live={live} ended={ended} />;
  if (!loaded) return <LoadingBoard />;
  return <Canvas live={live} boardId={boardId} userId={userId} storageKey={boardKey(userId, boardId)} panels={panels} template={template} onFilled={onFilled} />;
}

function LoadingBoard() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p role="status" className="grid size-full place-items-center px-8 text-center text-sm text-muted">
      {slow ? "Still trying to reach the server. The board opens as soon as it answers." : "Loading the board…"}
    </p>
  );
}

interface CanvasProps extends Pick<BoardCanvasProps, "template" | "onFilled"> {
  live: LiveBoard;
  boardId: string;
  userId: string;
  storageKey: string;
  panels: Panels;
}

function Canvas({ live, boardId, userId, storageKey, panels, template, onFilled }: CanvasProps) {
  const [store] = useState(() => createLiveCanvas(live));
  useEffect(() => connectCanvas(store, live), [store, live]);
  const readOnly = useStore(store, (s) => s.readOnly);
  useEffect(() => {
    if (!template || readOnly) return;
    if (Object.keys(store.getState().objects).length === 0) fillWith(store, template);
    onFilled();
  }, [store, template, readOnly, onFilled]);
  const role = useStore(live.state, (s) => s.role);
  const [shownId, setShownId] = useState<string | null>(null);
  // Kept here so that text which is not on the board yet outlives closing the panel.
  const [voice] = useState(() => createVoice());
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const reader = canSeeHistory(role) ? role : null;
  const historyOpen = panels.open === "history" && reader !== null;
  const commentsOpen = panels.open === "comments";
  const versionId = historyOpen ? shownId : null;
  // Opening the history again starts with the board, not with what was looked at last time.
  useEffect(() => {
    if (panels.open !== "history") setShownId(null);
  }, [panels.open]);
  // One panel at a time.
  useEffect(() => {
    if (panels.open) setAiOpen(false);
  }, [panels.open]);
  useEffect(
    () => live.state.subscribe((now, before) => {
      if (now.commentNews !== before.commentNews) commentNews.setState((n) => n + 1, true);
    }),
    [live],
  );
  function showVersion(id: string | null) {
    // Finish what is being typed or dragged, and stop pointing at things for the others.
    store.getState().finishEdit();
    store.getState().commit();
    store.getState().select([]);
    store.setState({ pointer: null });
    setShownId(id);
    if (id) panels.setOpen("history");
  }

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
        {versionId && reader ? (
          <VersionView key={versionId} live={live} boardId={boardId} role={reader} id={versionId} onBack={() => showVersion(null)} />
        ) : (
          <>
            <Surface />
            <EmptyHint />
            {!readOnly && <SelectionBar />}
            {!readOnly && <Toolbar voiceOpen={voiceOpen} onVoice={() => setVoiceOpen(!voiceOpen)} />}
            {!readOnly && voiceOpen && <VoicePanel voice={voice} onClose={() => setVoiceOpen(false)} />}
            <ZoomControls />
            <LiveStatus live={live} />
            {/* Next to the open panel, not under it. */}
            <div className={historyOpen || commentsOpen ? "sm:absolute sm:inset-y-0 sm:right-[20.5rem] sm:left-0 pointer-events-none" : "contents"}>
              <BoardNotices live={live} boardId={boardId} storageKey={storageKey} onShowVersion={reader ? showVersion : undefined} />
            </div>
          </>
        )}
        {historyOpen ? (
          <HistoryPanel
            boardId={boardId}
            role={reader}
            live={live}
            shownId={versionId}
            onShow={showVersion}
            onClose={() => {
              showVersion(null);
              panels.setOpen(null);
            }}
          />
        ) : commentsOpen ? (
          <CommentsPanel
            boardId={boardId}
            userId={userId}
            role={role}
            live={live}
            goTo={panels.goTo}
            onArrived={panels.onArrived}
            onClose={() => panels.setOpen(null)}
          />
        ) : (
          aiOpen && <AiPanel boardId={boardId} role={role} onShowComments={() => panels.setOpen("comments")} onClose={() => setAiOpen(false)} />
        )}
        {!versionId && (panels.open || !aiOpen) && (
          <AiButton
            // On phones the history covers the whole board.
            className={historyOpen ? "max-sm:hidden" : ""}
            onOpen={() => {
              panels.setOpen(null);
              setAiOpen(true);
            }}
          />
        )}
      </div>
    </CanvasContext>
  );
}

interface VersionViewProps {
  live: LiveBoard;
  boardId: string;
  role: Role;
  id: string;
  onBack(): void;
}

/** An earlier version in place of the board. It has a store of its own, so nothing here can reach the board. */
function VersionView({ live, boardId, role, id, onBack }: VersionViewProps) {
  const { version, objects, error } = useVersion(boardId, id);
  const store = useMemo(() => objects && createCanvasStore(Object.fromEntries(objects.map((o) => [o.id, o])), true), [objects]);
  return (
    <>
      <VersionBar live={live} boardId={boardId} role={role} version={version} objects={objects} onBack={onBack} />
      {error && (
        <div className="grid size-full place-items-center px-8">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      {!store && !error && <Loading label="Loading this version" />}
      {store && (
        <CanvasContext value={store}>
          <Surface />
          {objects!.length === 0 && (
            <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-muted">The board was empty in this version.</p>
          )}
          <div className="contents max-sm:hidden">
            <ZoomControls />
          </div>
        </CanvasContext>
      )}
    </>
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
        // From afar nobody sees the shadows of the notes, but drawing thousands of them makes moving around slow.
        className={`absolute top-0 left-0 origin-top-left ${viewport.zoom < 0.4 ? "[&_[data-type=sticky]]:shadow-none" : ""}`}
      >
        <VisibleObjects />
      </div>
      <SelectionLayer />
      <OthersLayer />
    </div>
  );
}

/** Renders only the objects on or near the screen, so large boards stay fast. */
const VisibleObjects = memo(function VisibleObjects() {
  const objects = useCanvas((s) => s.objects);
  const editingId = useCanvas((s) => s.editingId);
  const unsaved = useCanvas((s) => s.unsaved);
  const previews = useCanvas((s) => s.previews);
  // The list is worked out again only after panning a whole tile, not on every frame.
  const column = useCanvas((s) => Math.floor(-s.viewport.x / TILE));
  const row = useCanvas((s) => Math.floor(-s.viewport.y / TILE));
  const zoom = useCanvas((s) => s.viewport.zoom);
  const screen = useCanvas((s) => s.screen);
  const sorted = useMemo(() => Object.values(objects).sort(byStackingOrder), [objects]);
  // Show what others are dragging where they have it, except what this user is changing right now.
  const shown = useMemo(() => {
    if (previews.size === 0) return sorted;
    const placed = sorted.map((o) => (o.id in unsaved || o.id === editingId ? o : withPreview(o, previews.get(o.id))));
    const drawn = drawnByOthers(previews, objects);
    return drawn.length > 0 ? [...placed, ...drawn].sort(byStackingOrder) : placed;
  }, [sorted, previews, unsaved, editingId, objects]);
  const area = {
    x: ((column - 1) * TILE) / zoom,
    y: ((row - 1) * TILE) / zoom,
    w: (screen.w + TILE * 3) / zoom,
    h: (screen.h + TILE * 3) / zoom,
  };
  return shown
    .filter((o) => o.id === editingId || overlaps(boundsOf(o), area))
    .map((o) => <ObjectView key={o.id} object={o} editing={o.id === editingId} />);
});

/** Adds a template in one undo step, and shows all of it. */
function fillWith(store: CanvasStore, id: TemplateId) {
  store.getState().edit(Object.fromEntries(templateObjects(id).map((object) => [object.id, object])));
  store.getState().fit();
}

function EmptyHint() {
  const store = useCanvasStore();
  const empty = useCanvas((s) => Object.keys(s.objects).length === 0 && s.pending === null);
  const readOnly = useCanvas((s) => s.readOnly);
  if (!empty) return null;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center px-8 text-center">
      <div className="font-brand">
        <svg viewBox="0 0 190 110" className="mx-auto mb-5 w-48" aria-hidden>
          <path d="M6 26l64-11 9 61-64 11z" className="fill-rose" />
          <path d="M112 10l64 11-9 61-64-11z" className="fill-mint" />
          <path d="M60 22h68v54l-15 15H60z" className="fill-sun" />
          <path d="M128 76h-15v15z" className="fill-black/20" />
          <path d="M94 42v28M80 56h28" strokeWidth={6} strokeLinecap="round" className="stroke-navy" />
        </svg>
        <p className="text-xl font-bold">This board is empty</p>
        <p className="mt-1 text-muted">
          {readOnly
            ? "What others add shows up here right away."
            : "Pick a tool to start, or press N and click to add a sticky note."}
        </p>
        {!readOnly && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-sm">
            <span className="text-muted">Or start with a template:</span>
            {TEMPLATES.map(({ id, name }) => (
              <button
                key={id}
                type="button"
                onClick={() => fillWith(store, id)}
                className="pointer-events-auto rounded-lg border border-line bg-white px-3 py-1.5 font-medium shadow-sm transition hover:border-brand hover:text-brand"
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
