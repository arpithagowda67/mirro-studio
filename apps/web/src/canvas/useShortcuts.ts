import { useEffect } from "react";
import { useCanvasStore } from "./store.ts";
import type { Tool } from "./types.ts";

const TOOL_KEYS: Record<string, Tool> = {
  v: "select",
  h: "hand",
  n: "sticky",
  t: "text",
  r: "rect",
  o: "ellipse",
  a: "connector",
  f: "frame",
};

const NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** Keyboard control of the canvas. Ignored while typing or while a dialog is open. */
export function useShortcuts() {
  const store = useCanvasStore();
  useEffect(() => {
    /** Runs one shortcut. Returns false for keys that should keep their normal meaning. */
    function run(event: KeyboardEvent): boolean {
      const s = store.getState();
      // Mid-drag, only Escape works (see useGestures), so an edit can't split the drag in two.
      if (s.pending) return true;
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (key === "z") event.shiftKey ? s.redo() : s.undo();
        else if (key === "y") s.redo();
        else if (key === "a") s.select(s.readOnly ? [] : Object.keys(s.objects));
        else if (key === "d") s.duplicateSelected();
        else return false;
        return true;
      }
      if (event.altKey) return false;

      const onControl = (event.target as Element).closest("button, a");
      const nudge = NUDGES[event.key];
      const tool = TOOL_KEYS[key];
      if (key === " " && !onControl) store.setState({ spaceHeld: true });
      else if (key === "enter" && !onControl && s.selected.length === 1) s.startEdit(s.selected[0]!);
      else if (key === "delete" || key === "backspace") s.deleteSelected();
      else if (key === "escape") {
        s.setTool("select");
        s.select([]);
      } else if (nudge) {
        const step = event.shiftKey ? 10 : 1;
        // Holding the key down counts as one undo step.
        s.moveSelected(nudge[0] * step, nudge[1] * step, event.repeat);
      } else if (tool) s.setTool(tool);
      else return false;
      return true;
    }

    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as Element;
      if (target.closest("input, textarea, select") || document.querySelector("dialog[open]")) return;
      if (run(event)) event.preventDefault();
    }
    const releaseSpace = () => store.setState({ spaceHeld: false });
    const onKeyUp = (event: KeyboardEvent) => event.key === " " && releaseSpace();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseSpace);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseSpace);
    };
  }, [store]);
}
