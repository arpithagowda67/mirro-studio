import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { attachedTo, followShapes } from "./arrows.ts";
import { applyChanges, byStackingOrder, mergeChanges, record, reuseObjects, tidyStep, type Step } from "./changes.ts";
import { zAbove, type Person, type StepResult } from "@mirro/board";
import type { Previews } from "./presence.ts";
import { isBlankText } from "./storage.ts";
import { fitViewport, boundsOfAll, withContents, zoomAt } from "./geometry.ts";
import type { Box, CanvasObject, Changes, Color, Objects, ObjectType, Point, Tool, Viewport } from "./types.ts";

const HISTORY_LIMIT = 200;
const DUPLICATE_OFFSET = 24;

/** A document that others work on too. It takes the place of the store's own undo history. */
export interface SharedBoard {
  objects(): Objects;
  /** Applies changes as one undo step, or as part of the latest one. */
  edit(changes: Changes, options: { extend: boolean }): void;
  /** Takes back the latest step without a way to redo it. */
  cancel(): void;
  undo(): StepResult;
  redo(): StepResult;
  canUndo(): boolean;
  canRedo(): boolean;
  latestStep(): unknown;
}

export interface CanvasState {
  readOnly: boolean;
  objects: Objects;
  /** Steps to undo and redo. Each holds only the fields it changed. Empty on a shared board. */
  past: Step[];
  future: Step[];
  canUndo: boolean;
  canRedo: boolean;
  /** Explains an undo or redo that others' work has limited. */
  hint: string | null;
  /** What the current drag or text edit has changed so far, or null when there is none. */
  pending: Step | null;
  /** Local changes that have not been saved yet, or on a shared board, not been shared yet. */
  unsaved: Changes;

  selected: string[];
  editingId: string | null;
  tool: Tool;
  spaceHeld: boolean;
  /** Where the pointer is, in screen pixels, or null when it is not over the canvas. */
  pointer: Point | null;
  /** The others on the board, and what they are dragging. Neither is part of the board. */
  people: readonly Person[];
  previews: Previews;
  marquee: Box | null;
  viewport: Viewport;
  screen: { w: number; h: number };
  lastColor: Record<ObjectType, Color>;

  // A drag or text edit: begin, any number of previews, then commit (one undo step) or cancel.
  begin(): void;
  preview(changes: Changes): void;
  commit(): void;
  cancel(): void;
  /** Applies a change as one undo step. */
  edit(changes: Changes): void;
  undo(): void;
  redo(): void;

  /** Shows objects saved elsewhere, such as in another tab, with this tab's unsaved changes on top. */
  receive(objects: Objects): void;
  setUnsaved(changes: Changes): void;
  /** After the shared document has forgotten every undo step. */
  forgetSteps(): void;
  /** Follows a change of role while the board is open. Drops a drag in progress. */
  setReadOnly(readOnly: boolean): void;

  /** Builds a new object on top of the others. It is not on the board until previewed or edited in. */
  build(type: ObjectType, box: Box): CanvasObject;
  startEdit(id: string): void;
  finishEdit(): void;
  setColor(color: Color): void;
  deleteSelected(): void;
  duplicateSelected(): void;
  /** `repeat` means the key is being held down, which continues the same undo step. */
  moveSelected(dx: number, dy: number, repeat: boolean): void;

  select(ids: string[]): void;
  setTool(tool: Tool): void;
  pan(dx: number, dy: number): void;
  zoom(factor: number, at?: Point): void;
  fit(): void;
}

/**
 * A position is one decision. After dragging something straight to the right, its height counts too,
 * or it could end up at this person's x and at the y of someone who moved it meanwhile.
 */
function wholePositions(changes: Changes, all: Changes): Changes {
  return Object.fromEntries(
    Object.entries(changes).map(([id, change]) => {
      const full = all[id];
      if (!change || !full || !("x" in change || "y" in change)) return [id, change];
      return [id, { ...change, x: full.x, y: full.y }];
    }),
  );
}

/**
 * One store per open board. All object changes go through begin/preview/commit, edit, undo, redo or receive.
 *
 * With `shared`, the objects live in that document. A drag is shown here only and written when it ends;
 * typing is written as it happens. Without it, the store keeps the objects and the undo history itself.
 */
export function createCanvasStore(initial: Objects, readOnly: boolean, shared?: SharedBoard) {
  return createStore<CanvasState>((set, get) => {
    /** Shows a new version of the board, dropping deleted objects from the selection. */
    const show = (objects: Objects, unsaved = get().unsaved) =>
      set((s) => ({ objects, unsaved, selected: s.selected.every((id) => objects[id]) ? s.selected : s.selected.filter((id) => objects[id]) }));
    /** The only way local changes reach the board. */
    const write = (changes: Changes) => show(applyChanges(get().objects, changes), mergeChanges(get().unsaved, changes));
    /** The step made by the last arrow-key move, while holding the key may still continue it. */
    let lastNudge: unknown;
    /** What it moved. Holding the key keeps moving just that, not what a frame has come to lie around. */
    let nudged: string[] = [];
    let nudgedArrows: string[] = [];
    const latestStep = () => (shared ? shared.latestStep() : get().past.at(-1));
    const updateHistory = () =>
      set((s) => ({
        canUndo: shared ? shared.canUndo() : s.past.length > 0,
        canRedo: shared ? shared.canRedo() : s.future.length > 0,
      }));

    // On a shared board: whether the change in progress continues the latest undo step, and whether
    // part of it is in the document already.
    let extend = false;
    let written = false;
    /** Puts changes into the shared document. They stay on top here until the document shows them. */
    function share(changes: Changes) {
      if (Object.keys(changes).length > 0) {
        shared!.edit(changes, { extend });
        extend = written = true;
      }
      const kept = Object.entries(get().unsaved).filter(([id]) => get().pending && !(id in changes));
      set({ unsaved: Object.fromEntries(kept) });
      get().receive(shared!.objects());
    }
    /** Shares typing so far, but not a text element that is still empty and would be invisible to others. */
    function shareTyping() {
      const { unsaved, objects } = get();
      const isHeld = (id: string) => !!objects[id] && isBlankText(objects[id]) && !shared!.objects()[id];
      share(Object.fromEntries(Object.entries(unsaved).filter(([id]) => !isHeld(id))));
    }
    function reverse(kind: "undo" | "redo") {
      const { status, kept } = shared![kind]();
      const hint =
        status === "replaced"
          ? `Nothing to ${kind} there: someone else has changed it since`
          : kept.length > 0
            ? "Kept, because someone else has worked on it"
            : null;
      set({ hint });
      updateHistory();
    }
    const selectedObjects = () => get().selected.flatMap((id) => get().objects[id] ?? []);
    const topZ = () => Object.values(get().objects).reduce((max, o) => Math.max(max, o.z), 0);

    return {
      readOnly,
      objects: initial,
      past: [],
      future: [],
      canUndo: shared?.canUndo() ?? false,
      canRedo: shared?.canRedo() ?? false,
      hint: null,
      pending: null,
      unsaved: {},
      selected: [],
      editingId: null,
      tool: readOnly ? "hand" : "select",
      spaceHeld: false,
      pointer: null,
      people: [],
      previews: new Map(),
      marquee: null,
      viewport: { x: 0, y: 0, zoom: 1 },
      screen: { w: 0, h: 0 },
      lastColor: { sticky: "yellow", text: "slate", rect: "blue", ellipse: "green", connector: "slate", frame: "slate" },

      begin() {
        // Every edit starts here, so this one check keeps viewers and commenters from changing anything.
        if (get().readOnly) return;
        get().commit();
        extend = written = false;
        set({ pending: { undo: {}, redo: {} }, hint: null });
      },
      preview(changes) {
        const { pending, objects } = get();
        if (!pending) return;
        set({ pending: record(pending, objects, changes) });
        write(changes);
        if (shared && get().editingId) shareTyping();
      },
      commit() {
        const { pending, objects, past, unsaved } = get();
        if (!pending) return;
        if (shared) {
          // What is written already counts, even if the rest puts it back as it was.
          const rest = written ? unsaved : wholePositions(tidyStep({ undo: pending.undo, redo: unsaved }, objects)?.redo ?? {}, unsaved);
          set({ pending: null });
          share(rest);
          return updateHistory();
        }
        const step = tidyStep(pending, objects);
        set(step ? { pending: null, past: [...past, step].slice(-HISTORY_LIMIT), future: [] } : { pending: null });
        updateHistory();
      },
      cancel() {
        const { pending } = get();
        if (!pending) return;
        set({ pending: null });
        if (shared) {
          if (written) shared.cancel();
          share({});
          return updateHistory();
        }
        write(pending.undo);
      },
      edit(changes) {
        get().begin();
        get().preview(changes);
        get().commit();
      },
      undo() {
        const { past, future, pending, readOnly } = get();
        if (shared) return void (pending || readOnly || reverse("undo"));
        const step = past.at(-1);
        if (!step || pending) return;
        set({ past: past.slice(0, -1), future: [step, ...future] });
        write(step.undo);
        updateHistory();
      },
      redo() {
        const { past, future, pending, readOnly } = get();
        if (shared) return void (pending || readOnly || reverse("redo"));
        const step = future[0];
        if (!step || pending) return;
        set({ past: [...past, step], future: future.slice(1) });
        write(step.redo);
        updateHistory();
      },

      receive(incoming) {
        const { objects, unsaved, editingId } = get();
        const next = reuseObjects(objects, applyChanges(incoming, unsaved));
        if (next === objects) return;
        show(next);
        // The object being edited was deleted elsewhere: end the edit, or undo would stay blocked.
        if (editingId && !next[editingId]) {
          set({ editingId: null });
          get().commit();
        }
      },
      setUnsaved: (unsaved) => set({ unsaved }),
      forgetSteps() {
        lastNudge = undefined;
        set({ hint: null });
        updateHistory();
      },
      setReadOnly(readOnly) {
        if (readOnly === get().readOnly) return;
        set({ readOnly, tool: readOnly ? "hand" : "select", pending: null, editingId: null, marquee: null, unsaved: {} });
        if (shared) get().receive(shared.objects());
        updateHistory();
      },

      build: (type, box) => ({
        id: crypto.randomUUID(),
        type,
        ...box,
        z: zAbove(topZ()),
        text: "",
        color: get().lastColor[type],
      }),
      startEdit(id) {
        const object = get().objects[id];
        if (get().readOnly || !object || object.type === "connector") return;
        // A new object is already in progress, so creating it and typing is one undo step.
        if (!get().pending) get().begin();
        set({ editingId: id, selected: [id] });
        if (shared) shareTyping();
      },
      finishEdit() {
        const { editingId, objects, pending } = get();
        if (!editingId) return;
        set({ editingId: null });
        const object = objects[editingId];
        // An empty text element would be invisible, so remove it.
        if (object?.type === "text" && !object.text.trim()) {
          if (pending?.undo[editingId] === null) return get().cancel();
          get().preview({ [editingId]: null });
        }
        get().commit();
      },
      setColor(color) {
        const targets = selectedObjects();
        if (targets.length === 0) return;
        get().edit(Object.fromEntries(targets.map((o) => [o.id, { color }])));
        set((s) => ({ lastColor: { ...s.lastColor, ...Object.fromEntries(targets.map((o) => [o.type, color])) } }));
      },
      deleteSelected() {
        const ids = get().selected;
        if (ids.length > 0) get().edit(Object.fromEntries(ids.map((id) => [id, null])));
      },
      duplicateSelected() {
        if (get().readOnly) return;
        const base = topZ();
        const originals = selectedObjects().sort(byStackingOrder);
        // In order, because objects with the same z are stacked by ID.
        const ids = originals.map(() => crypto.randomUUID()).sort();
        const copies = originals
          .map((o, i) => ({
            ...o,
            id: ids[i]!,
            x: o.x + DUPLICATE_OFFSET,
            y: o.y + DUPLICATE_OFFSET,
            z: zAbove(base, i + 1),
          }));
        if (copies.length === 0) return;
        get().edit(Object.fromEntries(copies.map((o) => [o.id, o])));
        set({ selected: copies.map((o) => o.id) });
      },
      moveSelected(dx, dy, repeat) {
        if (get().readOnly || selectedObjects().length === 0) return;
        const last = latestStep();
        // Continue the last step only if it is this same key press, so separate moves stay separate.
        const goesOn = repeat && !!last && last === lastNudge;
        const targets = goesOn ? nudged.flatMap((id) => get().objects[id] ?? []) : withContents(selectedObjects(), get().objects);
        nudged = targets.map((o) => o.id);
        // Those of the first press only, so that a shape on its way doesn't pick up arrows it passes.
        const arrows = attachedTo(targets, get().objects).filter(({ arrow }) => !goesOn || nudgedArrows.includes(arrow.id));
        nudgedArrows = arrows.map(({ arrow }) => arrow.id);
        get().begin();
        if (goesOn) {
          if (shared) extend = true;
          else set({ past: get().past.slice(0, -1), pending: last as Step });
        }
        get().preview(Object.fromEntries(targets.map((o) => [o.id, { x: o.x + dx, y: o.y + dy }])));
        get().preview(followShapes(arrows, (id) => get().objects[id]));
        get().commit();
        lastNudge = latestStep();
      },

      select(selected) {
        lastNudge = undefined;
        set({ selected });
      },
      setTool(tool) {
        if (get().readOnly) return;
        set(tool === "select" ? { tool } : { tool, selected: [] });
      },
      pan: (dx, dy) => set(({ viewport: v }) => ({ viewport: { ...v, x: v.x + dx, y: v.y + dy } })),
      zoom: (factor, at) =>
        set(({ viewport, screen }) => ({
          viewport: zoomAt(viewport, at ?? { x: screen.w / 2, y: screen.h / 2 }, factor),
        })),
      fit: () => set(({ objects, screen }) => ({ viewport: fitViewport(boundsOfAll(Object.values(objects)), screen) })),
    };
  });
}

export type CanvasStore = ReturnType<typeof createCanvasStore>;

export const CanvasContext = createContext<CanvasStore | null>(null);

export function useCanvasStore(): CanvasStore {
  const store = useContext(CanvasContext);
  if (!store) throw new Error("Canvas components must be inside BoardCanvas");
  return store;
}

/** Reads part of the canvas state and re-renders only when that part changes. */
export const useCanvas = <T,>(selector: (state: CanvasState) => T): T => useStore(useCanvasStore(), selector);
