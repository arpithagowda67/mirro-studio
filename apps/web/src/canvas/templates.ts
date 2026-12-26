import { zAbove } from "@mirro/board";
import type { CanvasObject, Color, ObjectType, Point } from "./types.ts";

// Ready-made boards. Everything on them is ordinary: it can be moved, changed and deleted like anything else.

export type TemplateId = "retro" | "journey";
type Planned = Omit<CanvasObject, "id" | "z">;

const planned = (type: ObjectType, x: number, y: number, w: number, h: number, text: string, color: Color): Planned => ({ type, x, y, w, h, text, color });

function retro(): Planned[] {
  const columns: [string, Color, string[]][] = [
    ["What went well", "green", ["Something the team did well", "Someone to thank"]],
    ["What didn't go well", "pink", ["Something that slowed us down", "Something that surprised us"]],
    ["Ideas", "yellow", ["Something to try next time", "Something to stop doing"]],
    ["Action items", "blue", ["What, who and by when", "What, who and by when"]],
  ];
  return [
    planned("text", 0, 0, 900, 36, "Retrospective: add notes for 5 minutes, group them, then agree on actions", "slate"),
    ...columns.flatMap(([title, color, notes], i) => [
      planned("frame", i * 500, 70, 470, 640, title, color),
      ...notes.map((text, n) => planned("sticky", i * 500 + 24 + n * 216, 130, 200, 200, text, color)),
    ]),
  ];
}

function journey(): Planned[] {
  const stages = ["Discover", "Consider", "Buy", "Use", "Recommend"];
  const rows: [string, Color, string][] = [
    ["Actions", "blue", "What does the user do?"],
    ["Thoughts and feelings", "yellow", "What do they think or feel?"],
    ["Problems", "pink", "What gets in their way?"],
    ["Opportunities", "green", "How could we help?"],
  ];
  const [left, step, top, rowHeight] = [40, 260, 130, 290];
  return [
    planned("text", 0, 0, 900, 36, "User journey: who is the user, and what do they want to achieve?", "slate"),
    ...stages.map((stage, i) => planned("rect", left + i * step, 64, 200, 56, stage, "purple")),
    ...stages.slice(1).map((_, i) => planned("connector", left + i * step + 204, 92, step - 208, 0, "", "slate")),
    ...rows.flatMap(([title, color, question], r) => [
      planned("frame", 0, top + 20 + r * rowHeight, stages.length * step + 20, rowHeight - 20, title, color),
      ...stages.map((_, i) => planned("sticky", left + i * step, top + 74 + r * rowHeight, 200, 196, i === 0 ? question : "", color)),
    ]),
  ];
}

const plans: Record<TemplateId, () => Planned[]> = { retro, journey };

export const TEMPLATES: { id: TemplateId; name: string; text: string }[] = [
  { id: "retro", name: "Retro", text: "What went well, what didn't, ideas and actions" },
  { id: "journey", name: "User journey", text: "Stages from first contact to recommending" },
];
export const isTemplate = (id: unknown): id is TemplateId => TEMPLATES.some((template) => template.id === id);

/** New objects for a template, with its top left corner at `at`, above everything that has a z up to `top`. */
export const templateObjects = (id: TemplateId, at: Point = { x: 0, y: 0 }, top = 0): CanvasObject[] =>
  plans[id]().map((object, i) => ({ ...object, id: crypto.randomUUID(), x: object.x + at.x, y: object.y + at.y, z: zAbove(top, i + 1) }));
