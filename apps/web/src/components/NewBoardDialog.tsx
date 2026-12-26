import { useMemo, useState, type FormEvent } from "react";
import { PALETTE } from "../canvas/palette.ts";
import { boundsOfAll } from "../canvas/geometry.ts";
import { TEMPLATES, templateObjects, type TemplateId } from "../canvas/templates.ts";
import { useSubmit } from "../lib/useSubmit.ts";
import { Button, Dialog, ErrorNote, Field } from "./ui.tsx";

/** A small picture of a template, drawn from the objects it consists of. */
export function TemplatePicture({ id }: { id: TemplateId }) {
  const objects = useMemo(() => templateObjects(id), [id]);
  const box = boundsOfAll(objects)!;
  return (
    <svg viewBox={`${box.x - 40} ${box.y - 40} ${box.w + 80} ${box.h + 80}`} className="block h-20 w-full" aria-hidden>
      {objects.map(({ id, type, x, y, w, h, color }) =>
        type === "connector" ? (
          <line key={id} x1={x} y1={y} x2={x + w} y2={y + h} stroke={PALETTE[color].ink} strokeWidth={8} />
        ) : (
          <rect key={id} x={x} y={y} width={w} height={h} rx={8} fill={type === "frame" ? "#fff" : type === "text" ? "#cbd0dc" : PALETTE[color].fill} stroke={type === "frame" ? PALETTE[color].ink : "none"} strokeWidth={5} />
        ),
      )}
    </svg>
  );
}

/** Asks for a title and what the new board should start with. */
export function NewBoardDialog({ onSave, onClose }: { onSave(title: string, template: TemplateId | null): Promise<void>; onClose(): void }) {
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<TemplateId | null>(null);
  const { busy, error, submit } = useSubmit();
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit(() => onSave(title, template));
  }
  return (
    <Dialog title="New board" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Board title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required autoFocus />
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">Start with</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            {[{ id: null, name: "Blank board", text: "An empty canvas" }, ...TEMPLATES].map(({ id, name, text }) => (
              <label
                key={name}
                className="cursor-pointer overflow-hidden rounded-xl border border-line transition hover:border-brand has-checked:border-brand has-checked:ring-2 has-checked:ring-brand/25 has-focus-visible:outline-2 has-focus-visible:outline-brand"
              >
                <input type="radio" name="template" aria-label={name} checked={template === id} onChange={() => setTemplate(id)} className="sr-only" />
                <span className="board-ground block p-2">{id ? <TemplatePicture id={id} /> : <span className="block h-20" />}</span>
                <span className="block p-2.5">
                  <span className="block text-sm font-semibold">{name}</span>
                  <span className="block text-xs text-muted">{text}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Create board
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
