import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { applyChanges, byStackingOrder, mergeChanges, record, reuseObjects, tidyStep, type Step } from "./changes.ts";
import { fitViewport, boundsOfAll, zoomAt } from "./geometry.ts";
import type { Box, CanvasObject, Changes, Color, Objects, ObjectType, Point, Tool, Viewport } from "./types.ts";

const HISTORY_LIMIT = 200;
const DUPLICATE_OFFSET = 24;

export interface CanvasState {
  readOnly: boolean;
  objects: Objects;
  /** Steps to undo and redo. Each holds only the fields it changed. */
  past: Step[];
  future: Step[];
  /** What the current drag or text edit has changed so far, or null when there is none. */
  pending: Step | null;
  /** Local changes that have not been saved yet. */
  unsaved: Changes;

  selected: string[];
  editingId: string | null;
  tool: Tool;
  spaceHeld: boolean;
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

/** One store per open board. All object changes go through begin/preview/commit, edit, undo, redo or receive. */
export function createCanvasStore(initial: Objects, readOnly: boolean) {
  return createStore<CanvasState>((set, get) => {
    /** Shows a new version of the board, dropping deleted objects from the selection. */
    const show = (objects: Objects, unsaved = get().unsaved) =>
      set((s) => ({ objects, unsaved, selected: s.selected.every((id) => objects[id]) ? s.selected : s.selected.filter((id) => objects[id]) }));
    /** The only way local changes reach the board. */
    const write = (changes: Changes) => show(applyChanges(get().objects, changes), mergeChanges(get().unsaved, changes));
    /** The step made by the last arrow-key move, while holding the key may still continue it. */
    let lastNudge: Step | undefined;
    const selectedObjects = () => get().selected.flatMap((id) => get().objects[id] ?? []);
    const topZ = () => Object.values(get().objects).reduce((max, o) => Math.max(max, o.z), 0);

    return {
      readOnly,
      objects: initial,
      past: [],
      future: [],
      pending: null,
      unsaved: {},
      selected: [],
      editingId: null,
      tool: readOnly ? "hand" : "select",
      spaceHeld: false,
      marquee: null,
      viewport: { x: 0, y: 0, zoom: 1 },
      screen: { w: 0, h: 0 },
      lastColor: { sticky: "yellow", text: "slate", rect: "blue", ellipse: "green", connector: "slate" },

      begin() {
        // Every edit starts here, so this one check keeps viewers and commenters from changing anything.
        if (get().readOnly) return;
        get().commit();
        set({ pending: { undo: {}, redo: {} } });
      },
      preview(changes) {
        const { pending, objects } = get();
        if (!pending) return;
        set({ pending: record(pending, objects, changes) });
        write(changes);
      },
      commit() {
        const { pending, objects, past } = get();
        if (!pending) return;
        const step = tidyStep(pending, objects);
        set(step ? { pending: null, past: [...past, step].slice(-HISTORY_LIMIT), future: [] } : { pending: null });
      },
      cancel() {
        const { pending } = get();
        if (!pending) return;
        set({ pending: null });
        write(pending.undo);
      },
      edit(changes) {
        get().begin();
        get().preview(changes);
        get().commit();
      },
      undo() {
        const { past, future, pending } = get();
        const step = past.at(-1);
        if (!step || pending) return;
        set({ past: past.slice(0, -1), future: [step, ...future] });
        write(step.undo);
      },
      redo() {
        const { past, future, pending } = get();
        const step = future[0];
        if (!step || pending) return;
        set({ past: [...past, step], future: future.slice(1) });
        write(step.redo);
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

      build: (type, box) => ({
        id: crypto.randomUUID(),
        type,
        ...box,
        z: topZ() + 1,
        text: "",
        color: get().lastColor[type],
      }),
      startEdit(id) {
        const object = get().objects[id];
        if (get().readOnly || !object || object.type === "connector") return;
        // A new object is already in progress, so creating it and typing is one undo step.
        if (!get().pending) get().begin();
        set({ editingId: id, selected: [id] });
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
        const copies = selectedObjects()
          .sort(byStackingOrder)
          .map((o, i) => ({
            ...o,
            id: crypto.randomUUID(),
            x: o.x + DUPLICATE_OFFSET,
            y: o.y + DUPLICATE_OFFSET,
            z: base + 1 + i,
          }));
        if (copies.length === 0) return;
        get().edit(Object.fromEntries(copies.map((o) => [o.id, o])));
        set({ selected: copies.map((o) => o.id) });
      },
      moveSelected(dx, dy, repeat) {
        const targets = selectedObjects();
        if (get().readOnly || targets.length === 0) return;
        const last = get().past.at(-1);
        get().begin();
        // Reopen the last step only if it is this same key press, so separate moves stay separate.
        if (repeat && last && last === lastNudge) set({ past: get().past.slice(0, -1), pending: last });
        get().preview(Object.fromEntries(targets.map((o) => [o.id, { x: o.x + dx, y: o.y + dy }])));
        get().commit();
        lastNudge = get().past.at(-1);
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
