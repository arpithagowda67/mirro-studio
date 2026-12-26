import {
  Circle,
  Frame,
  Hand,
  Mic,
  MousePointer2,
  MoveUpRight,
  Redo2,
  Square,
  StickyNote,
  Type,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useCanvas, useCanvasStore } from "./store.ts";
import type { Tool } from "./types.ts";

const tools: { tool: Tool; label: string; shortcut: string; icon: LucideIcon }[] = [
  { tool: "select", label: "Select", shortcut: "V", icon: MousePointer2 },
  { tool: "hand", label: "Hand", shortcut: "H", icon: Hand },
  { tool: "sticky", label: "Sticky note", shortcut: "N", icon: StickyNote },
  { tool: "text", label: "Text", shortcut: "T", icon: Type },
  { tool: "rect", label: "Rectangle", shortcut: "R", icon: Square },
  { tool: "ellipse", label: "Circle", shortcut: "O", icon: Circle },
  { tool: "connector", label: "Arrow", shortcut: "A", icon: MoveUpRight },
  { tool: "frame", label: "Frame", shortcut: "F", icon: Frame },
];

interface ToolButtonProps {
  label: string;
  shortcut?: string;
  icon: LucideIcon;
  active?: boolean;
  disabled?: boolean;
  onClick(): void;
}

function ToolButton({ label, shortcut, icon: Icon, active, disabled, onClick }: ToolButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`grid size-9 shrink-0 place-items-center rounded-lg transition-colors disabled:opacity-30 sm:size-10 sm:[@media(max-height:780px)]:size-8 ${active ? "bg-brand text-white" : "enabled:hover:bg-paper"}`}
    >
      <Icon size={20} aria-hidden />
    </button>
  );
}

/** Along the bottom on phones, down the left side on wider screens. */
export function Toolbar({ voiceOpen, onVoice }: { voiceOpen: boolean; onVoice(): void }) {
  const actions = useCanvasStore().getState();
  const tool = useCanvas((s) => s.tool);
  const canUndo = useCanvas((s) => s.canUndo);
  const canRedo = useCanvas((s) => s.canRedo);
  return (
    <div
      role="toolbar"
      aria-label="Canvas tools"
      className="absolute bottom-3 left-1/2 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center overflow-x-auto rounded-2xl border border-line bg-white p-1 shadow-lg sm:top-1/2 sm:bottom-auto sm:left-4 sm:translate-x-0 sm:-translate-y-1/2 sm:flex-col sm:gap-1 sm:overflow-visible sm:p-1.5"
    >
      {tools.map((item) => (
        <ToolButton key={item.tool} {...item} active={tool === item.tool} onClick={() => actions.setTool(item.tool)} />
      ))}
      <ToolButton label="Voice notes" icon={Mic} active={voiceOpen} onClick={onVoice} />
      <span className="mx-1 h-6 w-px shrink-0 bg-line sm:mx-0 sm:my-1 sm:h-px sm:w-6" />
      <ToolButton label="Undo" shortcut="Ctrl+Z" icon={Undo2} disabled={!canUndo} onClick={actions.undo} />
      <ToolButton label="Redo" shortcut="Ctrl+Shift+Z" icon={Redo2} disabled={!canRedo} onClick={actions.redo} />
    </div>
  );
}
